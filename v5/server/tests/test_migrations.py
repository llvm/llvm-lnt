"""Bringing a database up to the structure the code expects (D6)."""

from __future__ import annotations

import copy
import json
import threading
from typing import Any

import pytest
from alembic import command
from alembic.operations import Operations
from sqlalchemy import Engine, create_engine, inspect, text
from sqlalchemy.exc import IntegrityError

from conftest import store_suite
from introspection import column_names, schema_version_of
from lnt_v5.migrate import (
    MIGRATION_LOCK_KEY,
    MigrationError,
    alembic_config,
    current_revision,
    head_revision,
    upgrade_to_head,
)
from lnt_v5.suites import migrations
from lnt_v5.suites import tables as suite_tables
from lnt_v5.suites.schema import SuiteSchema
from lnt_v5.suites.store import StoredSuite, normalized_json
from lnt_v5.suites.tables import NAMESPACE_PREFIX
from lnt_v5.tables import (
    SCHEMA_VERSION_ID,
    metadata,
    namespace_sequence,
    project_position_sequence,
    schema_position_sequence,
)
from migration_snapshots import reference_schema, replay


def assert_no_pending_revision(engine: Engine) -> None:
    """Fail unless autogenerate would put nothing in a new revision against this database.

    Driven through `command.check`, which runs the project's own `env.py`, rather than by
    assembling a MigrationContext here. That configuration is the thing under test -- `compare_type`
    and, above all, the *absence* of `include_schemas` (D6) -- so a context built in the test would
    only compare against a copy of it and would pass whatever env.py actually said.

    Raises rather than returning a list, because Alembic's own error enumerates the operations it
    wanted to emit, which is exactly what a failure here needs to report.
    """
    with engine.connect() as connection:
        config = alembic_config()
        config.attributes["connection"] = connection
        command.check(config)


def upgrade_by_hand(engine: Engine, revision: str) -> None:
    """Migrate the global tables to `revision`, and no further."""
    with engine.begin() as connection:
        config = alembic_config()
        config.attributes["connection"] = connection
        command.upgrade(config, revision)


def downgrade_by_hand(engine: Engine, revision: str) -> None:
    """Migrate the global tables back to `revision`."""
    with engine.begin() as connection:
        config = alembic_config()
        config.attributes["connection"] = connection
        command.downgrade(config, revision)


class TestUpgrade:
    def test_creates_every_table_defined_in_code(self, empty_engine: Engine) -> None:
        upgrade_to_head(empty_engine)

        assert set(metadata.tables) <= set(inspect(empty_engine).get_table_names())

    def test_seeds_exactly_one_schema_version_row(self, empty_engine: Engine) -> None:
        upgrade_to_head(empty_engine)

        with empty_engine.connect() as connection:
            rows = connection.execute(text("SELECT id, version FROM schema_version")).all()

        # D5 lets every reader address this row directly, which is only safe because D6 has it
        # exist from the moment the database does.
        assert [tuple(row) for row in rows] == [(SCHEMA_VERSION_ID, 0)]

    def test_reports_the_revision_it_moved_to(self, empty_engine: Engine) -> None:
        result = upgrade_to_head(empty_engine)

        assert result.before is None
        assert result.after == head_revision()
        assert result.applied

    def test_does_nothing_the_second_time(self, empty_engine: Engine) -> None:
        # `server run` migrates on every start, so the common case is having nothing to do.
        upgrade_to_head(empty_engine)

        result = upgrade_to_head(empty_engine)

        assert not result.applied
        assert result.before == result.after == head_revision()

    def test_leaves_the_schema_and_the_code_in_agreement(self, empty_engine: Engine) -> None:
        # The one that catches a column added to tables.py with no matching revision, which
        # would otherwise only surface as a confusing failure in production.
        upgrade_to_head(empty_engine)

        assert_no_pending_revision(empty_engine)

    def test_would_not_propose_dropping_a_per_suite_table(self, empty_engine: Engine) -> None:
        """Autogenerate must never touch a suite's namespace (D6).

        Per-suite tables are defined by data, so nothing written in advance describes them; seen by
        autogenerate they would be reflected, matched against nothing, and proposed for deletion --
        every suite's data, dropped by a migration nobody meant to write. Alembic confines itself to
        the default namespace unless asked otherwise, so this asserts the property rather than any
        mechanism of ours -- and because it runs through env.py, switching that default on there
        fails here.

        Built through the real table builder rather than from stub tables, so the namespace carries
        everything a suite actually has -- dynamic columns, indexes, foreign keys, check constraints
        -- which is the shape autogenerate would have to ignore.
        """
        upgrade_to_head(empty_engine)
        suite = SuiteSchema.model_validate(
            {
                "name": "nts",
                "metrics": [{"name": "execution_time", "type": "real"}],
                "commit_fields": [{"name": "git_sha", "type": "text", "searchable": True}],
                "machine_fields": [{"name": "hardware", "type": "text"}],
            }
        )
        with empty_engine.begin() as connection:
            suite_tables.create(connection, suite, "nts")

        assert_no_pending_revision(empty_engine)

    def test_refuses_a_database_a_newer_build_migrated(self, empty_engine: Engine) -> None:
        # D6: never backwards. A revision this build doesn't know means a newer build has migrated
        # the database, so this build's code doesn't match the tables.
        upgrade_to_head(empty_engine)
        with empty_engine.begin() as connection:
            connection.execute(text("UPDATE alembic_version SET version_num = 'from_the_future'"))

        with pytest.raises(MigrationError, match="from_the_future"):
            upgrade_to_head(empty_engine)

    def test_records_existing_suites_at_the_first_migration_version(
        self, empty_engine: Engine
    ) -> None:
        """0002 adds `schema.migration_version`, and sets it to 0 for every existing suite.

        It then drops the default it used for that, so that creating a suite has to give the version
        explicitly. A suite created with the latest structure but recorded at 0 would later have
        every step applied again to tables that already have them.
        """
        upgrade_by_hand(empty_engine, "0001")
        with empty_engine.begin() as connection:
            connection.execute(text("INSERT INTO schema (name, schema_json) VALUES ('nts', '{}')"))
        # The global tables only: the suite above is a placeholder, with no tables to migrate.
        upgrade_by_hand(empty_engine, "0002")

        with empty_engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT migration_version FROM schema WHERE name = 'nts'")
                ).scalar_one()
                == 0
            )
            with pytest.raises(IntegrityError):
                connection.execute(
                    text("INSERT INTO schema (name, schema_json) VALUES ('other', '{}')")
                )

    def test_downgrading_undoes_it(self, empty_engine: Engine) -> None:
        upgrade_to_head(empty_engine)

        with empty_engine.begin() as connection:
            # The server's own configuration, so a downgrade cannot be tested against a
            # differently-configured Alembic than the one that applied the upgrade.
            config = alembic_config()
            config.attributes["connection"] = connection
            command.downgrade(config, "base")

        with empty_engine.connect() as connection:
            assert current_revision(connection) is None
        assert not set(metadata.tables) & set(inspect(empty_engine).get_table_names())


def stamp(engine: Engine, revision: str) -> None:
    """Record the database as being at `revision`, without applying or undoing anything."""
    with engine.begin() as connection:
        config = alembic_config()
        config.attributes["connection"] = connection
        command.stamp(config, revision)


def store_schema_json(engine: Engine, rows: dict[str, str], version: int | None = None) -> None:
    """Store schema rows as they are, recorded at suite migration version `version`.

    By default, the latest. At that version, the suite pass neither migrates the suites' tables,
    which these rows don't have, nor parses their schemas: only the global revisions read them.
    """
    # From 0008 on, each row records a namespace, which these rows name after the suite.
    namespace = "namespace" in column_names(engine, "public", "schema")
    with engine.begin() as connection:
        for name, schema_json in rows.items():
            connection.execute(
                text(
                    f"INSERT INTO schema (name, schema_json, migration_version"
                    f"{', namespace' if namespace else ''}) "
                    f"VALUES (:name, :schema_json, :version{', :name' if namespace else ''})"
                ),
                {
                    "name": name,
                    "schema_json": schema_json,
                    "version": migrations.head() if version is None else version,
                },
            )


def stored_schema_json(engine: Engine) -> dict[str, str]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT name, schema_json FROM schema")).all()
    return {row.name: row.schema_json for row in rows}


def replace_schema_json(engine: Engine, document: Any) -> None:
    """Replace every stored schema with `document`, as the server writes it."""
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE schema SET schema_json = :schema_json"), {"schema_json": compact(document)}
        )


def compact(document: Any) -> str:
    """`document` as the server writes it: compact, with non-ASCII characters unescaped."""
    return json.dumps(document, ensure_ascii=False, separators=(",", ":"))


# A schema stored by an earlier build, which accepted empty labels and labels holding a NUL. Stored
# as the standard library writes it rather than in the server's own form, so that a rewrite shows.
_DIRTY: dict[str, Any] = {
    "name": "dirty",
    "metrics": [
        {
            "name": "compile_time",
            "type": "real",
            "display_name": "",
            "unit": "sec\x00onds",
            "unit_abbrev": "\u00b5s",
            "bigger_is_better": False,
        }
    ],
    "commit_fields": [
        {"name": "sha", "type": "text", "display_name": "", "searchable": False, "display": False}
    ],
    "machine_fields": [
        {"name": "os", "type": "text", "display_name": "Système", "searchable": False},
        {"name": "cpu", "type": "text", "display_name": " ", "searchable": False},
    ],
}

_CLEAN = SuiteSchema.model_validate(
    {"name": "clean", "metrics": [{"name": "t", "type": "real", "display_name": "Time"}]}
)


class TestSchemaLabels:
    """0003 rewrites the labels D4 no longer accepts, empty or holding a NUL, to null."""

    def test_rewrites_them_and_nothing_else(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0002")
        store_schema_json(empty_engine, {"dirty": json.dumps(_DIRTY)})

        upgrade_by_hand(empty_engine, "0003")

        expected = copy.deepcopy(_DIRTY)
        expected["metrics"][0].update(display_name=None, unit=None)
        expected["commit_fields"][0]["display_name"] = None
        # Only what D4 rejects: a label made only of spaces is a label like any other. Compact,
        # with non-ASCII characters unescaped, like what the server writes.
        stored = stored_schema_json(empty_engine)["dirty"]
        assert stored == compact(expected)
        SuiteSchema.model_validate_json(stored)

    def test_bumps_the_schema_version_once_and_leaves_other_rows_alone(
        self, empty_engine: Engine
    ) -> None:
        upgrade_by_hand(empty_engine, "0002")
        second = {**_DIRTY, "name": "second"}
        clean = normalized_json(_CLEAN)
        store_schema_json(
            empty_engine,
            {"dirty": json.dumps(_DIRTY), "second": json.dumps(second), "clean": clean},
        )

        upgrade_by_hand(empty_engine, "0003")

        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(empty_engine) == 1
        assert stored_schema_json(empty_engine)["clean"] == clean

    def test_leaves_a_row_it_cannot_make_sense_of_untouched(self, empty_engine: Engine) -> None:
        rows = {
            "clean": normalized_json(_CLEAN),
            "not_json": "{",
            "not_an_object": "[]",
            "no_lists": '{"name": "no_lists"}',
            "not_a_list": '{"name": "not_a_list", "metrics": {"display_name": ""}}',
            "not_an_entry": '{"name": "not_an_entry", "metrics": [""]}',
            "not_a_string": '{"name": "not_a_string", "metrics": [{"name": "m", "unit": 5}]}',
        }
        upgrade_by_hand(empty_engine, "0002")
        store_schema_json(empty_engine, rows)

        upgrade_by_hand(empty_engine, "0003")

        assert stored_schema_json(empty_engine) == rows
        assert schema_version_of(empty_engine) == 0

    def test_runs_before_the_suites_are_migrated(
        self, empty_engine: Engine, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The suite pass parses the schema of every suite it migrates (D6).

        An earlier label would make it refuse the whole database, unless the global revisions
        have already rewritten it.
        """
        seen: list[str | None] = []

        def step(op: Operations, suite: StoredSuite) -> None:
            seen.append(suite.schema.metrics[0].display_name)

        monkeypatch.setattr(migrations, "STEPS", (step,))
        upgrade_by_hand(empty_engine, "0002")
        with empty_engine.begin() as connection:
            # As a build at 0002 created suites, in a namespace named after the suite.
            suite_tables.create(connection, _CLEAN, "clean")
        stale = _CLEAN.model_dump(mode="json")
        stale["metrics"][0]["display_name"] = ""
        store_schema_json(empty_engine, {"clean": json.dumps(stale)}, version=0)

        result = upgrade_to_head(empty_engine)

        assert result.suites_migrated == ("clean/clean",)
        assert seen == [None]


def metric_0003(name: str, type: str) -> dict[str, Any]:
    """A metric as builds up to 0003 stored it, in the server's key order, with no `dashboard`."""
    return {
        "name": name,
        "type": type,
        "display_name": None,
        "unit": None,
        "unit_abbrev": None,
        "bigger_is_better": False,
    }


# A schema stored by a build that showed a card for every numeric metric on the Dashboard, with a
# metric of each type.
_BEFORE_DASHBOARD: dict[str, Any] = {
    "name": "before",
    "metrics": [
        metric_0003("execution_time", "real"),
        metric_0003("code_size", "integer"),
        metric_0003("hash", "text"),
        metric_0003("finished_at", "datetime"),
    ],
    "commit_fields": [
        {"name": "sha", "type": "text", "display_name": "Shà", "searchable": True, "display": True}
    ],
    "machine_fields": [{"name": "os", "type": "text", "display_name": None, "searchable": False}],
}


class TestMetricDashboard:
    """0004 sets `dashboard` on every stored metric, so the Dashboard keeps showing its cards."""

    def test_sets_it_on_every_metric_and_nothing_else(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0003")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_DASHBOARD)})

        upgrade_by_hand(empty_engine, "0004")

        expected = copy.deepcopy(_BEFORE_DASHBOARD)
        for metric, shown in zip(expected["metrics"], [True, True, False, False], strict=True):
            metric["dashboard"] = shown
        assert stored_schema_json(empty_engine)["before"] == compact(expected)

    def test_bumps_the_schema_version_once_and_leaves_set_keys_alone(
        self, empty_engine: Engine
    ) -> None:
        second = {**_BEFORE_DASHBOARD, "name": "second"}
        # Never overwritten, even where it is not what this revision would have set.
        already = compact(
            {"name": "already", "metrics": [{**metric_0003("t", "real"), "dashboard": False}]}
        )
        upgrade_by_hand(empty_engine, "0003")
        store_schema_json(
            empty_engine,
            {
                "before": compact(_BEFORE_DASHBOARD),
                "second": compact(second),
                "already": already,
                "no_metrics": compact({"name": "no_metrics", "metrics": []}),
            },
        )

        upgrade_by_hand(empty_engine, "0004")

        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(empty_engine) == 1
        stored = stored_schema_json(empty_engine)
        assert stored["already"] == already
        assert stored["no_metrics"] == compact({"name": "no_metrics", "metrics": []})

    def test_leaves_a_row_it_cannot_make_sense_of_untouched(self, empty_engine: Engine) -> None:
        rows = {
            "not_json": "{",
            "not_an_object": "[]",
            "no_lists": '{"name": "no_lists"}',
            "not_a_list": '{"name": "not_a_list", "metrics": {"type": "real"}}',
            "not_an_entry": '{"name": "not_an_entry", "metrics": ["real"]}',
            "no_type": '{"name": "no_type", "metrics": [{"name": "m"}]}',
            "unknown_type": '{"name": "unknown_type", "metrics": [{"name": "m", "type": "float"}]}',
            "not_a_type": '{"name": "not_a_type", "metrics": [{"name": "m", "type": ["real"]}]}',
        }
        upgrade_by_hand(empty_engine, "0003")
        store_schema_json(empty_engine, rows)

        upgrade_by_hand(empty_engine, "0004")

        assert stored_schema_json(empty_engine) == rows
        assert schema_version_of(empty_engine) == 0

    def test_sets_it_on_each_metric_it_can_make_sense_of(self, empty_engine: Engine) -> None:
        # Entry by entry, as 0003 does: a malformed metric does not keep the others from being
        # rewritten, and is itself left as it is.
        metrics: list[Any] = [
            metric_0003("t", "real"),
            {"name": "m"},
            {"name": "f", "type": "float"},
            "x",
        ]
        upgrade_by_hand(empty_engine, "0003")
        store_schema_json(empty_engine, {"mixed": compact({"name": "mixed", "metrics": metrics})})

        upgrade_by_hand(empty_engine, "0004")

        expected = [{**metrics[0], "dashboard": True}, *metrics[1:]]
        assert stored_schema_json(empty_engine)["mixed"] == compact(
            {"name": "mixed", "metrics": expected}
        )
        assert schema_version_of(empty_engine) == 1

    def test_downgrading_removes_it_and_nothing_else(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0003")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_DASHBOARD)})
        upgrade_by_hand(empty_engine, "0004")

        downgrade_by_hand(empty_engine, "0003")

        assert stored_schema_json(empty_engine) == {"before": compact(_BEFORE_DASHBOARD)}
        # Once on the way up, and once on the way down.
        assert schema_version_of(empty_engine) == 2


def insert_key_row(
    engine: Engine, prefix: str, scope: str, suites: list[str] | None = None
) -> None:
    columns = "prefix, key_hash, name, scope" + (", suites" if suites is not None else "")
    values = ":prefix, :hash, 'k', :scope" + (", :suites" if suites is not None else "")
    with engine.begin() as connection:
        connection.execute(
            text(f"INSERT INTO api_key ({columns}) VALUES ({values})"),
            {"prefix": prefix, "hash": prefix * 8, "scope": scope, "suites": suites},
        )


class TestApiKeySuites:
    """0005 adds `api_key.suites`, which restricts a key to some suites (I5)."""

    def test_leaves_every_existing_key_valid_across_the_instance(
        self, empty_engine: Engine
    ) -> None:
        upgrade_by_hand(empty_engine, "0004")
        insert_key_row(empty_engine, "aaaaaaaa", "submit")

        upgrade_by_hand(empty_engine, "0005")

        with empty_engine.connect() as connection:
            assert connection.execute(text("SELECT suites FROM api_key")).scalar_one() is None

    def test_downgrading_revokes_restricted_keys_rather_than_widening_them(
        self, empty_engine: Engine
    ) -> None:
        # An earlier build would read a restricted key as valid in every suite.
        upgrade_by_hand(empty_engine, "0005")
        insert_key_row(empty_engine, "aaaaaaaa", "submit", ["nts"])
        insert_key_row(empty_engine, "bbbbbbbb", "submit")

        downgrade_by_hand(empty_engine, "0004")

        with empty_engine.connect() as connection:
            rows = connection.execute(text("SELECT prefix, is_active FROM api_key")).all()
        assert {row.prefix: row.is_active for row in rows} == {
            "aaaaaaaa": False,
            "bbbbbbbb": True,
        }
        assert "suites" not in column_names(empty_engine, "public", "api_key")


def commit_field_0005(name: str, **keys: Any) -> dict[str, Any]:
    """A commit field as builds up to 0005 stored it, in the server's key order: no `listed`."""
    return {
        "name": name,
        "type": "text",
        "display_name": None,
        "searchable": False,
        "display": False,
        **keys,
    }


def machine_field_0005(name: str, **keys: Any) -> dict[str, Any]:
    """A machine field as builds up to 0005 stored it, in the server's key order."""
    return {"name": name, "type": "text", "display_name": None, "searchable": False, **keys}


# A schema stored by a build that showed every machine field on the Machines tab, and no commit
# field on the Commits tab.
_BEFORE_LISTED: dict[str, Any] = {
    "name": "before",
    "metrics": [{**metric_0003("execution_time", "real"), "dashboard": True}],
    "commit_fields": [
        commit_field_0005("sha", display_name="Shà", searchable=True, display=True),
        commit_field_0005("message"),
    ],
    "machine_fields": [machine_field_0005("os"), machine_field_0005("cores", type="integer")],
}


# What 0006 makes of it.
_AFTER_LISTED: dict[str, Any] = {
    **_BEFORE_LISTED,
    "commit_fields": [{**field, "listed": False} for field in _BEFORE_LISTED["commit_fields"]],
    "machine_fields": [{**field, "listed": True} for field in _BEFORE_LISTED["machine_fields"]],
}


class TestFieldListed:
    """0006 sets `listed` on every stored field, so the Machines and Commits tabs show what they
    showed."""

    def test_lists_the_machine_fields_and_not_the_commit_fields(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_LISTED)})

        upgrade_by_hand(empty_engine, "0006")

        # Metrics are left as they were.
        assert stored_schema_json(empty_engine)["before"] == compact(_AFTER_LISTED)

    def test_bumps_the_schema_version_once_and_leaves_set_keys_alone(
        self, empty_engine: Engine
    ) -> None:
        # Never overwritten, even where it is not what this revision would have set.
        already = compact(
            {
                "name": "already",
                "commit_fields": [commit_field_0005("sha", listed=True)],
                "machine_fields": [machine_field_0005("os", listed=False)],
            }
        )
        no_fields = compact({"name": "no_fields", "metrics": [], "commit_fields": []})
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(
            empty_engine,
            {
                "before": compact(_BEFORE_LISTED),
                "second": compact({**_BEFORE_LISTED, "name": "second"}),
                "already": already,
                "no_fields": no_fields,
            },
        )

        upgrade_by_hand(empty_engine, "0006")

        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(empty_engine) == 1
        stored = stored_schema_json(empty_engine)
        assert stored["already"] == already
        assert stored["no_fields"] == no_fields

    def test_writes_out_a_false_it_adds(self, empty_engine: Engine) -> None:
        # D6: the stored form stays normalized, so a key whose default would have meant the same
        # is written out all the same, which is a change to the stored schema.
        commits_only = {"name": "commits_only", "commit_fields": [commit_field_0005("sha")]}
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(empty_engine, {"commits_only": compact(commits_only)})

        upgrade_by_hand(empty_engine, "0006")

        assert stored_schema_json(empty_engine)["commits_only"] == compact(
            {**commits_only, "commit_fields": [commit_field_0005("sha", listed=False)]}
        )
        assert schema_version_of(empty_engine) == 1

    def test_leaves_a_row_it_cannot_make_sense_of_untouched(self, empty_engine: Engine) -> None:
        rows = {
            "not_json": "{",
            "not_an_object": "[]",
            "no_lists": '{"name": "no_lists"}',
            "not_a_list": '{"name": "not_a_list", "machine_fields": {"type": "text"}}',
            "not_an_entry": '{"name": "not_an_entry", "commit_fields": ["text"]}',
        }
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(empty_engine, rows)

        upgrade_by_hand(empty_engine, "0006")

        assert stored_schema_json(empty_engine) == rows
        assert schema_version_of(empty_engine) == 0

    def test_sets_it_on_every_entry_that_is_an_object(self, empty_engine: Engine) -> None:
        # Entry by entry, as 0003 does: an entry that is not an object is left as it is, and does
        # not keep the others from being rewritten. Every object gets the key, whatever else it
        # holds, since the value depends only on its list.
        fields: list[Any] = [machine_field_0005("os"), {"name": "m"}, "x"]
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(
            empty_engine, {"mixed": compact({"name": "mixed", "machine_fields": fields})}
        )

        upgrade_by_hand(empty_engine, "0006")

        expected = [{**fields[0], "listed": True}, {"name": "m", "listed": True}, "x"]
        assert stored_schema_json(empty_engine)["mixed"] == compact(
            {"name": "mixed", "machine_fields": expected}
        )
        assert schema_version_of(empty_engine) == 1

    def test_downgrading_removes_it_and_nothing_else(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_LISTED)})
        upgrade_by_hand(empty_engine, "0006")

        downgrade_by_hand(empty_engine, "0005")

        assert stored_schema_json(empty_engine) == {"before": compact(_BEFORE_LISTED)}
        # Once on the way up, and once on the way down.
        assert schema_version_of(empty_engine) == 2


# A schema stored by a build before suites had a repository.
_BEFORE_REPOSITORY = _AFTER_LISTED
_NO_REPOSITORY = {"label": None, "commit_url": None, "range_url": None}
_BEFORE_DISPLAY_NAME = {**_BEFORE_REPOSITORY, "repository": _NO_REPOSITORY}


class TestSchemaRepository:
    """0007 gives every stored schema the `repository` block, with every key null, to keep stored
    schemas normalized."""

    def test_adds_the_block_and_nothing_else(self, empty_engine: Engine) -> None:
        # From before 0006, so that the whole chain of rewrites is checked.
        upgrade_by_hand(empty_engine, "0005")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_LISTED)})

        # To the head, so that what is stored is what the latest build writes.
        upgrade_to_head(empty_engine)

        stored = stored_schema_json(empty_engine)["before"]
        # With what 0009, 0012 and 0013 add after it, also unset.
        assert stored == compact(
            with_deterministic({**with_display_name(_BEFORE_DISPLAY_NAME), "default_branch": None})
        )
        # What the server itself writes for that schema, if not in the same order (D5).
        assert json.loads(stored) == json.loads(
            normalized_json(SuiteSchema.model_validate_json(stored))
        )

    def test_bumps_the_schema_version_once_and_leaves_a_block_alone(
        self, empty_engine: Engine
    ) -> None:
        already = compact({"name": "already", "repository": {"label": "GitHub"}})
        upgrade_by_hand(empty_engine, "0006")
        store_schema_json(
            empty_engine,
            {
                "before": compact(_BEFORE_REPOSITORY),
                "second": compact({**_BEFORE_REPOSITORY, "name": "second"}),
                "already": already,
            },
        )

        upgrade_by_hand(empty_engine, "0007")

        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(empty_engine) == 1
        assert stored_schema_json(empty_engine)["already"] == already

    def test_applying_it_again_changes_nothing(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0006")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_REPOSITORY)})
        upgrade_by_hand(empty_engine, "0007")
        stored = stored_schema_json(empty_engine)

        # Recorded as not applied, so that the revision runs again on what it wrote.
        stamp(empty_engine, "0006")
        upgrade_by_hand(empty_engine, "0007")

        assert stored_schema_json(empty_engine) == stored
        assert schema_version_of(empty_engine) == 1

    def test_adds_it_to_any_object_and_leaves_the_rest_alone(self, empty_engine: Engine) -> None:
        rows = {"not_json": "{", "not_an_object": "[]"}
        upgrade_by_hand(empty_engine, "0006")
        store_schema_json(empty_engine, {**rows, "bare": '{"name": "bare"}'})

        upgrade_by_hand(empty_engine, "0007")

        assert stored_schema_json(empty_engine) == {
            **rows,
            "bare": compact({"name": "bare", "repository": _NO_REPOSITORY}),
        }
        assert schema_version_of(empty_engine) == 1

    def test_downgrading_removes_it_whatever_it_holds(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0006")
        store_schema_json(empty_engine, {"before": compact(_BEFORE_REPOSITORY)})
        upgrade_by_hand(empty_engine, "0007")
        replace_schema_json(
            empty_engine,
            {**_BEFORE_REPOSITORY, "repository": {**_NO_REPOSITORY, "label": "GitHub"}},
        )

        downgrade_by_hand(empty_engine, "0006")

        assert stored_schema_json(empty_engine) == {"before": compact(_BEFORE_REPOSITORY)}
        # Once on the way up, and once on the way down.
        assert schema_version_of(empty_engine) == 2


class TestSchemaNamespace:
    """0008 records each suite's namespace (D5), and widens suite names to 64 characters (D4)."""

    def test_records_each_existing_suite_in_the_namespace_it_was_created_in(
        self, empty_engine: Engine
    ) -> None:
        upgrade_by_hand(empty_engine, "0007")
        with empty_engine.begin() as connection:
            connection.execute(text("CREATE SCHEMA nts"))
            connection.execute(text("CREATE TABLE nts.machine (id INTEGER)"))
        store_schema_json(empty_engine, {"nts": '{"name": "nts"}'})
        namespaces = set(inspect(empty_engine).get_schema_names())

        upgrade_by_hand(empty_engine, "0008")

        with empty_engine.connect() as connection:
            recorded = connection.execute(text("SELECT name, namespace FROM schema")).all()
        assert [tuple(row) for row in recorded] == [("nts", "nts")]
        # Nothing was renamed, created or touched in a suite's namespace (D6).
        assert set(inspect(empty_engine).get_schema_names()) == namespaces
        assert inspect(empty_engine).get_table_names(schema="nts") == ["machine"]

    def test_migrates_the_suites_after_recording_their_namespaces(
        self, empty_engine: Engine
    ) -> None:
        # The suite pass reads the namespace 0008 records, so it has to run after it. It then moves
        # the suite to a namespace of the server's choosing (version 7 of the suite's steps).
        upgrade_by_hand(empty_engine, "0007")
        with empty_engine.begin() as connection:
            replay(connection, 0)
        store_schema_json(
            empty_engine, {"reference": normalized_json(reference_schema())}, version=0
        )

        result = upgrade_to_head(empty_engine)

        assert result.suites_migrated == ("reference/reference",)
        with empty_engine.connect() as connection:
            row = connection.execute(text("SELECT namespace, migration_version FROM schema")).one()
        assert row.namespace.startswith(NAMESPACE_PREFIX)
        assert row.migration_version == migrations.head()
        assert "reference" not in inspect(empty_engine).get_schema_names()

    def test_widens_suite_names_to_64_characters(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0008")
        name = "a" * 64

        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO schema (name, namespace, schema_json, migration_version) "
                    "VALUES (:name, 'elsewhere', '{}', 0)"
                ),
                {"name": name},
            )
        insert_key_row(empty_engine, "aaaaaaaa", "submit", [name])

        with empty_engine.connect() as connection:
            assert connection.execute(text("SELECT name FROM schema")).scalar_one() == name
            assert connection.execute(text("SELECT suites FROM api_key")).scalar_one() == [name]

    def test_the_namespace_sequence_is_owned_by_the_namespace_column(
        self, empty_engine: Engine
    ) -> None:
        # Autogenerate compares no sequences, so `test_leaves_the_schema_and_the_code_in_agreement`
        # cannot catch a sequence that is missing or owned by nothing.
        upgrade_by_hand(empty_engine, "0008")

        with empty_engine.connect() as connection:
            owned = connection.execute(
                text("SELECT pg_get_serial_sequence('schema', 'namespace')")
            ).scalar_one()
        assert owned == f"public.{namespace_sequence.name}"

    def test_downgrading_undoes_it(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0007")
        store_schema_json(empty_engine, {"nts": '{"name": "nts"}'})
        upgrade_by_hand(empty_engine, "0008")

        downgrade_by_hand(empty_engine, "0007")

        assert "namespace" not in column_names(empty_engine, "public", "schema")
        assert namespace_sequence.name not in inspect(empty_engine).get_sequence_names()
        assert stored_schema_json(empty_engine) == {"nts": '{"name": "nts"}'}

    def test_downgrading_refuses_a_suite_not_in_the_namespace_named_after_it(
        self, empty_engine: Engine
    ) -> None:
        # Earlier builds would look for its tables in the wrong namespace.
        upgrade_to_head(empty_engine)
        store_suite(empty_engine, SuiteSchema.model_validate({"name": "nts"}), migrations.head())

        with pytest.raises(RuntimeError, match="nts"):
            downgrade_by_hand(empty_engine, "0007")

        assert "namespace" in column_names(empty_engine, "public", "schema")

    def test_downgrading_refuses_a_key_naming_a_suite_too_long_for_earlier_builds(
        self, empty_engine: Engine
    ) -> None:
        # At 0008, keys keep the names of deleted suites, so no suite need have that name any more.
        upgrade_by_hand(empty_engine, "0008")
        insert_key_row(empty_engine, "aaaaaaaa", "submit", ["a" * 64])

        with pytest.raises(RuntimeError, match=r"a{64}"):
            downgrade_by_hand(empty_engine, "0007")

        assert "namespace" in column_names(empty_engine, "public", "schema")


def store_suite_row_0008(engine: Engine, name: str) -> None:
    """A `schema` row as 0008 has it, with no tables: the global revisions read nothing else."""
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO schema (name, namespace, schema_json, migration_version) "
                "VALUES (:name, :name, '{}', :version)"
            ),
            {"name": name, "version": migrations.head()},
        )


def restrictions(engine: Engine) -> dict[str, Any]:
    """Each key's prefix, mapped to None if it is not restricted, or to the names of its suites."""
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT prefix, restricted, ARRAY("
                "SELECT schema.name FROM api_key_restriction JOIN schema "
                "ON schema.id = api_key_restriction.suite_id "
                "WHERE api_key_restriction.api_key_id = api_key.id ORDER BY schema.name"
                ") AS suites FROM api_key"
            )
        ).all()
    return {row.prefix: row.suites if row.restricted else None for row in rows}


def without_default_branch(**keys: Any) -> dict[str, Any]:
    """A schema as a build before 0012 stores it: normalized, but without the default branch, nor
    the metrics' `deterministic`, which 0013 adds."""
    document: dict[str, Any] = without_deterministic(**keys)
    del document["default_branch"]
    return document


def without_deterministic(**keys: Any) -> dict[str, Any]:
    """A schema as a build before 0013 stores it: normalized, but without the metrics'
    `deterministic`."""
    document: dict[str, Any] = json.loads(normalized_json(SuiteSchema.model_validate(keys)))
    for metric in document["metrics"]:
        del metric["deterministic"]
    return document


def with_deterministic(document: dict[str, Any]) -> dict[str, Any]:
    """`document` as 0013 rewrites it: with each metric's `deterministic`, unset, at its end."""
    return {
        **document,
        "metrics": [{**metric, "deterministic": False} for metric in document["metrics"]],
    }


def with_display_name(document: dict[str, Any]) -> dict[str, Any]:
    """`document` as 0009 rewrites it: with the display name, unset, at the end."""
    return {**document, "display_name": None}


class TestProjects:
    """0009 groups suites into projects (D7), gives them an identity, links key restrictions to
    projects and suites by it (D5, I5), and gives stored schemas a display name (D4)."""

    @pytest.fixture
    def at_0008(self, empty_engine: Engine) -> Engine:
        """A database at 0008 with two suites, and keys naming them and suites deleted since."""
        upgrade_by_hand(empty_engine, "0008")
        for name in ("libcxx", "nts"):
            store_suite_row_0008(empty_engine, name)
        insert_key_row(empty_engine, "aaaaaaaa", "submit", ["nts", "gone", "libcxx"])
        insert_key_row(empty_engine, "bbbbbbbb", "triage", ["gone"])
        insert_key_row(empty_engine, "cccccccc", "manage")
        # Only the code creating keys refused a suite named twice.
        insert_key_row(empty_engine, "dddddddd", "submit", ["nts", "nts"])
        return empty_engine

    @pytest.fixture
    def at_0009(self, empty_engine: Engine) -> Engine:
        """At 0009: projects `llvm` (suites `nts`, `zeta`), `libcxx` (suite `benchmarks`) and
        `swift` (no suite), each suite with a display name, and keys:

        - `aaaaaaaa`: `llvm` as a whole, and `llvm/nts` too (I5);
        - `bbbbbbbb`: `swift` as a whole, alone;
        - `cccccccc`: `libcxx/benchmarks`, alone;
        - `dddddddd`: unrestricted;
        - `eeeeeeee`: restricted to nothing, what it listed having been deleted.
        """
        upgrade_by_hand(empty_engine, "0009")
        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO project (name) VALUES ('llvm'), ('libcxx'), ('swift'); "
                    "INSERT INTO schema "
                    "(project_id, name, namespace, schema_json, migration_version) "
                    "SELECT project.id, suite, suite, "
                    "json_build_object('name', suite, 'display_name', 'Shown')::text, 0 "
                    "FROM project JOIN (VALUES "
                    "('llvm', 'nts'), ('llvm', 'zeta'), ('libcxx', 'benchmarks')) AS s(p, suite) "
                    "ON s.p = project.name"
                )
            )
        for prefix in ("aaaaaaaa", "bbbbbbbb", "cccccccc", "dddddddd", "eeeeeeee"):
            insert_key_row(empty_engine, prefix, "manage")
        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE api_key SET restricted = true WHERE prefix <> 'dddddddd'; "
                    "INSERT INTO api_key_restriction (api_key_id, project_id, suite_id) "
                    "SELECT api_key.id, project.id, NULL FROM api_key, project "
                    "WHERE (prefix, project.name) IN "
                    "(('aaaaaaaa', 'llvm'), ('bbbbbbbb', 'swift')); "
                    "INSERT INTO api_key_restriction (api_key_id, project_id, suite_id) "
                    "SELECT api_key.id, NULL, schema.id FROM api_key, schema "
                    "WHERE (prefix, schema.name) IN "
                    "(('aaaaaaaa', 'nts'), ('cccccccc', 'benchmarks'))"
                )
            )
        return empty_engine

    def test_puts_each_suite_in_a_project_named_after_it(self, at_0008: Engine) -> None:
        upgrade_by_hand(at_0008, "0009")

        with at_0008.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT schema.name AS suite, project.name AS project, project.display_name "
                    "FROM schema JOIN project ON project.id = schema.project_id ORDER BY suite"
                )
            ).all()
        assert [tuple(row) for row in rows] == [("libcxx", "libcxx", None), ("nts", "nts", None)]
        unique = {c["name"] for c in inspect(at_0008).get_unique_constraints("schema")}
        assert unique == {"uq_schema_namespace", "uq_schema_project_id_name"}
        # D2: creating the projects and rewriting the stored schemas bump the counter, once.
        assert schema_version_of(at_0008) == 1

    def test_changes_nothing_workers_cache_in_an_empty_instance(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0009")

        assert schema_version_of(empty_engine) == 0

    def test_restricts_each_key_to_the_suites_it_names_that_still_exist(
        self, at_0008: Engine
    ) -> None:
        upgrade_by_hand(at_0008, "0009")

        assert restrictions(at_0008) == {
            "aaaaaaaa": ["libcxx", "nts"],
            # Restricted to nothing, rather than valid across the instance (I5).
            "bbbbbbbb": [],
            "cccccccc": None,
            "dddddddd": ["nts"],
        }
        assert "suites" not in column_names(at_0008, "public", "api_key")

    def test_gives_each_suite_an_identity_that_later_suites_do_not_reuse(
        self, at_0008: Engine
    ) -> None:
        upgrade_to_head(at_0008)
        store_suite(at_0008, SuiteSchema.model_validate({"name": "new"}), migrations.head())

        with at_0008.connect() as connection:
            ids = connection.execute(text("SELECT id FROM schema")).scalars().all()
        assert len(set(ids)) == 3

    def test_gives_stored_schemas_a_display_name_and_nothing_else(
        self, empty_engine: Engine
    ) -> None:
        upgrade_by_hand(empty_engine, "0008")
        already = compact({"name": "already", "display_name": "Already"})
        # A global revision that raises stops the server from starting (D6), so what it cannot
        # make sense of is left alone.
        untouched = {"not_json": "{", "not_an_object": "[]"}
        store_schema_json(
            empty_engine,
            {
                "before": compact(_BEFORE_DISPLAY_NAME),
                "already": already,
                "nameless": '{"metrics": []}',
                **untouched,
            },
        )

        upgrade_by_hand(empty_engine, "0009")

        stored = stored_schema_json(empty_engine)
        assert stored == {
            "before": compact(with_display_name(_BEFORE_DISPLAY_NAME)),
            "already": already,
            "nameless": compact({"metrics": [], "display_name": None}),
            **untouched,
        }
        # What the server itself writes for that schema, if not in the same order (D5), but for the
        # default branch and the metrics' `deterministic`, which 0012 and 0013 add.
        before = json.loads(stored["before"])
        assert before == without_default_branch(**before)

    def test_downgrading_names_the_suites_again(self, at_0009: Engine) -> None:
        downgrade_by_hand(at_0009, "0008")

        with at_0009.connect() as connection:
            rows = connection.execute(text("SELECT prefix, suites, is_active FROM api_key")).all()
        assert {row.prefix: (row.suites, row.is_active) for row in rows} == {
            # A whole project becomes the suites it holds, `nts` once though listed twice.
            "aaaaaaaa": (["nts", "zeta"], True),
            # Earlier builds cannot store a key restricted to nothing, and would read it as valid
            # across the instance. It is revoked instead, so its token is refused even for reads.
            "bbbbbbbb": (None, False),
            "cccccccc": (["benchmarks"], True),
            "dddddddd": (None, True),
            "eeeeeeee": (None, False),
        }

    def test_downgrading_removes_the_display_names_whatever_they_hold(
        self, at_0009: Engine
    ) -> None:
        downgrade_by_hand(at_0009, "0008")

        assert stored_schema_json(at_0009) == {
            name: compact({"name": name}) for name in ("nts", "zeta", "benchmarks")
        }
        # D2: like any other change to a stored schema.
        assert schema_version_of(at_0009) == 1

    def test_downgrading_undoes_the_structure(self, at_0009: Engine) -> None:
        downgrade_by_hand(at_0009, "0008")

        assert "id" not in column_names(at_0009, "public", "schema")
        assert "project_id" not in column_names(at_0009, "public", "schema")
        assert "restricted" not in column_names(at_0009, "public", "api_key")
        assert inspect(at_0009).get_pk_constraint("schema")["constrained_columns"] == ["name"]
        unique = inspect(at_0009).get_unique_constraints("schema")
        assert [constraint["name"] for constraint in unique] == ["uq_schema_namespace"]
        tables = inspect(at_0009).get_table_names()
        assert "project" not in tables
        assert "api_key_restriction" not in tables

    def test_downgrading_refuses_suites_that_share_a_name(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0009")
        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO project (name) VALUES ('llvm'), ('other'); "
                    "INSERT INTO schema "
                    "(project_id, name, namespace, schema_json, migration_version) "
                    "SELECT id, 'nts', name, "
                    "json_build_object('display_name', 'Shown')::text, 0 FROM project"
                )
            )

        with pytest.raises(RuntimeError, match="several projects have a suite named nts"):
            downgrade_by_hand(empty_engine, "0008")

        assert "project" in inspect(empty_engine).get_table_names()
        # Refused before changing anything.
        assert all("display_name" in stored for stored in stored_schema_json(empty_engine).values())

    def test_downgrading_and_upgrading_again_matches_the_code(self, at_0009: Engine) -> None:
        downgrade_by_hand(at_0009, "0008")

        upgrade_by_hand(at_0009, "head")

        assert_no_pending_revision(at_0009)


def accepts_key_row(engine: Engine, scope: str, restricted: bool) -> bool:
    """Whether `api_key` takes a row of `scope`, restricted or not. Nothing is kept either way.

    The check constraints are tried by inserting rows, because Alembic does not compare them.
    """
    with engine.connect() as connection:
        try:
            connection.execute(
                text(
                    "INSERT INTO api_key (prefix, key_hash, name, scope, restricted) "
                    "VALUES ('ffffffff', :hash, 'k', :scope, :restricted)"
                ),
                {"hash": "f" * 64, "scope": scope, "restricted": restricted},
            )
        except IntegrityError:
            return False
        finally:
            connection.rollback()
        return True


class TestNoReadKeys:
    """0010 deletes the `read` keys, which no key can have any more (I5, D5)."""

    @pytest.fixture
    def at_0009(self, empty_engine: Engine) -> Engine:
        """At 0009, with keys `aaaaaaaa` (`read`), `bbbbbbbb` (`read`, revoked), `cccccccc`
        (`submit`, restricted to project `llvm`) and `dddddddd` (`admin`)."""
        upgrade_by_hand(empty_engine, "0009")
        for prefix, scope in [
            ("aaaaaaaa", "read"),
            ("bbbbbbbb", "read"),
            ("cccccccc", "submit"),
            ("dddddddd", "admin"),
        ]:
            insert_key_row(empty_engine, prefix, scope)
        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE api_key SET is_active = false WHERE prefix = 'bbbbbbbb'; "
                    "UPDATE api_key SET restricted = true WHERE prefix = 'cccccccc'; "
                    "INSERT INTO project (name) VALUES ('llvm'); "
                    "INSERT INTO api_key_restriction (api_key_id, project_id) "
                    "SELECT api_key.id, project.id FROM api_key, project "
                    "WHERE prefix = 'cccccccc'"
                )
            )
        return empty_engine

    def test_deletes_the_read_keys_and_nothing_else(self, at_0009: Engine) -> None:
        upgrade_by_hand(at_0009, "0010")

        with at_0009.connect() as connection:
            rows = connection.execute(text("SELECT prefix, scope, is_active FROM api_key")).all()
        assert {row.prefix: (row.scope, row.is_active) for row in rows} == {
            "cccccccc": ("submit", True),
            "dddddddd": ("admin", True),
        }
        with at_0009.connect() as connection:
            listed = connection.execute(
                text(
                    "SELECT prefix, project.name FROM api_key_restriction "
                    "JOIN api_key ON api_key.id = api_key_id "
                    "JOIN project ON project.id = project_id"
                )
            ).all()
        assert [tuple(row) for row in listed] == [("cccccccc", "llvm")]

    def test_downgrading_accepts_read_keys_again(self, at_0009: Engine) -> None:
        upgrade_by_hand(at_0009, "0010")

        downgrade_by_hand(at_0009, "0009")

        assert accepts_key_row(at_0009, "read", restricted=False)
        assert not accepts_key_row(at_0009, "read", restricted=True)
        assert not accepts_key_row(at_0009, "admin", restricted=True)

    def test_downgrading_and_upgrading_again_matches_the_code(self, at_0009: Engine) -> None:
        upgrade_by_hand(at_0009, "0010")
        downgrade_by_hand(at_0009, "0009")

        upgrade_by_hand(at_0009, "head")

        assert_no_pending_revision(at_0009)
        # As at the head `test_tables.py` checks them on.
        assert not accepts_key_row(at_0009, "read", restricted=False)
        assert accepts_key_row(at_0009, "submit", restricted=True)
        assert not accepts_key_row(at_0009, "admin", restricted=True)


def names_in_order(engine: Engine) -> dict[str, list[str]]:
    """Each project's suites by name, in order, keyed by the project's name, in order."""
    with engine.connect() as connection:
        projects = connection.execute(text("SELECT id, name FROM project ORDER BY position")).all()
        return {
            project.name: list(
                connection.execute(
                    text("SELECT name FROM schema WHERE project_id = :id ORDER BY position"),
                    {"id": project.id},
                ).scalars()
            )
            for project in projects
        }


class TestOrder:
    """0011 puts the projects, and the suites of each project, in an order (D5, D7)."""

    @pytest.fixture
    def at_0010(self, empty_engine: Engine) -> Engine:
        """At 0010, with projects and suites whose labels sort otherwise than their names."""
        upgrade_by_hand(empty_engine, "0010")
        with empty_engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO project (name, display_name) VALUES "
                    "('swift', NULL), ('llvm', 'LLVM'), ('libcxx', 'libc++'), "
                    "('b-same', 'Same'), ('a-same', 'Same'); "
                    "INSERT INTO schema "
                    "(project_id, name, namespace, schema_json, migration_version) "
                    "SELECT project.id, suite, suite, document, 0 "
                    "FROM project JOIN (VALUES "
                    "('llvm', 'nts', '{\"display_name\": \"Test Suite\"}'), "
                    "('llvm', 'zeta', '{\"display_name\": \"alpha\"}'), "
                    "('llvm', 'broken', '{'), "
                    "('llvm', 'beta', '{\"display_name\": null}'), "
                    "('libcxx', 'benchmarks', '[]')"
                    ") AS s(p, suite, document) ON s.p = project.name"
                )
            )
        return empty_engine

    def test_puts_them_in_the_order_of_their_labels(self, at_0010: Engine) -> None:
        upgrade_by_hand(at_0010, "0011")

        # By label, case-insensitively, then by name, as the web UI listed them (AR22). A schema
        # that cannot be read is labelled by its name.
        assert list(names_in_order(at_0010).items()) == [
            ("libcxx", ["benchmarks"]),
            ("llvm", ["zeta", "beta", "broken", "nts"]),
            ("a-same", []),
            ("b-same", []),
            ("swift", []),
        ]
        # D2: the order is something workers cache.
        assert schema_version_of(at_0010) == 1

    def test_changes_nothing_workers_cache_in_an_empty_instance(self, empty_engine: Engine) -> None:
        upgrade_by_hand(empty_engine, "0011")

        assert schema_version_of(empty_engine) == 0

    def test_puts_what_is_created_afterwards_last(self, at_0010: Engine) -> None:
        upgrade_by_hand(at_0010, "0011")
        with at_0010.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO project (name) VALUES ('aaa'); "
                    "INSERT INTO schema "
                    "(project_id, name, namespace, schema_json, migration_version) "
                    "SELECT id, 'aaa', 'aaa', '{}', 0 FROM project WHERE name = 'llvm'"
                )
            )

        order = names_in_order(at_0010)
        assert list(order)[-1] == "aaa"
        assert order["llvm"][-1] == "aaa"

    @pytest.mark.parametrize("table", ["project", "schema"])
    def test_each_position_is_drawn_from_a_sequence_its_column_owns(
        self, empty_engine: Engine, table: str
    ) -> None:
        # Autogenerate compares neither sequences nor server defaults, so
        # `test_leaves_the_schema_and_the_code_in_agreement` cannot catch either going missing.
        upgrade_by_hand(empty_engine, "0011")

        with empty_engine.connect() as connection:
            owned = connection.execute(
                text("SELECT pg_get_serial_sequence(:table, 'position')"), {"table": table}
            ).scalar_one()
        sequence = {"project": project_position_sequence, "schema": schema_position_sequence}
        assert owned == f"public.{sequence[table].name}"
        default = inspect(empty_engine).get_columns(table)
        assert {column["name"]: column["default"] for column in default}["position"] == (
            f"nextval('{sequence[table].name}'::regclass)"
        )

    def test_downgrading_undoes_it(self, at_0010: Engine) -> None:
        upgrade_by_hand(at_0010, "0011")

        downgrade_by_hand(at_0010, "0010")

        assert "position" not in column_names(at_0010, "public", "project")
        assert "position" not in column_names(at_0010, "public", "schema")
        with at_0010.connect() as connection:
            query = text("SELECT relname FROM pg_class WHERE relkind = 'S'")
            remaining = set(connection.execute(query).scalars())
        assert namespace_sequence.name in remaining
        assert project_position_sequence.name not in remaining
        assert schema_position_sequence.name not in remaining

    def test_downgrading_and_upgrading_again_matches_the_code(self, at_0010: Engine) -> None:
        upgrade_by_hand(at_0010, "0011")
        downgrade_by_hand(at_0010, "0010")

        upgrade_by_hand(at_0010, "head")

        assert_no_pending_revision(at_0010)
        assert names_in_order(at_0010)["llvm"] == ["zeta", "beta", "broken", "nts"]


def store_suite_rows(engine: Engine, rows: dict[tuple[str, str], str]) -> None:
    """Store `rows`, schemas by the names of their project and suite, creating the projects."""
    with engine.begin() as connection:
        for project in dict.fromkeys(project for project, _ in rows):
            connection.execute(text("INSERT INTO project (name) VALUES (:name)"), {"name": project})
        for (project, name), schema_json in rows.items():
            connection.execute(
                text(
                    "INSERT INTO schema "
                    "(project_id, name, namespace, schema_json, migration_version) "
                    "SELECT id, :name, :namespace, :schema_json, :version "
                    "FROM project WHERE name = :project"
                ),
                {
                    "project": project,
                    "name": name,
                    "namespace": f"{project}_{name}",
                    "schema_json": schema_json,
                    "version": migrations.head(),
                },
            )


def suite_schemas(engine: Engine) -> dict[tuple[str, str], str]:
    """Each suite's stored schema, keyed by the names of its project and of the suite."""
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT project.name AS project, schema.name, schema_json "
                "FROM schema JOIN project ON project.id = schema.project_id"
            )
        ).all()
    return {(row.project, row.name): row.schema_json for row in rows}


# Schemas stored before 0012, by project and suite: two suites of the same name, in different
# projects, which only their identity tells apart, and rows that 0012 leaves alone.
_BEFORE_DEFAULT_BRANCH = {
    ("llvm", "benchmarks"): compact(without_default_branch(name="benchmarks")),
    ("libcxx", "benchmarks"): compact(
        without_default_branch(name="benchmarks", display_name="Microbenchmarks")
    ),
    ("libcxx", "already"): compact({"name": "already", "default_branch": "main"}),
    ("libcxx", "broken"): "{",
    ("libcxx", "not-an-object"): "[]",
}


class TestSchemaDefaultBranch:
    """0012 gives every stored schema a default branch, unset, to keep stored schemas normalized."""

    @pytest.fixture
    def at_0011(self, empty_engine: Engine) -> Engine:
        upgrade_by_hand(empty_engine, "0011")
        store_suite_rows(empty_engine, _BEFORE_DEFAULT_BRANCH)
        return empty_engine

    def test_adds_it_to_each_suite_and_nothing_else(self, at_0011: Engine) -> None:
        # To the head, so that what is stored is what the latest build writes.
        upgrade_to_head(at_0011)

        stored = suite_schemas(at_0011)
        for key in [("llvm", "benchmarks"), ("libcxx", "benchmarks")]:
            assert json.loads(stored[key]) == {
                **json.loads(_BEFORE_DEFAULT_BRANCH[key]),
                "default_branch": None,
            }
            # What the server itself writes for that schema, if not in the same order (D5).
            assert json.loads(stored[key]) == json.loads(
                normalized_json(SuiteSchema.model_validate_json(stored[key]))
            )
        for key in [("libcxx", "already"), ("libcxx", "broken"), ("libcxx", "not-an-object")]:
            assert stored[key] == _BEFORE_DEFAULT_BRANCH[key]
        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(at_0011) == 1

    def test_applying_it_again_changes_nothing(self, at_0011: Engine) -> None:
        upgrade_by_hand(at_0011, "0012")
        stored = suite_schemas(at_0011)

        # Recorded as not applied, so that the revision runs again on what it wrote.
        stamp(at_0011, "0011")
        upgrade_by_hand(at_0011, "0012")

        assert suite_schemas(at_0011) == stored
        assert schema_version_of(at_0011) == 1

    def test_downgrading_removes_it_whatever_it_holds(self, at_0011: Engine) -> None:
        upgrade_by_hand(at_0011, "0012")

        downgrade_by_hand(at_0011, "0011")

        stored = suite_schemas(at_0011)
        assert stored == {
            **_BEFORE_DEFAULT_BRANCH,
            ("libcxx", "already"): compact({"name": "already"}),
        }
        # Once on the way up, and once on the way down.
        assert schema_version_of(at_0011) == 2


# Schemas stored before 0013, by project and suite: two suites of the same name, in different
# projects, which only their identity tells apart, with a metric of each type, and rows that 0013
# leaves alone.
_BEFORE_DETERMINISTIC = {
    ("llvm", "sizes"): compact(
        without_deterministic(
            name="sizes",
            metrics=[
                {"name": "code_size", "type": "integer"},
                {"name": "compile_time", "type": "real", "dashboard": True},
                {"name": "hash", "type": "text"},
                {"name": "finished_at", "type": "datetime"},
            ],
        )
    ),
    ("libcxx", "sizes"): compact(
        without_deterministic(name="sizes", metrics=[{"name": "text_size", "type": "integer"}])
    ),
    ("libcxx", "already"): compact(
        {"name": "already", "metrics": [{"name": "m", "type": "real", "deterministic": True}]}
    ),
    ("libcxx", "no-metrics"): compact({"name": "no-metrics"}),
    ("libcxx", "mixed"): compact({"name": "mixed", "metrics": ["x", {"name": "m"}]}),
    ("libcxx", "broken"): "{",
    ("libcxx", "not-an-object"): "[]",
}


class TestMetricDeterministic:
    """0013 gives every stored metric `deterministic`, unset, to keep stored schemas normalized."""

    @pytest.fixture
    def at_0012(self, empty_engine: Engine) -> Engine:
        upgrade_by_hand(empty_engine, "0012")
        store_suite_rows(empty_engine, _BEFORE_DETERMINISTIC)
        return empty_engine

    def test_adds_it_to_each_metric_and_nothing_else(self, at_0012: Engine) -> None:
        # To the head, so that what is stored is what the latest build writes.
        upgrade_to_head(at_0012)

        stored = suite_schemas(at_0012)
        for key in [("llvm", "sizes"), ("libcxx", "sizes")]:
            assert stored[key] == compact(
                with_deterministic(json.loads(_BEFORE_DETERMINISTIC[key]))
            )
            # What the server itself writes for that schema, if not in the same order (D5).
            assert json.loads(stored[key]) == json.loads(
                normalized_json(SuiteSchema.model_validate_json(stored[key]))
            )
        # Entry by entry: a metric that is not an object is left as it is.
        assert stored[("libcxx", "mixed")] == compact(
            {"name": "mixed", "metrics": ["x", {"name": "m", "deterministic": False}]}
        )
        for key in [
            ("libcxx", "already"),
            ("libcxx", "no-metrics"),
            ("libcxx", "broken"),
            ("libcxx", "not-an-object"),
        ]:
            assert stored[key] == _BEFORE_DETERMINISTIC[key]
        # D2: like any other change to a stored schema, however many rows it rewrites.
        assert schema_version_of(at_0012) == 1

    def test_applying_it_again_changes_nothing(self, at_0012: Engine) -> None:
        upgrade_by_hand(at_0012, "0013")
        stored = suite_schemas(at_0012)

        # Recorded as not applied, so that the revision runs again on what it wrote.
        stamp(at_0012, "0012")
        upgrade_by_hand(at_0012, "0013")

        assert suite_schemas(at_0012) == stored
        assert schema_version_of(at_0012) == 1

    def test_downgrading_removes_it_whatever_it_holds(self, at_0012: Engine) -> None:
        upgrade_by_hand(at_0012, "0013")

        downgrade_by_hand(at_0012, "0012")

        stored = suite_schemas(at_0012)
        assert stored == {
            **_BEFORE_DETERMINISTIC,
            ("libcxx", "already"): compact(
                {"name": "already", "metrics": [{"name": "m", "type": "real"}]}
            ),
        }
        # Once on the way up, and once on the way down.
        assert schema_version_of(at_0012) == 2


class TestConcurrentUpgrade:
    def test_waits_for_whoever_holds_the_migration_lock(
        self, empty_engine: Engine, empty_database_url: str
    ) -> None:
        """Two processes migrating the same database must not run the same DDL at once (D6).

        This happens, for example, when two servers start against the same database, or when an
        operator runs `server migrate` while a server starts. Rather than racing two migrations and
        hoping the timing works out, this test holds the lock itself and checks that a migration
        doesn't start until the lock is released.
        """
        finished = threading.Event()
        failure: list[BaseException] = []

        def migrate_in_background() -> None:
            try:
                upgrade_to_head(empty_engine)
            except BaseException as error:
                failure.append(error)
            finally:
                finished.set()

        # From the URL, not from `str(engine.url)`, which renders the password as `***`.
        blocker = create_engine(empty_database_url)
        try:
            with blocker.connect() as held:
                lock = held.execution_options(isolation_level="AUTOCOMMIT")
                lock.execute(text("SELECT pg_advisory_lock(:key)"), {"key": MIGRATION_LOCK_KEY})

                thread = threading.Thread(target=migrate_in_background)
                thread.start()
                try:
                    assert not finished.wait(timeout=1.0), (
                        "the migration ran while another process held the lock"
                    )
                finally:
                    lock.execute(
                        text("SELECT pg_advisory_unlock(:key)"), {"key": MIGRATION_LOCK_KEY}
                    )

                assert finished.wait(timeout=60), "the migration never completed"
                thread.join(timeout=60)
        finally:
            blocker.dispose()

        assert not failure, f"the migration failed once unblocked: {failure}"
        with empty_engine.connect() as connection:
            assert current_revision(connection) == head_revision()


def test_a_fresh_database_reports_no_revision(empty_engine: Engine) -> None:
    with empty_engine.connect() as connection:
        assert current_revision(connection) is None


def test_the_build_carries_a_head_revision() -> None:
    # Guards against the migrations directory going missing from a wheel or an image: the
    # packaging is easy to get wrong and the symptom would otherwise be a server that starts and
    # then fails every request.
    assert head_revision() is not None


def test_a_connection_is_left_usable_afterwards(empty_engine: Engine) -> None:
    # The advisory lock is held on one connection for all the transactions and released at the
    # end. A leaked connection or lock would only show up much later, as pool exhaustion or a hang.
    upgrade_to_head(empty_engine)

    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT 1")).scalar_one() == 1
