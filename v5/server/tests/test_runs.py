"""The run endpoints (E4).

Driven over the real application and a real database, because almost everything worth checking here
is what PostgreSQL ends up holding: the rows a submission's samples become (O1), the machine,
commit and tests it creates on the way (O2, O8), the cascade a delete reaches, and the atomicity
that has to hold across all of it.

The payload's own validation lives in `test_submission.py`, which drives `validate_submission`
directly; this module checks that the endpoint wires it up, and then everything that only exists
once a database is involved.
"""

from __future__ import annotations

import gzip
import json
from collections.abc import Callable, Iterator, Sequence
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlencode
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select, text, update

from conftest import (
    PROFILE_DOCUMENT,
    code_of,
    encoded_profile,
    entry,
    ndjson_lines,
    recent,
    run_payload,
    suite_path,
    uuids_in,
    walk_pages,
)
from introspection import counted, counting_statements
from lnt_v5.app import create_app
from lnt_v5.config import Settings
from lnt_v5.routes.commits import COMMITS_PATH
from lnt_v5.routes.machines import MACHINES_PATH
from lnt_v5.routes.runs import RUNS_PATH
from lnt_v5.routes.suites import patch_schema
from lnt_v5.scopes import Scope
from lnt_v5.suites.evolve import SchemaPatch
from lnt_v5.suites.profile_document import instructions, stored_profile
from lnt_v5.suites.submission import validate_submission
from lnt_v5.suites.tables import INTEGER_MAX, INTEGER_MIN, SuiteTables

RUNS = RUNS_PATH.format(project="nts", suite="nts")
MACHINES = MACHINES_PATH.format(project="nts", suite="nts")
COMMITS = COMMITS_PATH.format(project="nts", suite="nts")

# Two reals and an integer, so that a sample row can be checked for the columns a submission did
# *not* mention as well as the ones it did, and fields on both entities for O2's reconciliation.
NTS: dict[str, Any] = {
    "name": "nts",
    "metrics": [
        {"name": "execution_time", "type": "real"},
        {"name": "compile_time", "type": "real"},
        {"name": "compile_status", "type": "integer"},
    ],
    # `hardware` and `author` are searchable so that the run list's `?search=`, which O4 extends to
    # the run's machine and commit, has a field of each to reach.
    "machine_fields": [
        {"name": "hardware", "type": "text", "searchable": True},
        {"name": "core_count", "type": "integer"},
    ],
    "commit_fields": [
        {"name": "git_sha", "type": "text"},
        {"name": "author", "type": "text", "searchable": True},
    ],
}

METRICS = [metric["name"] for metric in NTS["metrics"]]

# What a submission measures when the test does not care what it measured. `conftest.run_payload`
# defaults to no tests at all, which is the minimal O1 body; most of these tests want a run that
# produced a row, so they start from one entry instead.
MEASURED = [entry("suite/one", {"execution_time": 1.5})]

# What endpoints.md scopes above `read`, with a body each accepts.
WRITES = [
    ("post", RUNS, Scope.SUBMIT),
    ("delete", f"{RUNS}/{{uuid}}", Scope.MANAGE),
]


def payload(**overrides: Any) -> dict[str, Any]:
    """O1's body with one test entry, and whichever keys a test cares about replaced.

    The body's shape is `conftest.run_payload`'s, shared with `test_submission.py`; all this adds
    is the default these endpoint tests want.
    """
    return run_payload(**{"tests": MEASURED, **overrides})


@pytest.fixture
def suite(make_api_suite: Callable[[dict[str, Any]], SuiteTables]) -> SuiteTables:
    """The `nts` suite, created through the API, with its tables for reading the database back."""
    return make_api_suite(NTS)


@pytest.fixture
def submit(
    api_client: TestClient, submitter: dict[str, str], suite: SuiteTables
) -> Callable[..., Any]:
    """Submit a run. Named keys replace the corresponding top-level key of the payload."""

    def post(**overrides: Any) -> Any:
        return api_client.post(RUNS, json=payload(**overrides), headers=submitter)

    return post


@pytest.fixture
def submitted(submit: Callable[..., Any]) -> Callable[..., Any]:
    """Submit a run and hand back its body, having insisted the submission succeeded."""

    def post(**overrides: Any) -> Any:
        response = submit(**overrides)
        assert response.status_code == 201, response.text
        return response.json()

    return post


def samples(
    db_engine: Engine, suite: SuiteTables, metrics: Sequence[str] = METRICS
) -> list[dict[str, Any]]:
    """Every sample row in the suite, named by its test, in an order a test can compare against."""
    with db_engine.connect() as connection:
        rows = (
            connection.execute(
                select(
                    suite.test.c.name.label("test"),
                    *(suite.sample.c[metric] for metric in metrics),
                ).join_from(suite.sample, suite.test, suite.test.c.id == suite.sample.c.test_id)
            )
            .mappings()
            .all()
        )
    return sorted((dict(row) for row in rows), key=repr)


def several_functions(seed: int) -> dict[str, Any]:
    """A profile document of several functions of several instructions, which `seed` varies."""
    return {
        "disassembly_format": "raw",
        "counters": {"cycles": 1000 + seed},
        "functions": [
            {
                "name": f"function-{index}",
                "instructions": [
                    {
                        "address": 4096 * index + 4 * offset,
                        "counters": {"cycles": float(seed + index + offset)},
                        "text": f"op{seed} {index}, {offset}",
                    }
                    for offset in range(index + 2)
                ],
            }
            for index in range(4)
        ],
    }


def profiles(db_engine: Engine, suite: SuiteTables) -> list[dict[str, Any]]:
    """Every profile row in the suite, named by its test."""
    with db_engine.connect() as connection:
        rows = (
            connection.execute(
                select(
                    suite.test.c.name.label("test"),
                    suite.profile.c.uuid,
                    suite.profile.c.created_at,
                    suite.profile.c.disassembly_format,
                    suite.profile.c.counters,
                ).join_from(suite.profile, suite.test, suite.test.c.id == suite.profile.c.test_id)
            )
            .mappings()
            .all()
        )
    return sorted((dict(row) for row in rows), key=lambda row: str(row["test"]))


class TestSubmit:
    def test_returns_the_created_run_and_where_to_find_it(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        response = submit()

        assert response.status_code == 201
        assert response.headers["Location"] == f"{RUNS}/{response.json()['uuid']}"
        assert api_client.get(response.headers["Location"]).json() == response.json()

    def test_carries_exactly_the_keys_endpoints_md_names(
        self, submitted: Callable[..., Any]
    ) -> None:
        # I4: `machine` and `commit` are the referenced entity's identifier rather than a nested
        # object, and every documented key is present.
        body = submitted(run_parameters={"build_config": "Release"})

        assert set(body) == {
            "uuid",
            "machine",
            "commit",
            "submitted_at",
            "measured_at",
            "independent_samples",
            "run_parameters",
        }
        assert body["machine"] == "linux"
        assert body["commit"] == "abc123"
        assert body["run_parameters"] == {"build_config": "Release"}

    @pytest.mark.parametrize("version", ["4", 5, None])
    def test_requires_the_one_format_version_that_exists(
        self, submit: Callable[..., Any], version: Any
    ) -> None:
        response = submit(format_version=version)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_requires_format_version_to_be_there_at_all(
        self, api_client: TestClient, submitter: dict[str, str], suite: SuiteTables
    ) -> None:
        body = payload()
        del body["format_version"]

        assert api_client.post(RUNS, json=body, headers=submitter).status_code == 400

    def test_run_parameters_default_to_an_empty_object(self, submitted: Callable[..., Any]) -> None:
        assert submitted()["run_parameters"] == {}

    def test_run_parameters_round_trip_verbatim(self, submitted: Callable[..., Any]) -> None:
        parameters = {"flags": ["-O2", "-g"], "nested": {"jobs": 8, "ok": True}, "none": None}

        assert submitted(run_parameters=parameters)["run_parameters"] == parameters

    @pytest.mark.parametrize(
        "parameters",
        [
            {"x": float("nan")},
            {"x": float("inf")},
            {"x": float("-inf")},
            {"nested": {"deep": [1, float("nan")]}},
        ],
    )
    def test_refuses_a_non_finite_number_in_run_parameters(
        self,
        api_client: TestClient,
        submitter: dict[str, str],
        suite: SuiteTables,
        parameters: dict[str, Any],
    ) -> None:
        # O1: JSON has no literal for any of these, but Python's parser accepts all three and JSONB
        # does not, so one would otherwise fail in the database -- a 500 for a value the caller
        # supplied, which I4 makes an `invalid_request`. Serialized here with `json.dumps`, which
        # emits them, rather than through the client, which may refuse to.
        response = api_client.post(
            RUNS,
            content=json.dumps(payload(run_parameters=parameters)),
            headers={**submitter, "content-type": "application/json"},
        )

        assert response.status_code == 400, response.text
        assert code_of(response) == "invalid_request"

    def test_accepts_a_run_that_measured_nothing(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # O1: a run that measured nothing is still a run.
        submitted(tests=[])

        assert counted(db_engine, suite, "run") == 1
        assert samples(db_engine, suite) == []

    @pytest.mark.parametrize(
        "overrides",
        [
            {"machine": {"name": "lin\x00ux"}},
            {"commit": {"value": "abc\x00123"}},
            {"machine": {"name": "linux", "fields": {"hardware": "x86\x0064"}}},
            {"run_parameters": {"build_config": "Rel\x00ease"}},
            {"run_parameters": {"bu\x00ild": "Release"}},
            {"tests": [entry("suite/o\x00ne")]},
        ],
    )
    def test_a_nul_character_anywhere_is_a_bad_request_rather_than_a_fault(
        self, submit: Callable[..., Any], overrides: dict[str, Any]
    ) -> None:
        # D3: PostgreSQL stores a NUL in neither `text` nor `jsonb`, and raises a `DataError` that
        # nothing attributes -- so without the checks in front of the write every one of these
        # would reach the catch-all handler as a 500 for a value the caller supplied. One case per
        # place a submission can carry a string, because the rule is only worth anything if it
        # holds at all of them.
        response = submit(**overrides)

        assert response.status_code == 400, response.text
        assert code_of(response) == "invalid_request"

    def test_is_404_for_a_suite_that_is_not_there(
        self, api_client: TestClient, submitter: dict[str, str]
    ) -> None:
        response = api_client.post(f"{suite_path('nope')}/runs", json=payload(), headers=submitter)

        assert response.status_code == 404
        assert code_of(response) == "not_found"


class TestUuid:
    def test_keeps_the_one_the_client_supplied(self, submitted: Callable[..., Any]) -> None:
        given = "550e8400-e29b-41d4-a716-446655440000"

        assert submitted(uuid=given)["uuid"] == given

    def test_normalizes_it_to_lowercase(self, submitted: Callable[..., Any]) -> None:
        # O1: stored lowercased, which is also the form the `Location` header and every later
        # lookup use.
        assert submitted(uuid="550E8400-E29B-41D4-A716-446655440000")["uuid"] == (
            "550e8400-e29b-41d4-a716-446655440000"
        )

    def test_generates_one_when_the_submission_omits_it(
        self, submitted: Callable[..., Any]
    ) -> None:
        generated = submitted()["uuid"]

        assert UUID(generated).version == 4
        assert generated == generated.lower()

    def test_generates_a_different_one_for_each_run(self, submitted: Callable[..., Any]) -> None:
        # endpoints.md: v5 always creates a new run, so two submissions for the same machine and
        # commit are two runs.
        assert submitted()["uuid"] != submitted()["uuid"]

    def test_refuses_one_that_is_not_in_the_hyphenated_form(
        self, submit: Callable[..., Any]
    ) -> None:
        # One case rather than the matrix: what the endpoint owes is that a UUID O1 refuses comes
        # back as I4's 400 in the error envelope. Which spellings are refused -- braced, prefixed,
        # a digit short, a trailing newline -- is `test_submission.py`'s, which settles it without
        # a CREATE SCHEMA per case.
        response = submit(uuid="550e8400e29b41d4a716446655440000")

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_refuses_a_uuid_a_run_already_has(self, submit: Callable[..., Any]) -> None:
        # I4 gives this `duplicate` rather than the generic conflict: the run is already stored,
        # most likely by an earlier attempt whose response was lost, so the bot is done and must not
        # resubmit under a fresh UUID.
        given = "550e8400-e29b-41d4-a716-446655440000"
        assert submit(uuid=given).status_code == 201

        response = submit(uuid=given)

        assert response.status_code == 409
        assert code_of(response) == "duplicate"

    def test_the_duplicate_check_sees_through_the_case(self, submit: Callable[..., Any]) -> None:
        # Runs are stored lowercased, so two spellings of one UUID are one UUID.
        assert submit(uuid="550e8400-e29b-41d4-a716-446655440000").status_code == 201

        response = submit(uuid="550E8400-E29B-41D4-A716-446655440000")

        assert response.status_code == 409
        assert code_of(response) == "duplicate"

    def test_a_refused_duplicate_leaves_the_first_run_alone(
        self, db_engine: Engine, suite: SuiteTables, submit: Callable[..., Any]
    ) -> None:
        given = "550e8400-e29b-41d4-a716-446655440000"
        submit(uuid=given)

        submit(uuid=given, tests=[entry("suite/other", {"execution_time": 9.0})])

        assert counted(db_engine, suite, "run") == 1
        assert [row["test"] for row in samples(db_engine, suite)] == ["suite/one"]


class TestSubmittedAt:
    def test_is_the_value_the_database_recorded(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # D5 and O1: the column's `now()` default rather than anything this process computed, so
        # that concurrent workers agree on the ordering it defines. The response is that value read
        # back, not a second opinion.
        body = submitted()

        with db_engine.connect() as connection:
            stored = connection.execute(select(suite.run.c.submitted_at)).scalar_one()
        assert datetime.fromisoformat(body["submitted_at"]) == stored

    def test_is_serialized_as_utc(self, submitted: Callable[..., Any]) -> None:
        # D5: always rendered in UTC with a `Z` suffix.
        assert submitted()["submitted_at"].endswith("Z")

    def test_is_roughly_now(self, submitted: Callable[..., Any]) -> None:
        assert recent(datetime.fromisoformat(submitted()["submitted_at"]))

    def test_the_submission_cannot_supply_it(self, submit: Callable[..., Any]) -> None:
        # O1 has no such key, and `extra="forbid"` is what turns sending one into a 400 rather than
        # a value silently ignored.
        response = submit(submitted_at="2020-01-01T00:00:00Z")

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"


class TestMeasuredAt:
    @pytest.mark.parametrize("overrides", [{}, {"measured_at": None}])
    def test_defaults_to_exactly_submitted_at(
        self, submitted: Callable[..., Any], overrides: dict[str, Any]
    ) -> None:
        # D5: the same `now()` as `submitted_at`, which PostgreSQL fixes for the transaction.
        body = submitted(**overrides)

        assert body["measured_at"] == body["submitted_at"]

    def test_keeps_the_submitted_value_in_utc(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        body = submitted(measured_at="2020-06-01T14:00:00+02:00")

        assert body["measured_at"] == "2020-06-01T12:00:00Z"
        assert recent(datetime.fromisoformat(body["submitted_at"]))
        with db_engine.connect() as connection:
            stored = connection.execute(select(suite.run.c.measured_at)).scalar_one()
        assert stored == datetime(2020, 6, 1, 12, 0, tzinfo=UTC)

    def test_accepts_a_time_after_the_submission(self, submitted: Callable[..., Any]) -> None:
        # D5: the server does not second-guess a producer's clock.
        assert (
            submitted(measured_at="2999-01-01T00:00:00Z")["measured_at"] == "2999-01-01T00:00:00Z"
        )

    def test_is_in_the_run_list(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(measured_at="2020-06-01T12:00:00Z")

        assert listed(api_client).json()["items"][0]["measured_at"] == "2020-06-01T12:00:00Z"


class TestIndependentSamples:
    def test_defaults_to_false(self, submitted: Callable[..., Any]) -> None:
        assert submitted()["independent_samples"] is False

    def test_is_stored_and_returned_in_the_detail_and_the_list(
        self,
        db_engine: Engine,
        suite: SuiteTables,
        api_client: TestClient,
        submitted: Callable[..., Any],
    ) -> None:
        # E4: in the list as well, since Compare needs it for every run it lists.
        body = submitted(independent_samples=True)

        assert body["independent_samples"] is True
        assert api_client.get(f"{RUNS}/{body['uuid']}").json()["independent_samples"] is True
        assert listed(api_client).json()["items"][0]["independent_samples"] is True
        with db_engine.connect() as connection:
            assert connection.execute(select(suite.run.c.independent_samples)).scalar_one() is True

    def test_rejects_null(self, submit: Callable[..., Any]) -> None:
        response = submit(independent_samples=None)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"


class TestImplicitCreation:
    """O2: the machine, the commit and the tests a run names are created if they are not there."""

    def test_creates_the_machine_with_what_the_submission_sent(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(
            machine={
                "name": "linux",
                "display_name": "Linux / x86-64",
                "tracked": False,
                "fields": {"hardware": "x86_64", "core_count": 8},
            }
        )

        machine = api_client.get(f"{MACHINES}/linux").json()
        assert machine["display_name"] == "Linux / x86-64"
        assert machine["tracked"] is False
        assert machine["fields"] == {"hardware": "x86_64", "core_count": 8}

    def test_creates_the_commit_with_what_the_submission_sent(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "ordinal": 42, "fields": {"author": "Jane"}})

        commit = api_client.get(f"{COMMITS}/abc123").json()
        assert commit["ordinal"] == 42
        assert commit["fields"] == {"git_sha": None, "author": "Jane"}

    def test_creates_every_test_it_names(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        submitted(tests=[entry("suite/one"), entry("suite/two"), entry("other/three")])

        assert counted(db_engine, suite, "test") == 3

    def test_reuses_the_machine_commit_and_tests_of_an_earlier_run(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        submitted()
        submitted()

        assert counted(db_engine, suite, "run") == 2
        assert counted(db_engine, suite, "machine") == 1
        assert counted(db_engine, suite, "commit") == 1
        assert counted(db_engine, suite, "test") == 1

    def test_the_created_machine_is_addressable_by_the_name_that_was_submitted(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # I1: the response binds `machine` to the machine's own identifier, so the value a client
        # reads off a run is the one it addresses the machine with.
        body = submitted(machine={"name": "linux-x86_64"})

        assert api_client.get(f"{MACHINES}/{body['machine']}").json()["name"] == "linux-x86_64"

    def test_the_created_commit_is_addressable_by_the_value_that_was_submitted(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        body = submitted(commit={"value": "014621ede7c1"})

        assert api_client.get(f"{COMMITS}/{body['commit']}").json()["value"] == "014621ede7c1"

    @pytest.mark.parametrize("name", ["a/b", ".", ".."])
    def test_refuses_a_machine_name_no_url_could_address(
        self, submit: Callable[..., Any], name: str
    ) -> None:
        # I1: implicit creation is bound by the same rule as explicit creation, since the machine
        # would otherwise exist at an address nothing can reach.
        response = submit(machine={"name": name})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize("value", ["a/b", ".", ".."])
    def test_refuses_a_commit_value_no_url_could_address(
        self, submit: Callable[..., Any], value: str
    ) -> None:
        response = submit(commit={"value": value})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_refuses_a_machine_name_containing_a_percent_sign(
        self, submit: Callable[..., Any]
    ) -> None:
        # I1: the server would route the name, encoded, but not every client would.
        response = submit(machine={"name": "a%2Fb"})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_refuses_a_commit_value_containing_a_percent_sign(
        self, submit: Callable[..., Any]
    ) -> None:
        response = submit(commit={"value": "a%2Fb"})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"


class TestMetadataReconciliation:
    """O2 end to end: a submission never overwrites metadata, and only fills in what is missing."""

    def test_a_matching_value_is_accepted(self, submit: Callable[..., Any]) -> None:
        machine = {"name": "linux", "fields": {"hardware": "x86_64"}}
        assert submit(machine=machine).status_code == 201

        assert submit(machine=machine).status_code == 201

    def test_a_stored_null_is_filled_in(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # How a producer that starts sending a newly declared field populates the records that
        # predate it.
        submitted(machine={"name": "linux", "fields": {"hardware": "x86_64"}})

        submitted(machine={"name": "linux", "fields": {"core_count": 8}})

        assert api_client.get(f"{MACHINES}/linux").json()["fields"] == {
            "hardware": "x86_64",
            "core_count": 8,
        }

    def test_a_contradicted_field_is_a_conflict(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        submit(machine={"name": "linux", "fields": {"hardware": "x86_64"}})

        response = submit(machine={"name": "linux", "fields": {"hardware": "aarch64"}})

        # I4's generic `conflict`: none of the more specific 409s describes machine metadata.
        assert response.status_code == 409
        assert code_of(response) == "conflict"
        assert api_client.get(f"{MACHINES}/linux").json()["fields"]["hardware"] == "x86_64"

    def test_a_contradicted_commit_field_is_a_conflict_too(
        self, submit: Callable[..., Any]
    ) -> None:
        submit(commit={"value": "abc123", "fields": {"author": "Jane"}})

        response = submit(commit={"value": "abc123", "fields": {"author": "Ashok"}})

        assert response.status_code == 409
        assert code_of(response) == "conflict"

    def test_tracked_is_first_write_wins(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # O1 and O2 exclude `tracked` from the match: it is a policy flag operators change, so a
        # later submission disagreeing about it is ignored rather than refused.
        submitted(machine={"name": "linux", "tracked": False})

        submitted(machine={"name": "linux", "tracked": True})

        assert api_client.get(f"{MACHINES}/linux").json()["tracked"] is False

    @pytest.mark.parametrize("stored", [None, "Linux"])
    @pytest.mark.parametrize("sent", ["Linux / x86", None])
    def test_the_display_name_is_ignored_for_an_existing_machine(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        stored: str | None,
        sent: str | None,
    ) -> None:
        # O1 and O2: neither matched nor filled in, even over a stored null: the UI names the
        # machine as whoever edits its display name chose, which a submission never undoes.
        submitted(machine={"name": "linux", "display_name": stored})

        submitted(machine={"name": "linux", "display_name": sent})

        assert api_client.get(f"{MACHINES}/linux").json()["display_name"] == stored

    @pytest.mark.parametrize("display_name", ["", "x" * 257])
    def test_refuses_a_display_name_that_is_empty_or_too_long(
        self, submit: Callable[..., Any], display_name: str
    ) -> None:
        response = submit(machine={"name": "linux", "display_name": display_name})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_creating_sets_the_days_after_which_to_delete_the_machine_and_the_commit(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # O1 and O10.
        submitted(
            machine={"name": "pr-1234", "delete_after_inactive_days": 30},
            commit={"value": "pr-1234", "delete_after_inactive_days": 7},
        )

        assert api_client.get(f"{MACHINES}/pr-1234").json()["delete_after_inactive_days"] == 30
        assert api_client.get(f"{COMMITS}/pr-1234").json()["delete_after_inactive_days"] == 7

    @pytest.mark.parametrize("stored", [None, 30])
    @pytest.mark.parametrize("sent", [7, None])
    def test_the_days_after_which_to_delete_are_ignored_for_an_existing_entity(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        stored: int | None,
        sent: int | None,
    ) -> None:
        # O2: neither matched nor filled in, even over a stored null, so that a submission can
        # neither schedule the deletion of an existing machine or commit nor cancel it.
        submitted(
            machine={"name": "linux", "delete_after_inactive_days": stored},
            commit={"value": "abc123", "delete_after_inactive_days": stored},
        )

        submitted(
            machine={"name": "linux", "delete_after_inactive_days": sent},
            commit={"value": "abc123", "delete_after_inactive_days": sent},
        )

        assert api_client.get(f"{MACHINES}/linux").json()["delete_after_inactive_days"] == stored
        assert api_client.get(f"{COMMITS}/abc123").json()["delete_after_inactive_days"] == stored

    @pytest.mark.parametrize("entity", ["machine", "commit"])
    def test_refuses_days_out_of_range(self, submit: Callable[..., Any], entity: str) -> None:
        identity = {"machine": {"name": "linux"}, "commit": {"value": "abc123"}}[entity]

        response = submit(**{entity: {**identity, "delete_after_inactive_days": 0}})

        assert response.status_code == 400

    def test_two_submitters_sending_different_subsets_coexist(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        # The property O2 is really after: a key a submission omits is not compared at all, so a
        # producer that knows the hardware and one that knows the core count both succeed, and
        # neither is broken by the other having filled in a field it does not send.
        hardware = {"name": "linux", "fields": {"hardware": "x86_64"}}
        cores = {"name": "linux", "fields": {"core_count": 8}}

        assert submit(machine=hardware).status_code == 201
        assert submit(machine=cores).status_code == 201
        assert submit(machine=hardware).status_code == 201

        assert api_client.get(f"{MACHINES}/linux").json()["fields"] == {
            "hardware": "x86_64",
            "core_count": 8,
        }

    def test_refuses_an_undeclared_field(self, submit: Callable[..., Any]) -> None:
        response = submit(machine={"name": "linux", "fields": {"kernel": "6.1"}})

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"


class TestOrdinal:
    """O6, inline: a submission may place a commit in the order but may never move it."""

    def test_sets_the_ordinal_of_a_commit_that_has_none(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123"})

        submitted(commit={"value": "abc123", "ordinal": 42})

        assert api_client.get(f"{COMMITS}/abc123").json()["ordinal"] == 42

    def test_accepts_the_ordinal_the_commit_already_has(self, submit: Callable[..., Any]) -> None:
        commit = {"value": "abc123", "ordinal": 42}
        assert submit(commit=commit).status_code == 201

        assert submit(commit=commit).status_code == 201

    def test_refuses_an_ordinal_that_contradicts_the_stored_one(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        submit(commit={"value": "abc123", "ordinal": 42})

        response = submit(commit={"value": "abc123", "ordinal": 43})

        assert response.status_code == 409
        assert code_of(response) == "conflict"
        assert api_client.get(f"{COMMITS}/abc123").json()["ordinal"] == 42

    def test_refuses_an_ordinal_another_commit_holds(self, submit: Callable[..., Any]) -> None:
        submit(commit={"value": "abc123", "ordinal": 42})

        response = submit(commit={"value": "def456", "ordinal": 42})

        assert response.status_code == 409
        assert code_of(response) == "conflict"
        # A submission that names no branch does not know the commit's, whether it creates the
        # commit or fills in its ordinal, so the message presupposes neither.
        assert response.json()["error"]["message"] == (
            "Another commit of the same branch in test suite 'nts/nts' already has ordinal 42"
        )

    def test_an_omitted_ordinal_never_contradicts(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "ordinal": 42})

        submitted(commit={"value": "abc123"})

        assert api_client.get(f"{COMMITS}/abc123").json()["ordinal"] == 42


class TestTag:
    """O2, inline: a submission may tag a commit that has no tag, but never re-tag one."""

    def test_tags_the_commit_it_creates(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "tag": "release-18.1"})

        assert api_client.get(f"{COMMITS}/abc123").json()["tag"] == "release-18.1"

    def test_tags_a_commit_that_has_none(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123"})

        submitted(commit={"value": "abc123", "tag": "release-18.1"})

        assert api_client.get(f"{COMMITS}/abc123").json()["tag"] == "release-18.1"

    def test_accepts_the_tag_the_commit_already_has(self, submit: Callable[..., Any]) -> None:
        commit = {"value": "abc123", "tag": "release-18.1"}
        assert submit(commit=commit).status_code == 201

        assert submit(commit=commit).status_code == 201

    def test_refuses_a_tag_that_contradicts_the_stored_one(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        # I4's generic `conflict`, as for a field: unlike an ordinal, a tag is not unique, so a
        # mismatch says nothing about the client's view of the commit order.
        submit(commit={"value": "abc123", "tag": "release-18.1-rc1"})

        response = submit(commit={"value": "abc123", "tag": "release-18.1"})

        assert response.status_code == 409
        assert code_of(response) == "conflict"
        assert api_client.get(f"{COMMITS}/abc123").json()["tag"] == "release-18.1-rc1"

    def test_an_omitted_tag_never_contradicts(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "tag": "release-18.1"})

        submitted(commit={"value": "abc123"})

        assert api_client.get(f"{COMMITS}/abc123").json()["tag"] == "release-18.1"


class TestBranch:
    """O2 and O6, inline: a submission may put a commit on a branch, but never move it."""

    def test_puts_the_commit_it_creates_on_the_branch(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "ordinal": 42, "branch": "main"})

        assert api_client.get(f"{COMMITS}/abc123").json()["branch"] == "main"

    def test_puts_a_commit_that_has_none_on_the_branch(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted(commit={"value": "abc123", "ordinal": 42})

        submitted(commit={"value": "abc123", "branch": "main"})

        assert api_client.get(f"{COMMITS}/abc123").json()["branch"] == "main"

    def test_accepts_the_branch_the_commit_already_has(self, submit: Callable[..., Any]) -> None:
        commit = {"value": "abc123", "branch": "main"}
        assert submit(commit=commit).status_code == 201

        assert submit(commit=commit).status_code == 201

    def test_refuses_a_branch_that_contradicts_the_stored_one(
        self, api_client: TestClient, submit: Callable[..., Any]
    ) -> None:
        submit(commit={"value": "abc123", "branch": "main"})

        response = submit(commit={"value": "abc123", "branch": "release"})

        assert response.status_code == 409
        assert code_of(response) == "conflict"
        assert api_client.get(f"{COMMITS}/abc123").json()["branch"] == "main"

    @pytest.mark.parametrize(("null", "omitted"), [({"branch": None}, {}), ({}, {"branch": None})])
    def test_an_omitted_or_null_branch_never_contradicts(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        null: dict[str, Any],
        omitted: dict[str, Any],
    ) -> None:
        submitted(commit={"value": "abc123", "branch": "main"})

        submitted(commit={"value": "abc123", **null, **omitted})

        assert api_client.get(f"{COMMITS}/abc123").json()["branch"] == "main"

    def test_accepts_an_ordinal_another_branch_holds(self, submit: Callable[..., Any]) -> None:
        submit(commit={"value": "abc123", "ordinal": 42, "branch": "main"})

        response = submit(commit={"value": "def456", "ordinal": 42, "branch": "release"})

        assert response.status_code == 201

    @pytest.mark.parametrize(
        ("existing", "commit", "message"),
        [
            # Created with an ordinal its branch has.
            (
                None,
                {"value": "def456", "ordinal": 42, "branch": "main"},
                "Another commit on branch 'main' in test suite 'nts/nts' already has ordinal 42",
            ),
            # Given an ordinal its stored branch has: the submission does not name the branch.
            (
                {"value": "def456", "branch": "main"},
                {"value": "def456", "ordinal": 42},
                "Another commit of the same branch in test suite 'nts/nts' already has ordinal 42",
            ),
            # Put on a branch where its stored ordinal is taken.
            (
                {"value": "def456", "ordinal": 42},
                {"value": "def456", "branch": "main"},
                "Another commit on branch 'main' in test suite 'nts/nts' already has the ordinal "
                "of commit 'def456'",
            ),
        ],
    )
    def test_refuses_to_give_two_commits_of_a_branch_one_ordinal(
        self,
        submit: Callable[..., Any],
        submitted: Callable[..., Any],
        existing: dict[str, Any] | None,
        commit: dict[str, Any],
        message: str,
    ) -> None:
        submitted(commit={"value": "abc123", "ordinal": 42, "branch": "main"})
        if existing is not None:
            submitted(commit=existing)

        response = submit(commit=commit)

        assert response.status_code == 409
        assert code_of(response) == "conflict"
        assert response.json()["error"]["message"] == message


class TestSamples:
    """O1: what a test entry's samples become, as the rows PostgreSQL ends up holding."""

    def test_stores_the_values_a_sample_carries(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        submitted(tests=[entry("suite/one", {"execution_time": 1.5, "compile_status": 0})])

        # The metric the sample did not mention is NULL, which is what "no value" means (O1).
        assert samples(db_engine, suite) == [
            {
                "test": "suite/one",
                "execution_time": 1.5,
                "compile_time": None,
                "compile_status": 0,
            }
        ]

    def test_each_sample_becomes_one_row(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        submitted(
            tests=[
                entry(
                    "suite/one",
                    {"execution_time": 1.0},
                    {"execution_time": 2.0},
                    {"execution_time": 3.0},
                )
            ]
        )

        assert [row["execution_time"] for row in samples(db_engine, suite)] == [1.0, 2.0, 3.0]

    def test_the_samples_of_a_test_keep_their_own_metrics(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # A repetition that recorded only its status, beside one that recorded everything.
        submitted(
            tests=[
                entry(
                    "suite/one",
                    {"execution_time": 1.0, "compile_time": 10.0, "compile_status": 1},
                    {"compile_status": 1},
                )
            ]
        )

        assert samples(db_engine, suite) == sorted(
            [
                {
                    "test": "suite/one",
                    "execution_time": 1.0,
                    "compile_time": 10.0,
                    "compile_status": 1,
                },
                {
                    "test": "suite/one",
                    "execution_time": None,
                    "compile_time": None,
                    "compile_status": 1,
                },
            ],
            key=repr,
        )

    def test_numbers_the_samples_of_each_test_in_the_order_they_were_submitted(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # D5: `repetition` is a sample's position in its test entry's `samples`, counted per test.
        # The values are out of order, so numbering by value would not pass.
        submitted(
            tests=[
                entry(
                    "suite/one",
                    {"execution_time": 3.0},
                    {"execution_time": 1.0},
                    {"execution_time": 2.0},
                ),
                entry("suite/two", {"execution_time": 4.0}),
            ]
        )

        with db_engine.connect() as connection:
            stored = connection.execute(
                select(suite.test.c.name, suite.sample.c.repetition, suite.sample.c.execution_time)
                .join_from(suite.sample, suite.test, suite.test.c.id == suite.sample.c.test_id)
                .order_by(suite.test.c.name, suite.sample.c.repetition)
            ).all()
        assert [tuple(row) for row in stored] == [
            ("suite/one", 0, 3.0),
            ("suite/one", 1, 1.0),
            ("suite/one", 2, 2.0),
            ("suite/two", 0, 4.0),
        ]

    def test_an_entry_with_no_metrics_still_records_that_the_test_ran(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # O1: an empty sample is a row of nothing but the run and test it belongs to.
        submitted(tests=[entry("suite/one")])

        assert samples(db_engine, suite) == [
            {
                "test": "suite/one",
                "execution_time": None,
                "compile_time": None,
                "compile_status": None,
            }
        ]

    def test_entries_carrying_different_metrics_each_land_in_their_own_columns(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        """Each value lands in its own metric's column, whichever metrics its entry mentions.

        Deliberately ordered so that the narrowest entry comes first: a write that took its columns
        from the first row, as SQLAlchemy's executemany does, would drop the others' values.
        """
        submitted(
            tests=[
                entry("suite/one", {"compile_time": 10.0}),
                entry("suite/two", {"execution_time": 2.0, "compile_status": 1}),
                entry("suite/three"),
            ]
        )

        assert samples(db_engine, suite) == sorted(
            [
                {
                    "test": "suite/one",
                    "execution_time": None,
                    "compile_time": 10.0,
                    "compile_status": None,
                },
                {
                    "test": "suite/two",
                    "execution_time": 2.0,
                    "compile_time": None,
                    "compile_status": 1,
                },
                {
                    "test": "suite/three",
                    "execution_time": None,
                    "compile_time": None,
                    "compile_status": None,
                },
            ],
            key=repr,
        )

    def test_attaches_every_sample_to_the_run_that_carried_it(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        first = submitted(tests=[entry("suite/one", {"execution_time": 1.0})])
        submitted(tests=[entry("suite/one", {"execution_time": 2.0})])

        with db_engine.connect() as connection:
            attached = connection.execute(
                select(suite.sample.c.execution_time)
                .join_from(suite.run, suite.sample, suite.sample.c.run_id == suite.run.c.id)
                .where(suite.run.c.uuid == first["uuid"])
            ).scalars()
        assert list(attached) == [1.0]

    def test_a_submission_of_many_samples_is_stored_whole(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # One statement rather than one per row is what makes this affordable; what matters to a
        # caller is that every row arrives.
        submitted(
            tests=[
                entry(
                    f"suite/test-{index:04d}",
                    {"execution_time": float(index)},
                    {"execution_time": 0.5},
                )
                for index in range(500)
            ]
        )

        assert counted(db_engine, suite, "sample") == 1000
        assert counted(db_engine, suite, "test") == 500

    def test_costs_one_insert_however_many_samples_there_are(
        self, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        """The sample set's counterpart to O8's fixed round trips, which the rows alone cannot show.

        A statement per row stores exactly the same 1 000 samples as one statement does, and passes
        every other test here while making a submission's cost linear in its samples. So this
        counts the statements: a submission two orders of magnitude larger must still be one
        insert.
        """
        sample = f"INSERT INTO {suite.namespace}.sample"
        with counting_statements(sample) as one_row:
            submitted(tests=[entry("suite/one", {"execution_time": 1.0})])
        with counting_statements(sample) as many_rows:
            submitted(
                tests=[
                    entry(f"suite/test-{index:04d}", *[{"execution_time": float(index)}] * 10)
                    for index in range(100)
                ]
            )

        assert len(many_rows) == len(one_row) == 1

    @pytest.mark.parametrize(
        "tests",
        [
            [entry("suite/one", {"execution_tmie": 1.5})],
            [{"name": "suite/one", "samples": []}],
            [{"name": "suite/one", "samples": [{}], "execution_time": 1.5}],
        ],
    )
    def test_refuses_a_test_entry_that_does_not_validate(
        self, submit: Callable[..., Any], tests: list[Any]
    ) -> None:
        # An undeclared metric in a sample (O1, E4), and a malformed entry.
        response = submit(tests=tests)

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"


class TestSampleValues:
    """Samples of every D3 type, read back exactly as submitted, nulls included.

    A metric's values reach PostgreSQL as one array, cast to the metric's column type, so this
    covers what that could get wrong: values an array literal has to quote or escape, a column with
    no value in any row (an array of nulls, whose type only the cast gives), and a suite with no
    metrics at all. One metric is named after a reserved word, and the others after their types.
    """

    METRICS = ("real", "integer", "text", "datetime", "order")

    @pytest.fixture
    def suite(self, make_api_suite: Callable[[dict[str, Any]], SuiteTables]) -> SuiteTables:
        metrics = [
            {"name": name, "type": "real" if name == "order" else name} for name in self.METRICS
        ]
        return make_api_suite({"name": "types", "metrics": metrics})

    @pytest.fixture
    def submitted(
        self, api_client: TestClient, submitter: dict[str, str], suite: SuiteTables
    ) -> Callable[..., None]:
        def post(*tests: dict[str, Any]) -> None:
            response = api_client.post(
                RUNS_PATH.format(project="types", suite="types"),
                json=run_payload(tests=list(tests)),
                headers=submitter,
            )
            assert response.status_code == 201, response.text

        return post

    def row(self, test: str, **values: Any) -> dict[str, Any]:
        return {"test": test, **dict.fromkeys(self.METRICS), **values}

    def test_every_type_reads_back_as_submitted(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., None]
    ) -> None:
        # Every column has a value in some rows and none in others.
        awkward = 'a "quoted", {braced} \\ back\\slashed, \u00e9'
        submitted(
            entry(
                "a",
                {
                    "real": 0.1,
                    "integer": INTEGER_MAX,
                    "text": "NULL",
                    "datetime": "2026-01-02T03:04:05.123456Z",
                    "order": 5e-324,
                },
                {"real": -1.7976931348623157e308, "integer": INTEGER_MIN, "text": ""},
                {"text": awkward, "datetime": "2026-01-02T03:04:05+02:00"},
            ),
            entry("b", {"integer": 0}, {}),
        )

        assert samples(db_engine, suite, self.METRICS) == sorted(
            [
                self.row(
                    "a",
                    real=0.1,
                    integer=INTEGER_MAX,
                    text="NULL",
                    datetime=datetime(2026, 1, 2, 3, 4, 5, 123456, tzinfo=UTC),
                    order=5e-324,
                ),
                self.row("a", real=-1.7976931348623157e308, integer=INTEGER_MIN, text=""),
                self.row("a", text=awkward, datetime=datetime(2026, 1, 2, 1, 4, 5, tzinfo=UTC)),
                self.row("b", integer=0),
                self.row("b"),
            ],
            key=repr,
        )

    def test_a_metric_no_sample_has_is_stored_as_nulls(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., None]
    ) -> None:
        # Every column's array holds nothing but nulls, which psycopg sends with no type at all.
        submitted(entry("a", {}, {}), entry("b", {}))

        assert samples(db_engine, suite, self.METRICS) == [
            self.row("a"),
            self.row("a"),
            self.row("b"),
        ]

    def test_a_suite_with_no_metrics_stores_a_row_per_sample(
        self,
        api_client: TestClient,
        submitter: dict[str, str],
        db_engine: Engine,
        make_api_suite: Callable[[dict[str, Any]], SuiteTables],
    ) -> None:
        # A sample row then holds nothing but its run and its test.
        bare = make_api_suite({"name": "bare", "metrics": []})
        response = api_client.post(
            RUNS_PATH.format(project="bare", suite="bare"),
            json=run_payload(tests=[entry("a", {}, {}), entry("b", {})]),
            headers=submitter,
        )
        assert response.status_code == 201, response.text

        assert samples(db_engine, bare, []) == [{"test": "a"}, {"test": "a"}, {"test": "b"}]


class TestMetricsNamedLikeTheKeysOfATestEntry:
    """A metric may be named `name` or `profile`, since a test entry's metrics are in its samples.

    Read back through every endpoint that serves a metric by name, since `name` is also a column of
    the test table that a sample is joined to.
    """

    def test_reads_back_as_submitted(
        self,
        api_client: TestClient,
        submitter: dict[str, str],
        make_api_suite: Callable[[dict[str, Any]], SuiteTables],
    ) -> None:
        make_api_suite(
            {
                "name": "keys",
                "metrics": [{"name": "name", "type": "real"}, {"name": "profile", "type": "real"}],
            }
        )
        base = f"{suite_path('keys')}"
        body = run_payload(
            commit={"value": "abc123", "ordinal": 1},
            tests=[
                entry(
                    "bench", {"name": 1.5, "profile": 2.5}, {"name": 3.5}, profile=encoded_profile()
                )
            ],
        )
        response = api_client.post(f"{base}/runs", json=body, headers=submitter)
        assert response.status_code == 201, response.text
        run = response.json()["uuid"]

        listed = api_client.get(f"{base}/runs/{run}/samples").json()["items"]
        assert sorted(listed, key=repr) == sorted(
            [
                {"test": "bench", "metrics": {"name": 1.5, "profile": 2.5}},
                {"test": "bench", "metrics": {"name": 3.5}},
            ],
            key=repr,
        )
        for metric, values in (("name", [1.5, 3.5]), ("profile", [2.5])):
            series = api_client.get(f"{base}/series", params={"machine": "linux", "metric": metric})
            points = ndjson_lines(series)
            assert sorted((point["test"], point["metrics"][metric]) for point in points) == [
                ("bench", value) for value in values
            ]
        for metric in ("name", "profile"):
            query = urlencode({"machine": "linux", "metric": metric})
            tests = api_client.get(f"{base}/tests?{query}").json()["items"]
            assert tests == [{"name": "bench"}]
        profiles = api_client.get(f"{base}/runs/{run}/profiles").json()["items"]
        assert [profile["test"] for profile in profiles] == ["bench"]


class TestProfiles:
    """O7: one profile row per run+test, holding the document the submission carried."""

    def test_stores_the_submitted_document(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # A function's instructions are stored in an encoding of the server's own (D5), so they are
        # checked by reading them back; `test_profile_document.py` covers the document in detail.
        submitted(tests=[entry("suite/one", profile=encoded_profile())])

        stored = profiles(db_engine, suite)
        assert [row["test"] for row in stored] == ["suite/one"]
        assert stored[0]["disassembly_format"] == PROFILE_DOCUMENT["disassembly_format"]
        assert stored[0]["counters"] == PROFILE_DOCUMENT["counters"]
        with db_engine.connect() as connection:
            function = connection.execute(
                select(
                    suite.profile_function.c.name,
                    suite.profile_function.c.counters,
                    suite.profile_function.c.length,
                    suite.profile_function.c.instructions,
                )
            ).one()
        assert function[:3] == ("main", {"cycles": 100.0}, 1)
        assert list(instructions(function.instructions)) == [(0, {"cycles": 100.0}, "ret")]

    def test_gives_each_profile_a_server_generated_uuid(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # I1: a run's UUID may be the client's, and every other UUID in the API is the server's --
        # the submission format has nowhere to put one for a profile.
        submitted(
            tests=[
                entry("suite/one", profile=encoded_profile()),
                entry("suite/two", profile=encoded_profile()),
            ]
        )

        minted = {row["uuid"] for row in profiles(db_engine, suite)}
        assert len(minted) == 2
        assert all(UUID(value).version == 4 for value in minted)

    def test_records_when_each_was_created(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # D5 gives the column a default, so the value comes from the database's clock.
        submitted(tests=[entry("suite/one", profile=encoded_profile())])

        assert recent(profiles(db_engine, suite)[0]["created_at"])

    def test_writes_one_row_per_run_and_test(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # D5's unique constraint is on (run_id, test_id), so the same test profiled in two runs is
        # two rows rather than a duplicate.
        tests = [entry("suite/one", profile=encoded_profile())]
        submitted(tests=tests)
        submitted(tests=tests)

        assert counted(db_engine, suite, "profile") == 2

    def test_an_entry_with_no_profile_creates_no_row(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        submitted(
            tests=[
                entry("suite/one", profile=encoded_profile()),
                entry("suite/two"),
                entry("suite/three", profile=None),
            ]
        )

        assert [row["test"] for row in profiles(db_engine, suite)] == ["suite/one"]

    def test_stores_each_entrys_own_profile(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # Profiles are encoded in a pass of their own after the samples (`validate_submission`), so
        # each has to find its way back to its own entry -- past one that carries none.
        def profile(cycles: int) -> str:
            return encoded_profile(
                {"disassembly_format": "raw", "counters": {"cycles": cycles}, "functions": []}
            )

        submitted(
            tests=[
                entry("suite/one", profile=profile(1)),
                entry("suite/two"),
                entry("suite/three", profile=profile(3)),
            ]
        )

        stored = {row["test"]: row["counters"] for row in profiles(db_engine, suite)}
        assert stored == {"suite/one": {"cycles": 1}, "suite/three": {"cycles": 3}}

    def test_stores_every_function_of_every_profile_with_its_own(
        self, db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        # Instructions are stored as compressed bytes, which hold NUL and high bytes, and reach
        # PostgreSQL as one binary array for the whole run.
        encoded = {f"suite/{test}": encoded_profile(several_functions(test)) for test in range(3)}
        submitted(tests=[entry(test, profile=profile) for test, profile in encoded.items()])

        expected = {
            (test, function.name): (function.counters, function.length, function.instructions)
            for test, profile in encoded.items()
            for function in stored_profile(profile).functions
        }
        written = b"".join(instructions for _, _, instructions in expected.values())
        assert b"\x00" in written
        assert max(written) >= 0x80
        function = suite.profile_function
        with db_engine.connect() as connection:
            rows = connection.execute(
                select(
                    suite.test.c.name,
                    function.c.name,
                    function.c.counters,
                    function.c.length,
                    function.c.instructions,
                )
                .join_from(function, suite.profile, suite.profile.c.id == function.c.profile_id)
                .join(suite.test, suite.test.c.id == suite.profile.c.test_id)
            ).all()
        assert {(test, name): tuple(values) for test, name, *values in rows} == expected

    def test_costs_one_insert_each_however_many_profiles_and_functions_there_are(
        self, suite: SuiteTables, submitted: Callable[..., Any]
    ) -> None:
        profile = f"INSERT INTO {suite.namespace}.profile"
        with counting_statements(profile) as one:
            submitted(tests=[entry("suite/one", profile=encoded_profile())])
        with counting_statements(profile) as many:
            submitted(
                tests=[
                    entry(f"suite/{test}", profile=encoded_profile(several_functions(test)))
                    for test in range(20)
                ]
            )

        # One for the profiles and one for their functions, whose table name starts the same way.
        assert len(many) == len(one) == 2

    def test_refuses_a_profile_it_cannot_decode(self, submit: Callable[..., Any]) -> None:
        # One case rather than the matrix: what the endpoint owes is that a profile O7 refuses
        # comes back as I4's 400 in the error envelope. Which profiles are refused is
        # `test_profile_document.py`'s, which settles it without a CREATE SCHEMA per case.
        response = submit(tests=[entry("suite/one", profile="not base64!")])

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_nothing_is_written_when_a_profile_is_refused(
        self, db_engine: Engine, suite: SuiteTables, submit: Callable[..., Any]
    ) -> None:
        # Validation is pure and runs in front of the write (O8), so a bad profile on the second
        # entry costs the first one nothing.
        submit(
            tests=[
                entry("suite/one", {"execution_time": 1.0}),
                entry("suite/two", profile="not base64!"),
            ]
        )

        assert counted(db_engine, suite, "run") == 0
        assert counted(db_engine, suite, "machine") == 0
        assert counted(db_engine, suite, "test") == 0


class TestOversizedBody:
    def test_a_body_larger_than_the_deployment_accepts_is_413(
        self, api_settings: Settings, submitter: dict[str, str], suite: SuiteTables
    ) -> None:
        # I4 puts this at the transport layer, outside the REST API surface and outside the error
        # envelope -- and distinct from the 400 an oversized *profile* gets, which is a limit on one
        # profile rather than on the request carrying it (O7).
        client = TestClient(create_app(api_settings.model_copy(update={"body_limit": 64})))

        with client:
            response = client.post(
                RUNS, json=payload(run_parameters={"padding": "x" * 1000}), headers=submitter
            )

        assert response.status_code == 413
        assert response.headers["content-type"].startswith("text/plain")


def test_a_gzip_compressed_submission_is_stored_as_sent_uncompressed(
    api_client: TestClient, submitter: dict[str, str], suite: SuiteTables
) -> None:
    # O1 encourages compressing a submission whole (I4), profiles included.
    body = payload(tests=[entry("suite/one", {"execution_time": 1.5}, profile=encoded_profile())])
    response = api_client.post(
        RUNS,
        content=gzip.compress(json.dumps(body).encode()),
        headers={**submitter, "Content-Type": "application/json", "Content-Encoding": "gzip"},
    )

    assert response.status_code == 201, response.text
    uuid = response.json()["uuid"]
    samples = api_client.get(f"{RUNS}/{uuid}/samples").json()["items"]
    assert [sample["metrics"] for sample in samples] == [{"execution_time": 1.5}]
    assert len(api_client.get(f"{RUNS}/{uuid}/profiles").json()["items"]) == 1


class TestAtomicity:
    """O8: a submission either fully succeeds or leaves nothing at all behind."""

    @pytest.fixture
    def failed_halfway(
        self, api_client: TestClient, manage: dict[str, str], submit: Callable[..., Any]
    ) -> Any:
        """A submission that gets as far as creating its machine and is then refused.

        The ordinal is the lever: the machine is resolved before the commit, so a commit that
        already holds a different ordinal rejects the submission only after a machine that did not
        exist has been inserted. Everything written up to that point has to disappear with it.
        """
        created = api_client.post(COMMITS, json={"value": "abc123", "ordinal": 1}, headers=manage)
        assert created.status_code == 201, created.text

        return submit(
            machine={"name": "brand-new", "fields": {"hardware": "x86_64"}},
            commit={"value": "abc123", "ordinal": 2},
            tests=[entry("suite/one", {"execution_time": 1.0}, profile=encoded_profile())],
        )

    def test_the_submission_is_refused(self, failed_halfway: Any) -> None:
        assert failed_halfway.status_code == 409
        assert code_of(failed_halfway) == "conflict"

    @pytest.mark.usefixtures("failed_halfway")
    @pytest.mark.parametrize("table", ["machine", "run", "test", "sample", "profile"])
    def test_nothing_it_created_survives(
        self, db_engine: Engine, suite: SuiteTables, table: str
    ) -> None:
        assert counted(db_engine, suite, table) == 0

    @pytest.mark.usefixtures("failed_halfway")
    def test_what_was_there_before_is_untouched(
        self, api_client: TestClient, db_engine: Engine, suite: SuiteTables
    ) -> None:
        # The commit predates the submission, so the rollback must not take it -- and its ordinal
        # is the one it had.
        assert counted(db_engine, suite, "commit") == 1
        assert api_client.get(f"{COMMITS}/abc123").json()["ordinal"] == 1


class TestConcurrentSubmission:
    """O8, over the endpoint: concurrent submissions naming the same new entities all succeed.

    `test_concurrency.py` covers the get-or-create underneath this, deterministically. What this
    adds is that the endpoint composes those calls into one transaction that neither deadlocks nor
    duplicates anything -- the machine, the commit and the test set are all created by whichever
    request gets there first, and the rest find them.
    """

    @pytest.fixture
    def submitted_at_once(
        self, api_client: TestClient, submitter: dict[str, str], suite: SuiteTables
    ) -> Iterator[list[Any]]:
        tests = [entry(f"suite/test-{index}") for index in range(8)]

        def send(index: int) -> Any:
            return api_client.post(
                RUNS,
                json=payload(machine={"name": "shared"}, commit={"value": "shared"}, tests=tests),
                headers=submitter,
            )

        with ThreadPoolExecutor(max_workers=4) as pool:
            yield [future.result(timeout=60) for future in [pool.submit(send, i) for i in range(4)]]

    def test_every_submission_succeeds(self, submitted_at_once: list[Any]) -> None:
        assert [response.status_code for response in submitted_at_once] == [201] * 4

    def test_each_run_gets_a_uuid_of_its_own(self, submitted_at_once: list[Any]) -> None:
        assert len({response.json()["uuid"] for response in submitted_at_once}) == 4

    @pytest.mark.usefixtures("submitted_at_once")
    @pytest.mark.parametrize(("table", "expected"), [("machine", 1), ("commit", 1), ("test", 8)])
    def test_the_shared_entities_are_created_exactly_once(
        self, db_engine: Engine, suite: SuiteTables, table: str, expected: int
    ) -> None:
        assert counted(db_engine, suite, table) == expected

    @pytest.mark.usefixtures("submitted_at_once")
    def test_every_run_kept_its_samples(self, db_engine: Engine, suite: SuiteTables) -> None:
        assert counted(db_engine, suite, "run") == 4
        assert counted(db_engine, suite, "sample") == 32


@pytest.fixture
def run_at(
    db_engine: Engine, suite: SuiteTables, submitted: Callable[..., Any]
) -> Callable[..., str]:
    """Submit a run and move its `submitted_at` where the test needs it.

    Submitted through the API rather than inserted, so the machine and the commit are created the
    way O2 creates them; only the clock is forced, because a submission cannot supply it (O1) and
    the `submitted_*` filters have nothing to bite on otherwise. A `measured_at` is part of the
    submission, so it is passed like any other key.
    """

    def make(
        moment: datetime | None = None,
        machine: str = "linux",
        commit: str = "abc123",
        **overrides: Any,
    ) -> str:
        body = submitted(machine={"name": machine}, commit={"value": commit}, **overrides)
        if moment is not None:
            with db_engine.begin() as connection:
                connection.execute(
                    update(suite.run)
                    .where(suite.run.c.uuid == body["uuid"])
                    .values(submitted_at=moment)
                )
        return str(body["uuid"])

    return make


# Which of a run's two timestamps a test exercises, and how to make a run at a given value of it.
Timed = tuple[str, Callable[..., str]]


@pytest.fixture(params=["submitted", "measured"])
def timed(request: pytest.FixtureRequest, run_at: Callable[..., str]) -> Timed:
    """Runs placed in time by `submitted_at` or by `measured_at`, for a test that holds of both."""
    if request.param == "submitted":
        return "submitted", run_at

    def measured(moment: datetime, **overrides: Any) -> str:
        return run_at(measured_at=moment.isoformat(), **overrides)

    return "measured", measured


def listed(api_client: TestClient, query: str = "") -> Any:
    return api_client.get(f"{RUNS}?{query}")


def walk(api_client: TestClient, query: str = "") -> list[str]:
    """Every run the list serves, following cursors to the end."""
    return [item["uuid"] for item in walk_pages(api_client, RUNS, query)]


class TestList:
    def test_is_a_cursor_envelope_even_when_nothing_matches(
        self, api_client: TestClient, suite: SuiteTables
    ) -> None:
        response = listed(api_client)

        assert response.status_code == 200
        assert response.json() == {"items": [], "cursor": {"next": None, "previous": None}}

    def test_carries_the_run_object_without_the_unbounded_blob(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # endpoints.md: `run_parameters` is detail-only, because no list view renders it.
        body = submitted(run_parameters={"build_config": "Release"})

        item = listed(api_client).json()["items"][0]

        assert item == {
            key: body[key]
            for key in (
                "uuid",
                "machine",
                "commit",
                "submitted_at",
                "measured_at",
                "independent_samples",
            )
        }

    def test_is_ordered_deterministically_by_default(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        # E4: no `sort` is an arbitrary order (O5), so only its determinism is promised -- two
        # walks, paging at different boundaries, see the same runs in the same order.
        created = {run_at(datetime(year, 1, 1, tzinfo=UTC)) for year in (2020, 2026, 2023)}

        first = walk(api_client, "limit=1")

        assert set(first) == created
        assert walk(api_client, "limit=2") == first

    def test_sorts_in_both_directions(self, api_client: TestClient, timed: Timed) -> None:
        kind, at = timed
        old = at(datetime(2020, 1, 1, tzinfo=UTC))
        new = at(datetime(2026, 1, 1, tzinfo=UTC))

        assert uuids_in(listed(api_client, f"sort={kind}_at")) == [old, new]
        assert uuids_in(listed(api_client, f"sort=-{kind}_at")) == [new, old]

    def test_sorts_by_the_timestamp_it_names(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        # Measured in the opposite order to the one they were submitted in, as an import can be.
        late = run_at(datetime(2026, 1, 1, tzinfo=UTC), measured_at="2020-01-01T00:00:00Z")
        early = run_at(datetime(2020, 1, 1, tzinfo=UTC), measured_at="2026-01-01T00:00:00Z")

        assert uuids_in(listed(api_client, "sort=submitted_at")) == [early, late]
        assert uuids_in(listed(api_client, "sort=measured_at")) == [late, early]

    # With and without a machine, which D5 indexes differently.
    @pytest.mark.parametrize("narrowed", ["", "machine=linux&"])
    def test_serves_runs_sharing_an_instant_exactly_once(
        self, api_client: TestClient, timed: Timed, narrowed: str
    ) -> None:
        # O5: neither timestamp is unique, so the keyset needs its internal tiebreaker. Without
        # one, a page boundary falling between two runs of the same instant drops one and repeats
        # the other.
        kind, at = timed
        moment = datetime(2026, 3, 4, 5, 6, tzinfo=UTC)
        created = {at(moment) for _ in range(5)}

        assert set(walk(api_client, f"{narrowed}sort=-{kind}_at&limit=2")) == created

    def test_refuses_a_sort_field_it_does_not_offer(
        self, api_client: TestClient, suite: SuiteTables
    ) -> None:
        response = listed(api_client, "sort=uuid")

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_needs_no_credential(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        submitted()

        assert listed(api_client).status_code == 200

    def test_is_404_for_a_suite_that_is_not_there(self, api_client: TestClient) -> None:
        assert api_client.get(f"{suite_path('nope')}/runs").status_code == 404


class TestListFilters:
    def test_keeps_only_runs_on_the_machine(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        wanted = run_at(machine="linux")
        run_at(machine="darwin")

        assert uuids_in(listed(api_client, "machine=linux")) == [wanted]

    def test_is_404_for_a_machine_that_is_not_there(
        self, api_client: TestClient, suite: SuiteTables
    ) -> None:
        # I3: an unknown `machine=` is an error, unlike an unknown `commit=`.
        response = listed(api_client, "machine=nope")

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_keeps_only_runs_at_the_commit(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        wanted = run_at(commit="abc123")
        run_at(commit="def456")

        assert uuids_in(listed(api_client, "commit=abc123")) == [wanted]

    def test_an_unknown_commit_is_an_empty_page_rather_than_an_error(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        # I3 draws this asymmetry with `machine=` deliberately.
        run_at()

        response = listed(api_client, "commit=never-seen")

        assert response.status_code == 200
        assert response.json()["items"] == []

    def test_after_and_before_are_exclusive(self, api_client: TestClient, timed: Timed) -> None:
        kind, at = timed
        at(datetime(2026, 5, 1, tzinfo=UTC))

        assert uuids_in(listed(api_client, f"{kind}_after=2026-05-01T00:00:00Z")) == []
        assert uuids_in(listed(api_client, f"{kind}_before=2026-05-01T00:00:00Z")) == []

    def test_after_and_before_bound_a_range(self, api_client: TestClient, timed: Timed) -> None:
        kind, at = timed
        at(datetime(2026, 1, 1, tzinfo=UTC))
        wanted = at(datetime(2026, 6, 1, tzinfo=UTC))
        at(datetime(2026, 12, 1, tzinfo=UTC))

        query = f"{kind}_after=2026-03-01T00:00:00Z&{kind}_before=2026-09-01T00:00:00Z"
        assert uuids_in(listed(api_client, query)) == [wanted]

    def test_each_pair_bounds_its_own_timestamp(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        imported = run_at(datetime(2026, 6, 1, tzinfo=UTC), measured_at="2020-06-01T00:00:00Z")

        assert uuids_in(listed(api_client, "measured_before=2021-01-01T00:00:00Z")) == [imported]
        assert uuids_in(listed(api_client, "submitted_before=2021-01-01T00:00:00Z")) == []
        assert uuids_in(listed(api_client, "submitted_after=2021-01-01T00:00:00Z")) == [imported]
        assert uuids_in(listed(api_client, "measured_after=2021-01-01T00:00:00Z")) == []

    def test_a_timestamp_with_no_offset_is_read_as_utc(
        self, api_client: TestClient, timed: Timed
    ) -> None:
        # D5 stores UTC; a bound sent without one must not be read in whatever zone the database
        # session happens to carry.
        kind, at = timed
        wanted = at(datetime(2026, 6, 1, 12, 0, tzinfo=UTC))

        assert uuids_in(listed(api_client, f"{kind}_after=2026-06-01T11:59:59")) == [wanted]
        assert uuids_in(listed(api_client, f"{kind}_after=2026-06-01T12:00:01")) == []

    def test_reads_an_offset_sent_percent_encoded(
        self, api_client: TestClient, timed: Timed
    ) -> None:
        # 12:00 UTC is 14:00 at +02:00. A bare `+` in a query string decodes to a space, so a
        # client writes it as %2B -- which is what the parameter's description tells it to do.
        kind, at = timed
        wanted = at(datetime(2026, 6, 1, 12, 0, tzinfo=UTC))

        assert uuids_in(listed(api_client, f"{kind}_after=2026-06-01T13:59:59%2B02:00")) == [wanted]
        assert uuids_in(listed(api_client, f"{kind}_after=2026-06-01T14:00:01%2B02:00")) == []

    @pytest.mark.parametrize("bound", ["yesterday", "1700000000", "0"])
    def test_refuses_a_bound_that_is_not_an_iso_8601_timestamp(
        self, api_client: TestClient, suite: SuiteTables, bound: str
    ) -> None:
        # D3 gives a timestamp one wire form and is explicit that a string holding a number is not
        # it: read as a Unix epoch, `submitted_after=0` would silently mean 1970 rather than being
        # refused.
        response = listed(api_client, f"submitted_after={bound}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    @pytest.mark.parametrize("bound", ["0001-01-01T00:00:00%2B01:00", "9999-12-31T23:59:59-01:00"])
    def test_refuses_a_bound_out_of_range_in_utc(
        self, api_client: TestClient, suite: SuiteTables, bound: str
    ) -> None:
        # Valid ISO 8601, but outside the representable range once converted to UTC, which once
        # escaped validation as a 500.
        response = listed(api_client, f"submitted_after={bound}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_request"

    def test_keeps_only_runs_carrying_profiles(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        profiled = run_at(tests=[entry("suite/one", profile=encoded_profile())])
        bare = run_at()

        assert uuids_in(listed(api_client, "has_profiles=true")) == [profiled]
        assert uuids_in(listed(api_client, "has_profiles=false")) == [bare]

    def test_omitting_has_profiles_returns_both(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        profiled = run_at(tests=[entry("suite/one", profile=encoded_profile())])
        bare = run_at()

        assert set(uuids_in(listed(api_client))) == {profiled, bare}

    def test_filters_combine(self, api_client: TestClient, run_at: Callable[..., str]) -> None:
        wanted = run_at(datetime(2026, 6, 1, tzinfo=UTC), machine="linux", commit="abc123")
        run_at(datetime(2026, 6, 1, tzinfo=UTC), machine="darwin", commit="abc123")
        run_at(datetime(2020, 6, 1, tzinfo=UTC), machine="linux", commit="abc123")
        run_at(datetime(2026, 6, 1, tzinfo=UTC), machine="linux", commit="def456")

        query = "machine=linux&commit=abc123&submitted_after=2026-01-01T00:00:00Z"
        assert uuids_in(listed(api_client, query)) == [wanted]


class TestListSearch:
    """O4: a run matches through its machine, through its commit, or by a prefix of its UUID.

    The UUIDs are chosen rather than random, and the machines and commits avoid them, so that each
    test knows which of the three a run matches through.
    """

    LINUX = "0aaa0000-0000-4000-8000-000000000000"
    DARWIN = "86bbbbbb-0000-4000-8000-000000000000"
    DARWIN_AT_RELEASE = "0ccc0000-0000-4000-8000-000000000000"

    # The two runs at r555703, one per page.
    AT_RELEASE = "search=r5557&sort=-submitted_at&limit=1"

    @pytest.fixture(autouse=True)
    def runs(self, submitted: Callable[..., Any]) -> None:
        release = {"value": "r555703", "tag": "llvmorg-22.1.0", "fields": {"author": "Jane"}}
        linux = {"name": "linux-x86_64", "fields": {"hardware": "Skylake"}}
        darwin = {
            "name": "darwin-arm64",
            "display_name": "Mac / Studio",
            "fields": {"hardware": "M2 Max"},
        }
        submitted(uuid=self.LINUX, machine=linux, commit=release)
        submitted(
            uuid=self.DARWIN,
            machine=darwin,
            commit={
                "value": "r555800",
                "branch": "release/19.x",
                "fields": {"git_sha": "sha-of-r555800"},
            },
        )
        submitted(uuid=self.DARWIN_AT_RELEASE, machine=darwin, commit={"value": "r555703"})

    def found(self, api_client: TestClient, term: str, query: str = "") -> set[str]:
        params = urlencode({"search": term}) + (f"&{query}" if query else "")
        return set(uuids_in(listed(api_client, params)))

    def test_matches_the_machine_name(self, api_client: TestClient) -> None:
        assert self.found(api_client, "X86") == {self.LINUX}

    def test_matches_the_machine_display_name(self, api_client: TestClient) -> None:
        assert self.found(api_client, "c / s") == {self.DARWIN, self.DARWIN_AT_RELEASE}

    def test_matches_a_searchable_machine_field(self, api_client: TestClient) -> None:
        assert self.found(api_client, "skylake") == {self.LINUX}

    def test_matches_the_commit(self, api_client: TestClient) -> None:
        assert self.found(api_client, "R5558") == {self.DARWIN}

    def test_matches_the_tag(self, api_client: TestClient) -> None:
        assert self.found(api_client, "llvmorg-22") == {self.LINUX, self.DARWIN_AT_RELEASE}

    def test_matches_the_branch(self, api_client: TestClient) -> None:
        assert self.found(api_client, "ELEASE/19") == {self.DARWIN}

    def test_matches_a_searchable_commit_field(self, api_client: TestClient) -> None:
        assert self.found(api_client, "jane") == {self.LINUX, self.DARWIN_AT_RELEASE}

    def test_ignores_a_commit_field_that_is_not_searchable(self, api_client: TestClient) -> None:
        assert self.found(api_client, "sha-of") == set()

    def test_matches_a_prefix_of_the_uuid_whatever_its_case(self, api_client: TestClient) -> None:
        assert self.found(api_client, "0AAA") == {self.LINUX}

    def test_matches_a_whole_uuid(self, api_client: TestClient) -> None:
        assert self.found(api_client, self.DARWIN.upper()) == {self.DARWIN}

    def test_does_not_match_the_middle_of_a_uuid(self, api_client: TestClient) -> None:
        assert self.found(api_client, "bbbb") == set()

    def test_matches_any_of_the_three(self, api_client: TestClient) -> None:
        # `86` is in one run's machine name (`x86`) and at the start of another's UUID.
        assert self.found(api_client, "86") == {self.LINUX, self.DARWIN}

    @pytest.mark.parametrize(
        "term", ["", "x86", "arm", "555", "llvmorg", "release", "jane", "0", "86b"]
    )
    def test_is_the_union_of_the_machine_commit_and_uuid_matches(
        self, api_client: TestClient, term: str
    ) -> None:
        # O4 applies the machine and commit lists' own predicates through the run.
        machines = {
            machine["name"]
            for machine in api_client.get(MACHINES, params={"search": term}).json()["items"]
        }
        commits = {
            commit["value"]
            for commit in api_client.get(COMMITS, params={"search": term}).json()["items"]
        }
        runs = listed(api_client).json()["items"]
        expected = {
            run["uuid"]
            for run in runs
            if run["machine"] in machines
            or run["commit"] in commits
            or run["uuid"].startswith(term.lower())
        }

        assert self.found(api_client, term) == expected

    @pytest.mark.parametrize("term", ["r555", "a", "-"])
    def test_matches_the_same_when_too_many_commits_or_machines_match_to_look_up(
        self, api_client: TestClient, monkeypatch: pytest.MonkeyPatch, term: str
    ) -> None:
        expected = self.found(api_client, term)
        monkeypatch.setattr("lnt_v5.routes.runs._MAX_RESOLVED", 1)

        assert self.found(api_client, term) == expected

    def test_keeps_its_cursor_whichever_way_the_search_is_executed(
        self, api_client: TestClient, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        first = listed(api_client, self.AT_RELEASE).json()
        monkeypatch.setattr("lnt_v5.routes.runs._MAX_RESOLVED", 0)

        response = listed(api_client, f"{self.AT_RELEASE}&cursor={first['cursor']['next']}")

        assert response.status_code == 200, response.text
        assert uuids_in(response) == [self.LINUX]

    def test_combines_with_the_other_filters(self, api_client: TestClient) -> None:
        assert self.found(api_client, "r555703", "machine=darwin-arm64") == {self.DARWIN_AT_RELEASE}

    def test_treats_a_wildcard_in_the_term_literally(self, api_client: TestClient) -> None:
        assert self.found(api_client, "%") == set()
        assert self.found(api_client, "x86_64") == {self.LINUX}
        assert self.found(api_client, "x86-64") == set()
        assert self.found(api_client, "0aa_") == set()

    def test_pages_through_every_match_once(self, api_client: TestClient) -> None:
        assert sorted(walk(api_client, self.AT_RELEASE)) == [self.LINUX, self.DARWIN_AT_RELEASE]

    def test_keeps_its_cursor_when_a_matching_commit_arrives(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # The commits a term matches are not named by any filter, so a new one is no reason to
        # reject a cursor (I2).
        first = listed(api_client, self.AT_RELEASE).json()
        submitted(commit={"value": "r555799"})

        response = listed(api_client, f"{self.AT_RELEASE}&cursor={first['cursor']['next']}")

        assert response.status_code == 200, response.text
        assert uuids_in(response) == [self.LINUX]

    @pytest.mark.parametrize("other", ["search=darwin&", ""])
    def test_refuses_a_cursor_issued_under_another_search(
        self, api_client: TestClient, other: str
    ) -> None:
        cursor = listed(api_client, self.AT_RELEASE).json()["cursor"]["next"]

        response = listed(api_client, f"{other}sort=-submitted_at&limit=1&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"

    def test_refuses_a_cursor_issued_without_a_search(self, api_client: TestClient) -> None:
        cursor = listed(api_client, "sort=-submitted_at&limit=1").json()["cursor"]["next"]

        response = listed(api_client, f"{self.AT_RELEASE}&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"


class TestListPagination:
    @pytest.fixture(autouse=True)
    def runs(self, run_at: Callable[..., str]) -> list[str]:
        return [run_at(datetime(2026, 1, day, tzinfo=UTC)) for day in range(1, 8)]

    def test_serves_one_page_at_a_time(self, api_client: TestClient) -> None:
        response = listed(api_client, "limit=3")

        assert len(response.json()["items"]) == 3
        assert response.json()["cursor"]["next"] is not None

    def test_pages_cover_every_run_exactly_once(
        self, api_client: TestClient, runs: list[str]
    ) -> None:
        assert sorted(walk(api_client, "limit=2")) == sorted(runs)

    def test_pages_the_sorted_order_too(self, api_client: TestClient, runs: list[str]) -> None:
        assert walk(api_client, "sort=-submitted_at&limit=2") == list(reversed(runs))

    def test_the_filters_survive_a_page_boundary(
        self, api_client: TestClient, run_at: Callable[..., str], runs: list[str]
    ) -> None:
        other = [run_at(machine="darwin") for _ in range(4)]

        assert sorted(walk(api_client, "machine=linux&limit=2")) == sorted(runs)
        assert sorted(walk(api_client, "machine=darwin&limit=2")) == sorted(other)

    def test_refuses_a_cursor_issued_for_another_ordering(self, api_client: TestClient) -> None:
        cursor = listed(api_client, "limit=2").json()["cursor"]["next"]

        response = listed(api_client, f"sort=-submitted_at&limit=2&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"

    def test_refuses_a_cursor_issued_for_another_entitys_list(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        cursor = listed(api_client, "limit=2").json()["cursor"]["next"]

        response = api_client.get(f"{COMMITS}?limit=2&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"

    def test_refuses_a_cursor_issued_under_other_filters(self, api_client: TestClient) -> None:
        # infrastructure.md: the page would hold only runs the new filter matches, but would
        # silently skip every one before the position the cursor names.
        cursor = listed(api_client, "limit=2").json()["cursor"]["next"]

        response = listed(api_client, f"machine=linux&limit=2&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"

    def test_refuses_a_cursor_issued_for_another_machine(
        self, api_client: TestClient, run_at: Callable[..., str]
    ) -> None:
        # Only the machine id bound into the statement differs, and a cursor is scoped to that
        # statement.
        run_at(machine="darwin")
        cursor = listed(api_client, "machine=linux&limit=2").json()["cursor"]["next"]

        response = listed(api_client, f"machine=darwin&limit=2&cursor={cursor}")

        assert response.status_code == 400
        assert code_of(response) == "invalid_cursor"


class TestDetail:
    def test_returns_the_run(self, api_client: TestClient, submitted: Callable[..., Any]) -> None:
        body = submitted(run_parameters={"build_config": "Release"})

        response = api_client.get(f"{RUNS}/{body['uuid']}")

        assert response.status_code == 200
        assert response.json() == body

    def test_accepts_the_uuid_in_either_case(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        # O1 stores the lowercased form, and the path segment is matched against it.
        body = submitted(uuid="550e8400-e29b-41d4-a716-446655440000")

        assert api_client.get(f"{RUNS}/550E8400-E29B-41D4-A716-446655440000").json() == body

    def test_is_404_for_a_uuid_no_run_has(self, api_client: TestClient, suite: SuiteTables) -> None:
        response = api_client.get(f"{RUNS}/{uuid4()}")

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    @pytest.mark.parametrize("segment", ["nonsense", "1234", "x" * 500])
    def test_is_404_for_a_segment_that_is_not_a_uuid_at_all(
        self, api_client: TestClient, suite: SuiteTables, segment: str
    ) -> None:
        # endpoints.md: it names no run, which is a 404 rather than a malformed request.
        response = api_client.get(f"{RUNS}/{segment}")

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_is_404_for_a_suite_that_is_not_there(self, api_client: TestClient) -> None:
        assert api_client.get(f"{suite_path('nope')}/runs/{uuid4()}").status_code == 404

    def test_is_not_shadowed_by_the_spa_catch_all(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        body = submitted()

        assert "<title>LNT</title>" not in api_client.get(f"{RUNS}/{body['uuid']}").text


class TestDelete:
    def test_removes_the_run(
        self, api_client: TestClient, manage: dict[str, str], submitted: Callable[..., Any]
    ) -> None:
        body = submitted()

        response = api_client.delete(f"{RUNS}/{body['uuid']}", headers=manage)

        assert response.status_code == 204
        assert response.content == b""
        assert api_client.get(f"{RUNS}/{body['uuid']}").status_code == 404

    def test_accepts_the_uuid_in_either_case(
        self, api_client: TestClient, manage: dict[str, str], submitted: Callable[..., Any]
    ) -> None:
        submitted(uuid="550e8400-e29b-41d4-a716-446655440000")

        deleted = api_client.delete(f"{RUNS}/550E8400-E29B-41D4-A716-446655440000", headers=manage)

        assert deleted.status_code == 204

    def test_cascades_to_its_samples_and_profiles(
        self,
        api_client: TestClient,
        manage: dict[str, str],
        db_engine: Engine,
        suite: SuiteTables,
        submitted: Callable[..., Any],
    ) -> None:
        doomed = submitted(
            tests=[entry("suite/one", {"execution_time": 1.0}, profile=encoded_profile())]
        )
        submitted(tests=[entry("suite/one", {"execution_time": 2.0}, profile=encoded_profile())])

        api_client.delete(f"{RUNS}/{doomed['uuid']}", headers=manage)

        # The bystanding run keeps both of its rows, so this is a cascade rather than a table-wide
        # delete.
        assert counted(db_engine, suite, "sample") == 1
        assert counted(db_engine, suite, "profile") == 1

    def test_leaves_the_machine_commit_and_tests_behind(
        self,
        api_client: TestClient,
        manage: dict[str, str],
        db_engine: Engine,
        suite: SuiteTables,
        submitted: Callable[..., Any],
    ) -> None:
        # D5: nothing deletes a test, and a run is not the only thing a machine or a commit is for.
        body = submitted()

        api_client.delete(f"{RUNS}/{body['uuid']}", headers=manage)

        assert counted(db_engine, suite, "machine") == 1
        assert counted(db_engine, suite, "commit") == 1
        assert counted(db_engine, suite, "test") == 1

    def test_needs_no_confirmation(
        self, api_client: TestClient, manage: dict[str, str], submitted: Callable[..., Any]
    ) -> None:
        body = submitted()

        assert api_client.delete(f"{RUNS}/{body['uuid']}", headers=manage).status_code == 204

    def test_is_404_for_a_uuid_no_run_has(
        self, api_client: TestClient, manage: dict[str, str], suite: SuiteTables
    ) -> None:
        response = api_client.delete(f"{RUNS}/{uuid4()}", headers=manage)

        assert response.status_code == 404
        assert code_of(response) == "not_found"

    def test_is_404_for_a_suite_that_is_not_there(
        self, api_client: TestClient, manage: dict[str, str]
    ) -> None:
        response = api_client.delete(f"{suite_path('nope')}/runs/{uuid4()}", headers=manage)

        assert response.status_code == 404


class TestSchemaChangedUnderneath:
    """D2's stale reader: answered with a conflict, never silently wrong and never a 500."""

    @pytest.fixture
    def after_the_column_vanished(
        self,
        api_client: TestClient,
        submitter: dict[str, str],
        db_engine: Engine,
        suite: SuiteTables,
    ) -> Any:
        """A submission that reaches its sample insert and finds the metric column gone.

        Dropping the column without going through `PATCH /schema` leaves D2's version counter
        alone, so the freshness check passes and the submission gets all the way to the statement
        that names the column. That makes this the one failure that lands *after* the run row is
        already in -- and so the interesting one for O8's atomicity.
        """
        with db_engine.begin() as connection:
            connection.execute(
                text(f"ALTER TABLE {suite.namespace}.sample DROP COLUMN execution_time")
            )

        return api_client.post(RUNS, json=payload(), headers=submitter)

    def test_a_submission_is_a_retryable_conflict(self, after_the_column_vanished: Any) -> None:
        assert after_the_column_vanished.status_code == 409
        assert code_of(after_the_column_vanished) == "retry"

    @pytest.mark.usefixtures("after_the_column_vanished")
    @pytest.mark.parametrize("table", ["run", "machine", "commit", "sample"])
    def test_nothing_the_submission_wrote_survives(
        self, db_engine: Engine, suite: SuiteTables, table: str
    ) -> None:
        # O8's atomicity where it is hardest: the run row, and the machine and commit created to
        # point it at, were all written before the failure, and all of them go with it.
        assert counted(db_engine, suite, table) == 0

    @pytest.mark.parametrize(
        "change",
        [
            pytest.param({"metrics": {"remove": ["execution_time"]}}, id="metric-removed"),
            pytest.param({"machine_fields": {"remove": ["hardware"]}}, id="field-removed"),
            pytest.param(
                {"metrics": {"add": [{"name": "size", "type": "integer"}]}}, id="metric-added"
            ),
        ],
    )
    def test_a_change_between_validation_and_the_write_is_a_retryable_conflict(
        self,
        api_client: TestClient,
        submitter: dict[str, str],
        db_engine: Engine,
        suite: SuiteTables,
        monkeypatch: pytest.MonkeyPatch,
        change: dict[str, Any],
    ) -> None:
        """The window submission deliberately opens by validating outside the write transaction.

        Another worker changes the schema in between, bumping D2's counter, so the write resolves a
        suite that no longer matches the payload. Staged by hooking validation, which is the only
        deterministic way to land a change in a window that is otherwise microseconds wide.
        """

        def change_the_schema_first(*arguments: Any) -> Any:
            validated = validate_submission(*arguments)
            patch_schema("nts", "nts", SchemaPatch.model_validate(change), db_engine, confirm=True)
            return validated

        monkeypatch.setattr("lnt_v5.routes.runs.validate_submission", change_the_schema_first)

        response = api_client.post(
            RUNS,
            json=payload(machine={"name": "linux", "fields": {"hardware": "x86_64"}}),
            headers=submitter,
        )

        assert response.status_code == 409, response.text
        assert code_of(response) == "retry"


class TestAuthorization:
    def test_reading_needs_no_credential(
        self, api_client: TestClient, submitted: Callable[..., Any]
    ) -> None:
        body = submitted()

        assert api_client.get(f"{RUNS}/{body['uuid']}").status_code == 200

    @pytest.mark.parametrize(("method", "path", "scope"), WRITES)
    def test_a_write_needs_a_credential(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        method: str,
        path: str,
        scope: Scope,
    ) -> None:
        body = submitted()

        response = api_client.request(
            method.upper(), path.format(uuid=body["uuid"]), json=payload()
        )

        assert response.status_code == 401
        assert code_of(response) == "unauthorized"

    @pytest.mark.parametrize(("method", "path", "scope"), WRITES)
    def test_each_write_accepts_exactly_the_scope_endpoints_md_gives_it(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        make_key: Callable[..., str],
        bearer: Callable[[str], dict[str, str]],
        method: str,
        path: str,
        scope: Scope,
    ) -> None:
        body = submitted()

        response = api_client.request(
            method.upper(),
            path.format(uuid=body["uuid"]),
            json=payload(uuid=str(uuid4())),
            headers=bearer(make_key(scope)),
        )

        assert response.status_code < 300, response.text

    def test_deleting_a_run_needs_more_than_submit(
        self,
        api_client: TestClient,
        submitted: Callable[..., Any],
        submitter: dict[str, str],
    ) -> None:
        # endpoints.md gives POST `submit` and DELETE `manage`, so the key that may create a run
        # may not remove one.
        body = submitted()

        response = api_client.delete(f"{RUNS}/{body['uuid']}", headers=submitter)

        assert response.status_code == 403
        assert code_of(response) == "forbidden"
