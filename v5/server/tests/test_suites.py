"""The test suite endpoints (E10).

Driven over the real application and a real database, because most of what matters here is what
PostgreSQL ends up holding: the namespace, its columns, and the stored normalized schema.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from typing import Any

import pytest
from fastapi import Response
from fastapi.testclient import TestClient
from sqlalchemy import Engine, insert, inspect, select, text
from sqlalchemy.exc import ProgrammingError

from conftest import code_of, ensure_project, entry, ndjson_lines, run_payload
from introspection import comment_of, namespace_of, schema_version_of, suite_column_names
from lnt_v5 import examples
from lnt_v5.errors import ApiError, ErrorCode
from lnt_v5.routes.suites import SUITES_PATH, create_suite, delete_suite, patch_schema
from lnt_v5.scopes import Scope
from lnt_v5.suites import migrations
from lnt_v5.suites import tables as suite_tables
from lnt_v5.suites.evolve import SchemaPatch
from lnt_v5.suites.schema import SuiteSchema
from lnt_v5.suites.store import normalized_json
from lnt_v5.suites.tables import NAMESPACE_PREFIX, build
from lnt_v5.tables import (
    DISPLAY_NAME_MAX_LENGTH,
    IDENTIFIER_MAX_LENGTH,
    SUITE_NAME_MAX_LENGTH,
    namespace_sequence,
)
from lnt_v5.tables import project as project_table
from lnt_v5.tables import schema as schema_table

# The project the suites of these tests are created in.
PROJECT = "llvm"
SUITES = SUITES_PATH.format(project=PROJECT)

# The schema from D4, trimmed to what these tests need to see move.
NTS: dict[str, Any] = {
    "name": "nts",
    "metrics": [
        {
            "name": "compile_time",
            "type": "real",
            "display_name": "Compile Time",
            "unit": "seconds",
            "unit_abbrev": "s",
            "bigger_is_better": False,
        },
        {"name": "execution_time", "type": "real"},
    ],
    "commit_fields": [{"name": "git_sha", "type": "text", "searchable": True, "display": True}],
    "machine_fields": [{"name": "hardware", "type": "text", "searchable": True}],
}


@pytest.fixture(autouse=True)
def llvm(db_engine: Engine) -> None:
    """The project the suites of these tests are created in."""
    with db_engine.begin() as connection:
        ensure_project(connection, PROJECT)


@pytest.fixture
def create(api_client: TestClient, manage: dict[str, str]) -> Callable[..., Any]:
    def post(body: dict[str, Any] | None = None, **overrides: Any) -> Any:
        return api_client.post(SUITES, json={**(body or NTS), **overrides}, headers=manage)

    return post


def stored_schema(engine: Engine, name: str) -> dict[str, Any]:
    with engine.connect() as connection:
        row = connection.execute(
            select(schema_table.c.schema_json).where(schema_table.c.name == name)
        ).scalar_one()
    return dict(json.loads(row))


def patch_request(
    api_client: TestClient,
    manage: dict[str, str],
    body: dict[str, Any],
    *,
    confirm: bool | None = None,
    name: str = "nts",
) -> Any:
    """PATCH a suite's schema. `confirm` omitted means the query parameter is absent entirely."""
    path = f"{SUITES}/{name}/schema"
    if confirm is not None:
        path += f"?confirm={'true' if confirm else 'false'}"
    return api_client.patch(path, json=body, headers=manage)


class TestList:
    def test_is_an_empty_envelope_when_nothing_is_defined(self, api_client: TestClient) -> None:
        response = api_client.get(SUITES)

        assert response.status_code == 200
        # I2: `items` present and empty rather than absent, and nothing else -- no `cursor`, which
        # would claim this list is paginated.
        assert list(response.json()) == ["items"]
        assert response.json()["items"] == []

    def test_carries_every_suite_with_its_full_schema(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        # endpoints.md: schemas included rather than names alone, because parts of the client need
        # every suite's metric list up front.
        create()

        items = api_client.get(SUITES).json()["items"]

        assert items == [api_client.get(f"{SUITES}/nts").json()]

    def test_is_in_the_project_s_order(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        for name in ("zebra", "alpha", "middle"):
            create(name=name)

        names = [item["name"] for item in api_client.get(SUITES).json()["items"]]

        # Each created last (D7), rather than by name.
        assert names == ["zebra", "alpha", "middle"]

    def test_needs_no_credential(self, api_client: TestClient, create: Callable[..., Any]) -> None:
        create()

        assert api_client.get(SUITES).status_code == 200


class TestCreate:
    def test_returns_the_created_suite_and_where_to_find_it(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        response = create()

        assert response.status_code == 201
        assert response.headers["Location"] == f"{SUITES}/nts"
        # The Location has to actually resolve, and to the same document.
        assert api_client.get(response.headers["Location"]).json() == response.json()

    def test_keeps_the_display_name_and_leaves_it_null_when_omitted(
        self, create: Callable[..., Any]
    ) -> None:
        assert create().json()["display_name"] is None
        named = create(name="named", display_name="LLVM test-suite").json()
        assert named["display_name"] == "LLVM test-suite"

    def test_keeps_the_default_branch_and_leaves_it_null_when_omitted(
        self, create: Callable[..., Any]
    ) -> None:
        assert create().json()["default_branch"] is None
        # No commit is on it yet, which nothing checks (D4).
        named = create(name="named", default_branch="main").json()
        assert named["default_branch"] == "main"

    def test_normalizes_the_repository(self, create: Callable[..., Any]) -> None:
        repository = {"commit_url": "https://git.example.com/{commit}"}

        assert create(repository=repository).json()["repository"] == {
            "label": None,
            "commit_url": "https://git.example.com/{commit}",
            "range_url": None,
        }

    def test_normalizes_what_it_returns(self, create: Callable[..., Any]) -> None:
        # D4: every optional key present and explicit, so the response is postable verbatim.
        metric = create(metrics=[{"name": "execution_time", "type": "real"}]).json()["metrics"][0]

        assert metric == {
            "name": "execution_time",
            "type": "real",
            "display_name": None,
            "unit": None,
            "unit_abbrev": None,
            "bigger_is_better": False,
            "dashboard": False,
            "deterministic": False,
        }

    def test_stores_the_normalized_schema_rather_than_the_request_body(
        self, api_client: TestClient, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        # D5: `schema_json` holds the same content `GET .../suites/{suite}` returns.
        create(metrics=[{"name": "execution_time", "type": "real"}])

        assert stored_schema(db_engine, "nts") == api_client.get(f"{SUITES}/nts").json()

    def test_what_it_returns_is_still_valid_input(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        # The property endpoints.md rests on: a suite fetched from one instance can be posted
        # verbatim to another. Here that shows up as a `duplicate`, not a validation failure.
        normalized = create().json()

        again = api_client.post(SUITES, json=normalized, headers=manage)

        assert code_of(again) == "duplicate"

    def test_creates_the_tables_the_schema_describes(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        create()

        assert "execution_time" in suite_column_names(db_engine, "nts", "sample")
        assert "git_sha" in suite_column_names(db_engine, "nts", "commit")
        assert "hardware" in suite_column_names(db_engine, "nts", "machine")

    def test_refuses_a_name_already_taken(self, create: Callable[..., Any]) -> None:
        create()

        response = create()

        assert response.status_code == 409
        assert code_of(response) == "duplicate"

    @pytest.mark.parametrize(
        ("body", "reason"),
        [
            # One case per class of rule; the rules themselves are exercised at the model level in
            # `test_suite_schema.py`. What this proves is that a model failure surfaces as I4's 400
            # rather than as the framework's own 422.
            ({"name": "NTS"}, "a name rule"),
            ({"name": "nts", "metrics": [{"name": "m", "type": "status"}]}, "a type rule"),
            ({"name": "nts", "format_version": "5"}, "an unknown top-level key"),
            ({"name": "nts", "repository": None}, "a null repository"),
            ({"name": "nts", "repository": {"url": "https://example.com/"}}, "a repository key"),
        ],
    )
    def test_refuses_a_schema_that_does_not_validate(
        self,
        api_client: TestClient,
        manage: dict[str, str],
        body: dict[str, Any],
        reason: str,
    ) -> None:
        response = api_client.post(SUITES, json=body, headers=manage)

        assert response.status_code == 400, reason
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize("value", ["", "a\x00b"])
    def test_refuses_a_label_that_is_empty_or_holds_a_nul(
        self, api_client: TestClient, create: Callable[..., Any], value: str
    ) -> None:
        # Every label, in every list, is checked alike; see test_suite_schema.py.
        response = create(metrics=[{"name": "execution_time", "type": "real", "unit": value}])

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"
        assert api_client.get(f"{SUITES}/nts").status_code == 404

    def test_reserves_no_name_for_routing(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        # I1: suite-scoped resources live one level below the suite collection, so routing reserves
        # nothing -- a suite may legally be named `admin` or `suites`.
        for name in ("admin", "suites"):
            assert create(name=name).status_code == 201
            assert api_client.get(f"{SUITES}/{name}").status_code == 200

    def test_reserves_no_name_for_the_database(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        # D4: a suite name names nothing in the database, so even the names of namespaces every
        # database has, and PostgreSQL's own prefix, are fine.
        for name in ("public", "information_schema", "pg_catalog", "pg_toast"):
            assert create(name=name).status_code == 201
            assert api_client.get(f"{SUITES}/{name}").status_code == 200

    def test_accepts_a_name_with_hyphens_or_a_leading_digit(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        for name in ("my-suite", "9lives"):
            assert create(name=name).status_code == 201
            assert api_client.get(f"{SUITES}/{name}").status_code == 200
            submitted = api_client.post(
                f"{SUITES}/{name}/runs",
                json=run_payload(tests=[entry("t", {"execution_time": 1.0})]),
                headers=manage,
            )
            assert submitted.status_code == 201, submitted.text

    def test_accepts_a_name_at_the_length_limit(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        name = "a" * SUITE_NAME_MAX_LENGTH

        assert create(name=name).status_code == 201
        assert api_client.get(f"{SUITES}/{name}").status_code == 200
        assert code_of(create(name=name + "a")) == "invalid_request"

    def test_puts_the_tables_in_a_namespace_it_chooses(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        # D5: the server chooses the namespace, which is not the suite's name.
        create()

        namespace = namespace_of(db_engine, "nts")
        assert namespace != "nts"
        assert "nts" not in inspect(db_engine).get_schema_names()
        # Without a comment: one naming the suite would go out of date with a rename.
        assert comment_of(db_engine, namespace) is None

    def test_chooses_a_namespace_no_namespace_has(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        # D5: none that a namespace has, whether or not a suite records it, even one the sequence
        # did not name: here one created outside the server, and one a suite records. The sequence
        # restarts with each test, so these are the first names it would come up with.
        stray, old = f"{NAMESPACE_PREFIX}1", f"{NAMESPACE_PREFIX}2"
        suite = SuiteSchema.model_validate({**NTS, "name": old})
        with db_engine.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{stray}"'))
            suite_tables.create(connection, suite, old)
            connection.execute(
                insert(schema_table).values(
                    project_id=select(project_table.c.id)
                    .where(project_table.c.name == PROJECT)
                    .scalar_subquery(),
                    name=old,
                    namespace=old,
                    schema_json=normalized_json(suite),
                    migration_version=migrations.head(),
                )
            )

        assert create().status_code == 201

        assert namespace_of(db_engine, "nts") not in {old, stray}

    def test_chooses_a_namespace_no_suite_records(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        # D5: even one whose namespace was dropped out of band, which the server copes with.
        dropped = f"{NAMESPACE_PREFIX}1"
        create(name="dropped")
        assert namespace_of(db_engine, "dropped") == dropped
        with db_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{dropped}" CASCADE'))
            # So that the sequence comes up with the dropped namespace's name again.
            connection.execute(text(f"ALTER SEQUENCE {namespace_sequence.name} RESTART"))

        assert create().status_code == 201

        assert namespace_of(db_engine, "nts") != dropped

    def test_accepts_an_entry_name_at_the_identifier_limit(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        metric = "m" * IDENTIFIER_MAX_LENGTH

        assert create(metrics=[{"name": metric, "type": "real"}]).status_code == 201
        assert metric in suite_column_names(db_engine, "nts", "sample")


class TestProjects:
    """A suite belongs to a project, and its name is unique within it (D7)."""

    def test_a_name_is_unique_within_its_project_only(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        db_engine: Engine,
    ) -> None:
        create()
        with db_engine.begin() as connection:
            ensure_project(connection, "other")

        again = create()
        elsewhere = api_client.post(SUITES_PATH.format(project="other"), json=NTS, headers=manage)

        assert code_of(again) == "duplicate"
        assert f"'{PROJECT}/nts'" in again.json()["error"]["message"]
        assert elsewhere.status_code == 201
        assert elsewhere.headers["Location"] == "/api/projects/other/suites/nts"
        assert namespace_of(db_engine, "nts", "other") != namespace_of(db_engine, "nts", PROJECT)

    def test_suites_of_the_same_name_hold_data_of_their_own(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        db_engine: Engine,
    ) -> None:
        create()
        with db_engine.begin() as connection:
            ensure_project(connection, "other")
        api_client.post(SUITES_PATH.format(project="other"), json=NTS, headers=manage)
        ours = f"{SUITES}/nts/machines"

        api_client.post(ours, json={"name": "linux"}, headers=manage)

        assert [m["name"] for m in api_client.get(ours).json()["items"]] == ["linux"]
        theirs = api_client.get("/api/projects/other/suites/nts/machines").json()["items"]
        assert theirs == []

    def test_lists_the_suites_of_its_project_only(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        db_engine: Engine,
    ) -> None:
        create()
        with db_engine.begin() as connection:
            ensure_project(connection, "other")
        api_client.post(
            SUITES_PATH.format(project="other"), json={**NTS, "name": "elsewhere"}, headers=manage
        )

        assert [item["name"] for item in api_client.get(SUITES).json()["items"]] == ["nts"]

    def test_cannot_be_created_in_a_project_that_does_not_exist(
        self, api_client: TestClient, manage: dict[str, str]
    ) -> None:
        response = api_client.post(SUITES_PATH.format(project="nope"), json=NTS, headers=manage)

        assert response.status_code == 404
        assert response.json()["error"]["message"] == "Project 'nope' not found"

    def test_appears_in_its_project(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        create()

        found = api_client.get(f"/api/projects/{PROJECT}").json()

        assert found["suites"] == [api_client.get(f"{SUITES}/nts").json()]

    @pytest.mark.parametrize("name", ["schema", "suites"])
    def test_reserves_no_name(
        self, api_client: TestClient, create: Callable[..., Any], name: str
    ) -> None:
        # I1: what belongs to a suite sits below its name, so no route collides with one.
        assert create(name=name).status_code == 201
        assert api_client.get(f"{SUITES}/{name}").json()["name"] == name
        assert api_client.get(f"{SUITES}/{name}/machines").status_code == 200


class TestDetail:
    def test_round_trips_what_create_accepted(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        created = create().json()

        assert api_client.get(f"{SUITES}/nts").json() == created

    def test_is_404_for_a_name_that_is_not_there(self, api_client: TestClient) -> None:
        response = api_client.get(f"{SUITES}/nope")

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_the_schema_sub_path_is_not_a_readable_route(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        # `/{name}/schema` exists for PATCH alone, so a GET of it is I4's 405.
        create()

        response = api_client.get(f"{SUITES}/nts/schema")

        assert response.status_code == 405
        assert code_of(response) == "method_not_allowed"
        assert response.headers["allow"] == "PATCH"

    def test_is_not_shadowed_by_the_spa_catch_all(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        create()

        assert "<title>LNT</title>" not in api_client.get(f"{SUITES}/nts").text

    def test_an_unknown_suite_scoped_path_is_a_json_404(
        self, api_client: TestClient, create: Callable[..., Any]
    ) -> None:
        # Not a route, and it must not fall through to index.html: an unmatched `/api/...` is a
        # genuine 404 carrying the error envelope (AR2 "Serving").
        create()

        response = api_client.get(f"{SUITES}/nts/no-such-resource")

        assert response.status_code == 404
        assert code_of(response) == "not_found"


class TestEvolve:
    def test_adds_an_entry_and_its_column(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "code_size", "type": "integer"}]}}
        )

        assert response.status_code == 200
        assert [m["name"] for m in response.json()["metrics"]] == [
            "compile_time",
            "execution_time",
            "code_size",
        ]
        assert "code_size" in suite_column_names(db_engine, "nts", "sample")

    def test_appends_additions_in_the_order_given(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        # D2: at the end, and not sorted, which `aaa` would show.
        create()

        body = patch_request(
            api_client,
            manage,
            {
                "metrics": {
                    "add": [{"name": "zzz", "type": "real"}, {"name": "aaa", "type": "real"}]
                }
            },
        ).json()

        assert [m["name"] for m in body["metrics"]] == [
            "compile_time",
            "execution_time",
            "zzz",
            "aaa",
        ]

    def test_updates_only_the_keys_it_is_given(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        body = patch_request(
            api_client, manage, {"metrics": {"update": [{"name": "compile_time", "unit": "ms"}]}}
        ).json()

        changed = next(m for m in body["metrics"] if m["name"] == "compile_time")
        assert changed["unit"] == "ms"
        # Everything the request did not mention is left alone.
        assert changed["display_name"] == "Compile Time"
        assert changed["unit_abbrev"] == "s"

    def test_clears_a_nullable_key_sent_as_null(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        body = patch_request(
            api_client,
            manage,
            {"metrics": {"update": [{"name": "compile_time", "display_name": None}]}},
        ).json()

        assert (
            next(m for m in body["metrics"] if m["name"] == "compile_time")["display_name"] is None
        )

    def test_refuses_to_add_an_entry_with_an_empty_label(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(
            api_client,
            manage,
            {"machine_fields": {"add": [{"name": "os", "type": "text", "display_name": ""}]}},
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize("key", ["display_name", "unit", "unit_abbrev"])
    @pytest.mark.parametrize("value", ["", "a\x00b"])
    def test_refuses_to_set_a_label_that_is_empty_or_holds_a_nul(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
        key: str,
        value: str,
    ) -> None:
        # D2: only null clears a label; an empty string is rejected as it is everywhere else.
        create()
        before = stored_schema(db_engine, "nts")

        response = patch_request(
            api_client, manage, {"metrics": {"update": [{"name": "compile_time", key: value}]}}
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"
        # Refused as the request's own field, rather than as an invalid resulting schema.
        assert f"update.0.{key}" in response.json()["error"]["message"]
        assert stored_schema(db_engine, "nts") == before

    @pytest.mark.parametrize(
        ("list_name", "entry", "key"),
        [
            ("machine_fields", "hardware", "searchable"),
            ("metrics", "compile_time", "dashboard"),
            ("metrics", "compile_time", "deterministic"),
            ("commit_fields", "git_sha", "listed"),
            ("machine_fields", "hardware", "listed"),
        ],
    )
    def test_refuses_a_boolean_key_sent_as_null(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        list_name: str,
        entry: str,
        key: str,
    ) -> None:
        # D4 defaults these to false, so there is no unset state for a null to mean.
        create()

        response = patch_request(
            api_client, manage, {list_name: {"update": [{"name": entry, key: None}]}}
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize(
        ("list_name", "key"),
        [
            ("metrics", "dashboard"),
            ("metrics", "deterministic"),
            ("commit_fields", "listed"),
            ("machine_fields", "listed"),
        ],
    )
    def test_turns_a_flag_on_and_off_again(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        list_name: str,
        key: str,
    ) -> None:
        create()
        name = NTS[list_name][0]["name"]

        def flags(value: bool) -> list[bool]:
            body = patch_request(
                api_client, manage, {list_name: {"update": [{"name": name, key: value}]}}
            ).json()
            return [entry[key] for entry in body[list_name]]

        others = [False] * (len(NTS[list_name]) - 1)
        assert flags(True) == [True, *others]
        assert flags(False) == [False, *others]

    @pytest.mark.parametrize("key", ["dashboard", "deterministic"])
    def test_refuses_a_numeric_only_flag_on_a_non_numeric_metric(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str], key: str
    ) -> None:
        # As for `searchable`, only full revalidation sees the entry's type (D3).
        create(metrics=[{"name": "hash", "type": "text"}])

        response = patch_request(
            api_client, manage, {"metrics": {"update": [{"name": "hash", key: True}]}}
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_updates_no_column(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()
        before = suite_column_names(db_engine, "nts", "sample")

        patch_request(
            api_client,
            manage,
            {"metrics": {"update": [{"name": "compile_time", "display_name": "CT"}]}},
        )

        assert suite_column_names(db_engine, "nts", "sample") == before

    def test_removes_an_entry_and_its_column(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"remove": ["compile_time"]}}, confirm=True
        )

        assert response.status_code == 200
        assert [m["name"] for m in response.json()["metrics"]] == ["execution_time"]
        assert "compile_time" not in suite_column_names(db_engine, "nts", "sample")

    def test_moves_the_display_field_in_one_request(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        """The case only whole-schema revalidation can allow (D2).

        Checked incrementally, setting `display` on the second field would look like a second
        display field and be refused; validated as a whole, the request is legal.
        """
        create(
            commit_fields=[
                {"name": "a", "type": "text", "display": True},
                {"name": "b", "type": "text"},
            ]
        )

        response = patch_request(
            api_client,
            manage,
            {
                "commit_fields": {
                    "update": [{"name": "a", "display": False}, {"name": "b", "display": True}]
                }
            },
        )

        assert response.status_code == 200
        assert [f["display"] for f in response.json()["commit_fields"]] == [False, True]

    @pytest.mark.parametrize("key", ["searchable", "display"])
    def test_refuses_an_update_that_would_break_the_whole_schema(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str], key: str
    ) -> None:
        # Only full revalidation catches this: the update model cannot see the entry's type, and
        # D4 allows either key only on a `text` field.
        create(commit_fields=[{"name": "when", "type": "datetime"}])

        response = patch_request(
            api_client,
            manage,
            {"commit_fields": {"update": [{"name": "when", key: True}]}},
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_refuses_a_type_change(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(
            api_client,
            manage,
            {"metrics": {"update": [{"name": "compile_time", "type": "integer"}]}},
        )

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_refuses_adding_an_entry_that_is_already_there(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "compile_time", "type": "real"}]}}
        )

        assert response.status_code == 409
        assert code_of(response) == "duplicate"

    @pytest.mark.parametrize(
        "body",
        [
            {"metrics": {"update": [{"name": "nope"}]}},
            {"metrics": {"remove": ["nope"]}},
        ],
    )
    def test_is_404_for_an_entry_that_is_not_in_that_list(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        body: dict[str, Any],
    ) -> None:
        create()

        response = patch_request(api_client, manage, body, confirm=True)

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_is_404_for_a_suite_that_is_not_there(
        self, api_client: TestClient, manage: dict[str, str]
    ) -> None:
        response = patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "m", "type": "real"}]}}, name="nope"
        )

        assert response.status_code == 404

    @pytest.mark.parametrize(
        "body",
        [
            {"metrics": {"add": [{"name": "m", "type": "real"}], "remove": ["m"]}},
            {"metrics": {"remove": ["compile_time", "compile_time"]}},
            {"metrics": {"update": [{"name": "compile_time"}], "remove": ["compile_time"]}},
        ],
    )
    def test_refuses_touching_one_name_twice(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        body: dict[str, Any],
    ) -> None:
        # D2, counted with multiplicity: a name repeated inside one list would otherwise reach a
        # second DROP COLUMN and fail there rather than as a 400.
        create()

        response = patch_request(api_client, manage, body, confirm=True)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize("key", ["searchable", "listed"])
    def test_refuses_a_key_that_belongs_to_another_list(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str], key: str
    ) -> None:
        # The reason there are three update models rather than one carrying the union (D4).
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"update": [{"name": "compile_time", key: True}]}}
        )

        assert response.status_code == 400

    @pytest.mark.parametrize(
        "body",
        [
            {"metrics": {"ad": [{"name": "m", "type": "real"}]}},
            {"metricz": {"add": [{"name": "m", "type": "real"}]}},
            {"metrics": {"update": [{"name": "compile_time", "nonsense": 1}]}},
        ],
    )
    def test_refuses_an_unknown_key_at_any_level(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        body: dict[str, Any],
    ) -> None:
        # Without `extra="forbid"` at every level, a typo would be a silent no-op.
        create()

        assert patch_request(api_client, manage, body).status_code == 400


class TestEvolveOrder:
    """A list's new `order` (D2, E10)."""

    def test_reorders_a_list_without_touching_its_columns(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        created = create().json()
        before = schema_version_of(db_engine)
        columns = suite_column_names(db_engine, "nts", "sample")

        # Without `confirm`, which a change that destroys nothing does not need.
        response = patch_request(
            api_client, manage, {"metrics": {"order": ["execution_time", "compile_time"]}}
        )

        assert response.status_code == 200, response.text
        # The entries move whole, and nothing else changes.
        assert response.json() == {**created, "metrics": created["metrics"][::-1]}
        assert stored_schema(db_engine, "nts") == response.json()
        assert api_client.get(f"{SUITES}/nts").json() == response.json()
        assert schema_version_of(db_engine) == before + 1
        assert suite_column_names(db_engine, "nts", "sample") == columns

    def test_applies_after_the_additions_and_removals(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(
            api_client,
            manage,
            {
                "machine_fields": {
                    "add": [{"name": "os", "type": "text"}, {"name": "kernel", "type": "text"}],
                    "remove": ["hardware"],
                    "order": ["kernel", "os"],
                }
            },
            confirm=True,
        )

        assert response.status_code == 200, response.text
        assert [field["name"] for field in response.json()["machine_fields"]] == ["kernel", "os"]

    def test_may_name_an_entry_the_request_updates(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        # Not a second operation on the entry (D2).
        create()

        response = patch_request(
            api_client,
            manage,
            {
                "metrics": {
                    "update": [{"name": "execution_time", "unit": "s"}],
                    "order": ["execution_time", "compile_time"],
                }
            },
        )

        assert response.status_code == 200, response.text
        assert [(m["name"], m["unit"]) for m in response.json()["metrics"]] == [
            ("execution_time", "s"),
            ("compile_time", "seconds"),
        ]

    def test_the_current_order_changes_nothing_and_bumps_nothing(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        created = create().json()
        before = schema_version_of(db_engine)

        response = patch_request(
            api_client, manage, {"metrics": {"order": ["compile_time", "execution_time"]}}
        )

        assert response.status_code == 200
        assert response.json() == created
        assert schema_version_of(db_engine) == before

    def test_an_empty_list_takes_an_empty_order(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create(commit_fields=[])

        response = patch_request(api_client, manage, {"commit_fields": {"order": []}})

        assert response.status_code == 200, response.text

    @pytest.mark.parametrize(
        ("changes", "says"),
        [
            pytest.param({"order": ["execution_time"]}, "leaves out 'compile_time'", id="missing"),
            pytest.param({"order": []}, "leaves out 'compile_time', 'execution_time'", id="empty"),
            pytest.param(
                {"order": ["execution_time", "compile_time", "code_size"]},
                "names 'code_size', which is not among them",
                id="unknown",
            ),
            pytest.param(
                {"remove": ["compile_time"], "order": ["execution_time", "compile_time"]},
                "names 'compile_time', which is not among them",
                id="removed",
            ),
            pytest.param(
                {"add": [{"name": "code_size", "type": "integer"}], "order": ["execution_time"]},
                "leaves out 'compile_time', 'code_size'",
                id="added",
            ),
            pytest.param(
                {"order": ["execution_time", "compile_time", "execution_time"]},
                "names 'execution_time' more than once",
                id="repeated",
            ),
        ],
    )
    def test_refuses_an_order_that_does_not_name_each_entry_once(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
        changes: dict[str, Any],
        says: str,
    ) -> None:
        # Named, so that a client whose schema is out of date can tell why (E10).
        created = create().json()

        response = patch_request(api_client, manage, {"metrics": changes}, confirm=True)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"
        assert says in response.json()["error"]["message"]
        assert stored_schema(db_engine, "nts") == created

    def test_refuses_a_null_order(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(api_client, manage, {"metrics": {"order": None}})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_a_reordered_suite_takes_and_serves_runs(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        submitter: dict[str, str],
    ) -> None:
        # Its tables declare their columns in the new order, which the database does not have: each
        # value must still be written to, and read back from, the column of its own name.
        create()
        patch_request(
            api_client,
            manage,
            {
                "metrics": {"order": ["execution_time", "compile_time"]},
                "machine_fields": {
                    "add": [{"name": "os", "type": "text"}],
                    "order": ["os", "hardware"],
                },
            },
        )

        response = api_client.post(
            f"{SUITES}/nts/runs",
            json=run_payload(
                machine={"name": "m", "fields": {"hardware": "arm64", "os": "linux"}},
                commit={"value": "c1", "ordinal": 1},
                tests=[entry("t", {"compile_time": 1.5, "execution_time": 2.5})],
            ),
            headers=submitter,
        )

        assert response.status_code == 201, response.text
        run = response.json()["uuid"]
        samples = api_client.get(f"{SUITES}/nts/runs/{run}/samples").json()["items"]
        # Compared as dicts: the values matter here, not the order of the keys.
        assert [sample["metrics"] for sample in samples] == [
            {"execution_time": 2.5, "compile_time": 1.5}
        ]
        machine = api_client.get(f"{SUITES}/nts/machines/m").json()
        assert machine["fields"] == {"os": "linux", "hardware": "arm64"}


class TestEvolveConfirmation:
    def test_a_removal_needs_confirming(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        response = patch_request(api_client, manage, {"metrics": {"remove": ["compile_time"]}})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"
        # And nothing happened.
        assert "compile_time" in suite_column_names(db_engine, "nts", "sample")

    def test_confirm_false_is_not_a_confirmation(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"remove": ["compile_time"]}}, confirm=False
        )

        assert response.status_code == 400

    def test_a_value_that_is_not_a_boolean_is_refused(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        response = api_client.patch(
            f"{SUITES}/nts/schema?confirm=garbage",
            json={"metrics": {"remove": ["compile_time"]}},
            headers=manage,
        )

        assert response.status_code == 400

    def test_an_empty_removal_list_needs_no_confirmation(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        # The rule is *non-empty*; an implementation that checks presence instead gets this wrong.
        create()

        response = patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "m", "type": "real"}], "remove": []}}
        )

        assert response.status_code == 200

    def test_an_add_alone_needs_no_confirmation(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        assert (
            patch_request(
                api_client, manage, {"metrics": {"add": [{"name": "m", "type": "real"}]}}
            ).status_code
            == 200
        )


class TestEvolveRepository:
    """`repository` is changed key by key, like an entry's `update` (D2)."""

    def test_sets_the_keys_it_is_given_and_clears_those_sent_as_null(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create(repository=examples.REPOSITORY)
        commit_url = "https://git.example.com/{commit}"

        # No `confirm`: it destroys nothing.
        response = patch_request(
            api_client, manage, {"repository": {"commit_url": commit_url, "label": None}}
        )

        assert response.status_code == 200
        assert response.json()["repository"] == {
            "label": None,
            "commit_url": commit_url,
            "range_url": examples.REPOSITORY["range_url"],
        }

    def test_changes_no_column_but_tells_every_worker(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()
        tables = ("sample", "commit", "machine")
        columns = {table: suite_column_names(db_engine, "nts", table) for table in tables}
        before = schema_version_of(db_engine)

        body = patch_request(api_client, manage, {"repository": {"label": "GitHub"}}).json()

        assert {table: suite_column_names(db_engine, "nts", table) for table in tables} == columns
        assert stored_schema(db_engine, "nts") == body
        assert schema_version_of(db_engine) == before + 1

    def test_setting_what_is_stored_changes_nothing(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create(repository=examples.REPOSITORY)
        before = schema_version_of(db_engine)

        response = patch_request(api_client, manage, {"repository": {"label": "GitHub"}})

        assert response.status_code == 200
        assert schema_version_of(db_engine) == before

    @pytest.mark.parametrize(
        "body",
        [
            {"metrics": {"add": [{"name": "code_size", "type": "integer"}]}},
            {"metrics": {"update": [{"name": "compile_time", "unit": "ms"}]}},
            {"machine_fields": {"remove": ["hardware"]}},
        ],
    )
    def test_is_kept_by_a_change_to_the_lists(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
        body: dict[str, Any],
    ) -> None:
        create(repository=examples.REPOSITORY)

        response = patch_request(api_client, manage, body, confirm=True)

        assert response.json()["repository"] == examples.REPOSITORY
        assert stored_schema(db_engine, "nts")["repository"] == examples.REPOSITORY

    def test_can_change_with_the_lists_in_one_request(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        body = patch_request(
            api_client,
            manage,
            {
                "metrics": {"add": [{"name": "code_size", "type": "integer"}]},
                "repository": {"range_url": examples.REPOSITORY["range_url"]},
            },
        ).json()

        assert body["metrics"][-1]["name"] == "code_size"
        assert body["repository"]["range_url"] == examples.REPOSITORY["range_url"]

    def test_a_field_a_template_names_is_only_removed_with_the_template(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        # D2: the whole resulting schema is validated, and the template names `git_sha`.
        commit_url = "https://git.example.com/{commit.git_sha}"
        create(repository={"commit_url": commit_url})
        removal: dict[str, Any] = {"commit_fields": {"remove": ["git_sha"]}}

        refused = patch_request(api_client, manage, removal, confirm=True)

        assert code_of(refused) == "invalid_request"
        assert "commit_url names 'git_sha'" in refused.json()["error"]["message"]
        assert api_client.get(f"{SUITES}/nts").json()["repository"]["commit_url"] == commit_url

        removal["repository"] = {"commit_url": None}
        response = patch_request(api_client, manage, removal, confirm=True)

        assert response.status_code == 200
        assert response.json()["commit_fields"] == []
        assert response.json()["repository"]["commit_url"] is None

    @pytest.mark.parametrize(
        "repository",
        [
            None,
            {"label": ""},
            {"commit_url": "https://{commit}.example.com/"},
            {"commit_url": "https://git.example.com/{commit.author}"},
            {"url": examples.REPOSITORY["commit_url"]},
        ],
    )
    def test_refuses_what_a_schema_would_not_accept(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        repository: Any,
    ) -> None:
        # Null for the whole block too: its keys are cleared one by one.
        create(repository=examples.REPOSITORY)

        response = patch_request(api_client, manage, {"repository": repository})

        assert code_of(response) == "invalid_request"
        assert api_client.get(f"{SUITES}/nts").json()["repository"] == examples.REPOSITORY


class TestEvolveDisplayName:
    """The suite's `display_name` is set, cleared with null, or left alone when omitted (D2)."""

    def test_sets_it_without_confirmation_and_tells_every_worker(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()
        before = schema_version_of(db_engine)

        response = patch_request(api_client, manage, {"display_name": "LLVM test-suite"})

        assert response.status_code == 200
        assert response.json()["display_name"] == "LLVM test-suite"
        assert stored_schema(db_engine, "nts") == response.json()
        assert schema_version_of(db_engine) == before + 1

    def test_null_clears_it_and_omitting_it_keeps_it(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create(display_name="LLVM test-suite")

        kept = patch_request(api_client, manage, {"repository": {"label": "GitHub"}}).json()
        cleared = patch_request(api_client, manage, {"display_name": None}).json()

        assert kept["display_name"] == "LLVM test-suite"
        assert cleared["display_name"] is None

    def test_setting_what_is_stored_changes_nothing(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create(display_name="LLVM test-suite")
        before = schema_version_of(db_engine)

        response = patch_request(api_client, manage, {"display_name": "LLVM test-suite"})

        assert response.status_code == 200
        assert schema_version_of(db_engine) == before

    @pytest.mark.parametrize("display_name", ["", "x" * (DISPLAY_NAME_MAX_LENGTH + 1), "a\x00b"])
    def test_refuses_what_a_schema_would_not_accept(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        manage: dict[str, str],
        display_name: str,
    ) -> None:
        create(display_name="LLVM test-suite")

        response = patch_request(api_client, manage, {"display_name": display_name})

        assert code_of(response) == "invalid_request"
        assert api_client.get(f"{SUITES}/nts").json()["display_name"] == "LLVM test-suite"


class TestEvolveDefaultBranch:
    """The suite's `default_branch` is set, cleared with null, or left alone when omitted (D2)."""

    def test_sets_it_without_confirmation_and_tells_every_worker(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()
        before = schema_version_of(db_engine)

        response = patch_request(api_client, manage, {"default_branch": "release/19.x"})

        assert response.status_code == 200
        assert response.json()["default_branch"] == "release/19.x"
        assert stored_schema(db_engine, "nts") == response.json()
        assert schema_version_of(db_engine) == before + 1

        # Setting what is stored changes nothing.
        assert patch_request(api_client, manage, {"default_branch": "release/19.x"}).is_success
        assert schema_version_of(db_engine) == before + 1

    def test_null_clears_it_and_omitting_it_keeps_it(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create(default_branch="main")

        kept = patch_request(api_client, manage, {"display_name": "LLVM test-suite"}).json()
        cleared = patch_request(api_client, manage, {"default_branch": None}).json()

        assert kept["default_branch"] == "main"
        assert cleared["default_branch"] is None

    def test_refuses_what_a_schema_would_not_accept(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create(default_branch="main")

        response = patch_request(api_client, manage, {"default_branch": ""})

        assert code_of(response) == "invalid_request"
        assert api_client.get(f"{SUITES}/nts").json()["default_branch"] == "main"


def suite_tables_for(engine: Engine) -> Any:
    """The tables of the `nts` suite, built from what the endpoint stored."""
    return build(
        SuiteSchema.model_validate(stored_schema(engine, "nts")), namespace_of(engine, "nts")
    )


def metric_rows(engine: Engine, name: str = "nts") -> list[str]:
    """The names `{suite}.metric` holds, sorted."""
    namespace = namespace_of(engine, name)
    with engine.connect() as connection:
        rows = connection.execute(text(f'SELECT name FROM "{namespace}".metric ORDER BY name'))
        return list(rows.scalars())


class TestMetricRows:
    """`{suite}.metric` holds one row per metric the schema declares, whatever changes it (D5)."""

    def test_creating_a_suite_adds_a_row_per_metric(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        create()

        assert metric_rows(db_engine) == ["compile_time", "execution_time"]

    def test_adding_a_metric_adds_its_row(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "code_size", "type": "integer"}]}}
        )

        assert metric_rows(db_engine) == ["code_size", "compile_time", "execution_time"]

    def test_removing_a_metric_removes_its_row(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        patch_request(api_client, manage, {"metrics": {"remove": ["compile_time"]}}, confirm=True)

        assert metric_rows(db_engine) == ["execution_time"]

    def test_changing_anything_else_leaves_the_rows_alone(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        patch_request(
            api_client,
            manage,
            {
                "metrics": {"update": [{"name": "compile_time", "display_name": "Compile"}]},
                "machine_fields": {"add": [{"name": "os", "type": "text"}], "remove": ["hardware"]},
            },
            confirm=True,
        )

        assert metric_rows(db_engine) == ["compile_time", "execution_time"]


class TestEvolveAgainstStoredData:
    @pytest.fixture
    def populated(self, db_engine: Engine, create: Callable[..., Any]) -> Any:
        """A suite with a machine, a commit, a run and a sample carrying both metrics."""
        create()
        suite = suite_tables_for(db_engine)
        with db_engine.begin() as connection:
            machine = connection.execute(
                insert(suite.machine)
                .values(name="m", hardware="arm64")
                .returning(suite.machine.c.id)
            ).scalar_one()
            commit = connection.execute(
                insert(suite.commit).values(commit="abc").returning(suite.commit.c.id)
            ).scalar_one()
            test = connection.execute(
                insert(suite.test).values(name="t").returning(suite.test.c.id)
            ).scalar_one()
            run = connection.execute(
                insert(suite.run)
                .values(
                    uuid="11111111-1111-4111-8111-111111111111",
                    machine_id=machine,
                    commit_id=commit,
                )
                .returning(suite.run.c.id)
            ).scalar_one()
            connection.execute(
                insert(suite.sample).values(
                    run_id=run, test_id=test, repetition=0, compile_time=1.5, execution_time=2.5
                )
            )
        return suite

    def test_removing_a_metric_keeps_every_other_value(
        self,
        api_client: TestClient,
        db_engine: Engine,
        populated: Any,
        manage: dict[str, str],
    ) -> None:
        response = patch_request(
            api_client, manage, {"metrics": {"remove": ["compile_time"]}}, confirm=True
        )

        assert response.status_code == 200
        with db_engine.connect() as connection:
            assert connection.execute(select(populated.sample.c.execution_time)).scalar_one() == 2.5
            assert connection.execute(select(populated.run.c.uuid)).scalar_one() is not None
        assert "compile_time" not in suite_column_names(db_engine, "nts", "sample")

    def test_adding_a_metric_leaves_existing_rows_without_a_value(
        self,
        api_client: TestClient,
        db_engine: Engine,
        populated: Any,
        manage: dict[str, str],
    ) -> None:
        # D2: adding an entry leaves existing rows with no value for it.
        patch_request(
            api_client, manage, {"metrics": {"add": [{"name": "code_size", "type": "integer"}]}}
        )

        sample = f"{namespace_of(db_engine, 'nts')}.sample"
        with db_engine.connect() as connection:
            added = connection.execute(text(f"SELECT code_size FROM {sample}")).scalar_one()
        assert added is None

    def test_deleting_the_suite_takes_its_data(
        self,
        api_client: TestClient,
        db_engine: Engine,
        populated: Any,
        manage: dict[str, str],
    ) -> None:
        # endpoints.md promises the suite "and all of its data"; the namespace going is what makes
        # every table in it unreachable, so the rows cannot outlive it.
        api_client.delete(f"{SUITES}/nts?confirm=true", headers=manage)

        with db_engine.connect() as connection, pytest.raises(ProgrammingError):
            connection.execute(select(populated.sample.c.run_id)).all()


# D4: entry names are case-sensitive, so each of these is a column of its own, `ID` beside the
# machine's built-in `id`. Unquoted, PostgreSQL would fold `IPC` into `ipc`.
CASE_TWINS: dict[str, Any] = {
    "name": "nts",
    "metrics": [{"name": "IPC", "type": "real"}, {"name": "ipc", "type": "real"}],
    "machine_fields": [
        {"name": "OS", "type": "text"},
        {"name": "os", "type": "text"},
        {"name": "ID", "type": "text"},
    ],
    "commit_fields": [{"name": "SHA", "type": "text"}, {"name": "sha", "type": "text"}],
}


class TestCaseSensitiveNames:
    """Case twins through every write that builds SQL from entry names: the machine and commit
    upserts, sample insert and coverage upsert of a submission, field updates, and schema changes.
    The API-level counterpart of `test_a_name_that_is_a_reserved_word_works_end_to_end` in
    test_suite_tables.py."""

    @pytest.fixture
    def run(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        submitter: dict[str, str],
    ) -> str:
        """The UUID of a run of the twins' suite, with a different value for each twin."""
        assert create(CASE_TWINS).status_code == 201
        response = api_client.post(
            f"{SUITES}/nts/runs",
            json=run_payload(
                machine={"name": "m", "fields": {"OS": "Linux", "os": "debian", "ID": "rack-7"}},
                commit={"value": "c1", "ordinal": 1, "fields": {"SHA": "ABC", "sha": "abc"}},
                tests=[entry("t", {"IPC": 1.5, "ipc": 2.5}, {"IPC": 3.5})],
            ),
            headers=submitter,
        )
        assert response.status_code == 201, response.text
        return str(response.json()["uuid"])

    def test_each_twin_reads_back_its_own_values(self, api_client: TestClient, run: str) -> None:
        samples = api_client.get(f"{SUITES}/nts/runs/{run}/samples").json()["items"]
        assert [sample["metrics"] for sample in samples] == [{"IPC": 1.5, "ipc": 2.5}, {"IPC": 3.5}]

        for metric, values in (("IPC", [1.5, 3.5]), ("ipc", [2.5])):
            series = api_client.get(
                f"{SUITES}/nts/series", params={"machine": "m", "metric": metric}
            )
            assert [point["metrics"][metric] for point in ndjson_lines(series)] == values

        both = api_client.get(
            f"{SUITES}/nts/series", params={"machine": "m", "metric": ["IPC", "ipc"]}
        )
        assert [point["metrics"] for point in ndjson_lines(both)] == [
            {"IPC": 1.5, "ipc": 2.5},
            {"IPC": 3.5},
        ]

    def test_a_field_is_updated_without_its_twin(
        self, api_client: TestClient, manage: dict[str, str], run: str
    ) -> None:
        machine = api_client.patch(
            f"{SUITES}/nts/machines/m", json={"fields": {"OS": "Ubuntu"}}, headers=manage
        )
        commit = api_client.patch(
            f"{SUITES}/nts/commits/c1", json={"fields": {"sha": "def"}}, headers=manage
        )

        assert machine.status_code == 200, machine.text
        assert machine.json()["fields"] == {"OS": "Ubuntu", "os": "debian", "ID": "rack-7"}
        assert commit.status_code == 200, commit.text
        assert commit.json()["fields"] == {"SHA": "ABC", "sha": "def"}

    def test_a_twin_can_be_added_updated_and_removed(
        self, api_client: TestClient, db_engine: Engine, manage: dict[str, str], run: str
    ) -> None:
        added = patch_request(
            api_client,
            manage,
            {
                "metrics": {
                    "add": [{"name": "Ipc", "type": "real"}],
                    "update": [{"name": "IPC", "display_name": "Instructions per cycle"}],
                }
            },
        )
        assert added.status_code == 200, added.text
        assert added.json()["metrics"][0]["display_name"] == "Instructions per cycle"

        removed = patch_request(api_client, manage, {"metrics": {"remove": ["IPC"]}}, confirm=True)

        assert removed.status_code == 200, removed.text
        metrics = ["ipc", "Ipc"]
        assert suite_column_names(db_engine, "nts", "sample") == [
            "run_id",
            "test_id",
            "repetition",
            *metrics,
        ]
        assert suite_column_names(db_engine, "nts", "test_coverage") == [
            "machine_id",
            "test_id",
            *metrics,
        ]
        # A set: the database's collation decides how `ipc` and `Ipc` sort.
        assert set(metric_rows(db_engine)) == set(metrics)
        samples = api_client.get(f"{SUITES}/nts/runs/{run}/samples").json()["items"]
        assert [sample["metrics"] for sample in samples] == [{"ipc": 2.5}, {}]


class TestNoOpEvolve:
    def test_an_empty_request_changes_nothing_and_bumps_nothing(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        # A no-op must not make every other worker reload for a change that did not happen (D2).
        created = create().json()
        before = schema_version_of(db_engine)

        response = patch_request(api_client, manage, {})

        assert response.status_code == 200
        assert response.json() == created
        with db_engine.connect() as connection:
            assert (
                connection.execute(text("SELECT version FROM schema_version")).scalar_one()
                == before
            )


class TestDelete:
    def test_removes_the_suite_and_its_namespace(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()
        namespace = namespace_of(db_engine, "nts")

        response = api_client.delete(f"{SUITES}/nts?confirm=true", headers=manage)

        assert response.status_code == 204
        assert response.content == b""
        assert api_client.get(f"{SUITES}/nts").status_code == 404
        assert api_client.get(SUITES).json()["items"] == []
        assert namespace not in inspect(db_engine).get_schema_names()

    def test_needs_confirming(
        self,
        api_client: TestClient,
        db_engine: Engine,
        create: Callable[..., Any],
        manage: dict[str, str],
    ) -> None:
        create()

        response = api_client.delete(f"{SUITES}/nts", headers=manage)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"
        assert namespace_of(db_engine, "nts") in inspect(db_engine).get_schema_names()

    def test_confirm_false_is_not_a_confirmation(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()

        assert api_client.delete(f"{SUITES}/nts?confirm=false", headers=manage).status_code == 400

    def test_is_404_for_a_suite_that_is_not_there(
        self, api_client: TestClient, manage: dict[str, str]
    ) -> None:
        response = api_client.delete(f"{SUITES}/nope?confirm=true", headers=manage)

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_resolves_the_suite_before_asking_for_confirmation(
        self, api_client: TestClient, manage: dict[str, str]
    ) -> None:
        # Deliberate and observable: suite existence is public through `GET /api/projects`, so
        # answering 404 first leaks nothing and tells the caller the more useful thing.
        response = api_client.delete(f"{SUITES}/nope", headers=manage)

        assert response.status_code == 404

    def test_frees_the_name_for_reuse(
        self, api_client: TestClient, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        create()
        api_client.delete(f"{SUITES}/nts?confirm=true", headers=manage)

        assert create().status_code == 201


class TestConcurrentWrites:
    """Two workers changing one suite at once (D2).

    Driven by calling the endpoint functions directly on threads rather than through the test
    client, which serializes requests through a single portal and so could not overlap two
    transactions. These are the cases the version counter cannot help with: it is a read-path cache,
    and the hazard lives between a read and a write.
    """

    @staticmethod
    def add_metric(engine: Engine, name: str, metric: str) -> Any:
        return patch_schema(
            PROJECT,
            name,
            SchemaPatch.model_validate({"metrics": {"add": [{"name": metric, "type": "real"}]}}),
            engine,
        )

    @staticmethod
    def create_concurrently(engine: Engine, names: list[str]) -> list[Any]:
        """Create a suite under each name at once, and return what each creation returned or
        raised."""
        barrier = threading.Barrier(len(names))
        outcomes: list[Any] = [None] * len(names)

        def create(index: int) -> None:
            barrier.wait()
            try:
                body = SuiteSchema.model_validate({**NTS, "name": names[index]})
                outcomes[index] = create_suite(PROJECT, body, engine, Response())
            except BaseException as error:
                outcomes[index] = error

        threads = [threading.Thread(target=create, args=(i,)) for i in range(len(names))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        return outcomes

    def test_of_two_concurrent_creations_of_one_name_the_second_is_a_duplicate(
        self, db_engine: Engine
    ) -> None:
        """Each creation gets a namespace of its own, so the loser fails on the suite name, and gets
        `duplicate`, rather than on its namespace, which would be a 500."""
        outcomes = self.create_concurrently(db_engine, ["nts", "nts"])

        created = [outcome for outcome in outcomes if isinstance(outcome, SuiteSchema)]
        refused = [outcome for outcome in outcomes if isinstance(outcome, ApiError)]
        assert len(created) == 1 and len(refused) == 1, outcomes
        assert refused[0].code is ErrorCode.DUPLICATE
        # The loser leaves nothing behind.
        prefixed = [
            n for n in inspect(db_engine).get_schema_names() if n.startswith(NAMESPACE_PREFIX)
        ]
        assert prefixed == [namespace_of(db_engine, "nts")]

    def test_two_suites_created_concurrently_get_namespaces_of_their_own(
        self, db_engine: Engine
    ) -> None:
        outcomes = self.create_concurrently(db_engine, ["nts", "other"])

        assert all(isinstance(outcome, SuiteSchema) for outcome in outcomes), outcomes
        assert namespace_of(db_engine, "nts") != namespace_of(db_engine, "other")

    def test_neither_of_two_concurrent_additions_is_lost(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        """The lost update a registry snapshot would cause.

        Both changes emit DDL, so if the second computed its new schema from a stale base it would
        still add its column while writing a `schema_json` that never mentions the first. The column
        would then be orphaned: invisible to every GET, unwritable because submissions reject
        undeclared keys (O1), and impossible to re-add. The row lock is what prevents it.
        """
        create()
        barrier = threading.Barrier(2)
        failures: list[BaseException] = []

        def add(metric: str) -> None:
            barrier.wait()
            try:
                self.add_metric(db_engine, "nts", metric)
            except BaseException as error:
                failures.append(error)

        threads = [threading.Thread(target=add, args=(m,)) for m in ("aaa", "bbb")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        assert not failures, failures
        declared = {m["name"] for m in stored_schema(db_engine, "nts")["metrics"]}
        assert {"aaa", "bbb"} <= declared
        # The assertion that actually catches it: no column exists that the schema does not declare.
        assert set(suite_column_names(db_engine, "nts", "sample")) == declared | {
            "run_id",
            "test_id",
            "repetition",
        }

    def test_a_change_racing_a_delete_does_not_deadlock(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        """A change and a delete take their locks in the same order, so neither waits on the other.

        With the DDL first and the row second, these two deadlock: the change holds the table and
        wants the row, the delete holds the row and wants the table. Either a 404 (the delete won)
        or success (the change won) is a correct outcome; a deadlock is not.
        """
        create()
        barrier = threading.Barrier(2)
        outcomes: list[str] = []

        def change() -> None:
            barrier.wait()
            try:
                self.add_metric(db_engine, "nts", "aaa")
                outcomes.append("changed")
            except ApiError as error:
                outcomes.append(f"change:{error.code.value}")

        def remove() -> None:
            barrier.wait()
            try:
                delete_suite(PROJECT, "nts", db_engine, confirm=True)
                outcomes.append("deleted")
            except ApiError as error:
                outcomes.append(f"delete:{error.code.value}")

        threads = [threading.Thread(target=change), threading.Thread(target=remove)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)

        assert all(not thread.is_alive() for thread in threads), "a write never finished"
        # Whoever lost says so with a 404, never with an internal error.
        assert {"deleted"} <= set(outcomes), outcomes
        assert all(outcome in {"changed", "deleted", "change:not_found"} for outcome in outcomes), (
            outcomes
        )

    def test_an_update_only_change_after_a_delete_is_404(
        self, db_engine: Engine, create: Callable[..., Any], manage: dict[str, str]
    ) -> None:
        """An update emits no DDL, so nothing else would notice the suite had gone.

        Without the locked read this returns 200 and the detail body of a suite that no longer
        exists, because the `UPDATE` simply matches no rows.
        """
        create()
        delete_suite(PROJECT, "nts", db_engine, confirm=True)

        with pytest.raises(ApiError) as raised:
            patch_schema(
                PROJECT,
                "nts",
                SchemaPatch.model_validate(
                    {"metrics": {"update": [{"name": "compile_time", "unit": "ms"}]}}
                ),
                db_engine,
            )

        assert raised.value.code is ErrorCode.NOT_FOUND

    def test_a_change_blocked_by_a_reader_is_retryable(
        self, db_engine: Engine, create: Callable[..., Any]
    ) -> None:
        """D2's bounded wait: a change that cannot take its locks gives up with I4's `retry`.

        Adding a metric needs ACCESS EXCLUSIVE on the suite's sample table, which an open read holds
        it out of for longer than the change is willing to wait.
        """
        create()

        with db_engine.begin() as reader:
            reader.execute(text(f'SELECT 1 FROM "{namespace_of(db_engine, "nts")}".sample LIMIT 1'))
            with pytest.raises(ApiError) as raised:
                self.add_metric(db_engine, "nts", "aaa")

        assert raised.value.code is ErrorCode.RETRY
        assert "aaa" not in suite_column_names(db_engine, "nts", "sample")


class TestWriteAuthorization:
    @pytest.mark.parametrize(
        ("method", "path"),
        [("post", SUITES), ("patch", f"{SUITES}/nts/schema"), ("delete", f"{SUITES}/nts")],
    )
    def test_a_write_needs_a_credential(
        self, api_client: TestClient, create: Callable[..., Any], method: str, path: str
    ) -> None:
        response = api_client.request(method.upper(), path, json={})

        assert response.status_code == 401
        assert code_of(response) == "unauthorized"

    @pytest.mark.parametrize(
        ("method", "path"),
        [("post", SUITES), ("patch", f"{SUITES}/nts/schema"), ("delete", f"{SUITES}/nts")],
    )
    def test_a_write_is_403_for_a_key_below_manage(
        self,
        api_client: TestClient,
        create: Callable[..., Any],
        make_key: Callable[..., str],
        bearer: Callable[[str], dict[str, str]],
        method: str,
        path: str,
    ) -> None:
        response = api_client.request(
            method.upper(), path, json={}, headers=bearer(make_key(Scope.TRIAGE))
        )

        assert response.status_code == 403
        assert code_of(response) == "forbidden"

    @pytest.mark.parametrize("method", ["patch", "delete"])
    def test_scope_is_checked_before_the_suite_is_resolved(
        self,
        api_client: TestClient,
        make_key: Callable[..., str],
        bearer: Callable[[str], dict[str, str]],
        method: str,
    ) -> None:
        # I5: resolving first and answering 404 would let an under-scoped caller enumerate which
        # suites exist.
        path = f"{SUITES}/nope/schema" if method == "patch" else f"{SUITES}/nope"

        response = api_client.request(
            method.upper(), path, json={}, headers=bearer(make_key(Scope.TRIAGE))
        )

        assert response.status_code == 403

    @pytest.mark.parametrize("method", ["patch", "delete"])
    def test_a_missing_credential_outranks_an_unknown_suite(
        self, api_client: TestClient, method: str
    ) -> None:
        path = f"{SUITES}/nope/schema" if method == "patch" else f"{SUITES}/nope"

        assert api_client.request(method.upper(), path, json={}).status_code == 401

    def test_a_higher_scope_may_write(
        self,
        api_client: TestClient,
        make_key: Callable[..., str],
        bearer: Callable[[str], dict[str, str]],
    ) -> None:
        # I5's hierarchy: a key grants its own scope plus every lower one.
        response = api_client.post(SUITES, json=NTS, headers=bearer(make_key(Scope.ADMIN)))

        assert response.status_code == 201
