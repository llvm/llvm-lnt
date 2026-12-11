"""A suite's own tables (D5), as PostgreSQL actually ends up holding them.

Introspection rather than assertions about the SQLAlchemy objects: the objects are what this code
builds, and what matters is what reached the database. That is also the only way to check the two
things D5 leaves implicit -- that a composed constraint name survives the 63-byte identifier limit,
and that the cascades behave the way the delete endpoints depend on.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import Connection, Engine, Table, func, insert, inspect, select, text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from conftest import PROFILE_COLUMNS, recent
from introspection import (
    assert_names_survived,
    columns_of,
    indexes_of,
    sql_type_of,
    stored_names,
)
from lnt_v5.suites import tables as suite_tables
from lnt_v5.suites.schema import CommitField, Entry, MachineField, Metric, SuiteSchema
from lnt_v5.suites.states import RegressionState
from lnt_v5.suites.tables import (
    COMMIT_BRANCH_ORDINAL_CONSTRAINT,
    COMMIT_VALUE_CONSTRAINT,
    MACHINE_NAME_CONSTRAINT,
    REGRESSION_COMMIT_CONSTRAINT,
    REGRESSION_INDICATOR_CONSTRAINT,
    REGRESSION_INDICATOR_MACHINE_CONSTRAINT,
    REGRESSION_INDICATOR_METRIC_CONSTRAINT,
    REGRESSION_INDICATOR_REGRESSION_CONSTRAINT,
    REGRESSION_UUID_CONSTRAINT,
    RUN_COMMIT_CONSTRAINT,
    RUN_MACHINE_CONSTRAINT,
    RUN_UUID_CONSTRAINT,
    SuiteTables,
)
from lnt_v5.tables import metadata as global_metadata

# The tables D5 gives every suite.
SUITE_TABLES = frozenset(
    {
        "commit",
        "machine",
        "metric",
        "run",
        "test",
        "sample",
        "test_coverage",
        "regression",
        "regression_indicator",
        "profile",
        "profile_function",
        "run_summary",
    }
)

# A schema exercising all three lists and every attribute type (D3).
FULL: dict[str, Any] = {
    "metrics": [
        {"name": "execution_time", "type": "real"},
        {"name": "compile_status", "type": "integer"},
        {"name": "build_id", "type": "text"},
        {"name": "measured_at", "type": "datetime"},
    ],
    "commit_fields": [
        {"name": "git_sha", "type": "text", "searchable": True, "display": True},
        {"name": "commit_timestamp", "type": "datetime"},
    ],
    "machine_fields": [
        {"name": "hardware", "type": "text", "searchable": True},
        {"name": "core_count", "type": "integer"},
    ],
}


@pytest.fixture
def make_suite(db_engine: Engine) -> Iterator[Callable[..., SuiteTables]]:
    """Create a suite in the test database, and drop its namespace afterwards.

    Teardown issues its own SQL rather than calling `drop`, so that a broken `drop` fails the test
    that covers it instead of leaking a namespace into every test that follows.
    """
    created: list[str] = []

    def make(name: str = "nts", **overrides: Any) -> SuiteTables:
        schema = SuiteSchema.model_validate({"name": name} | overrides)
        with db_engine.begin() as connection:
            # In a namespace named after the suite, which the server would not choose (D5), but
            # which keeps it plain whose tables a test reads back.
            built = suite_tables.create(connection, schema, name)
        created.append(name)
        return built

    yield make

    for name in created:
        with db_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA IF EXISTS "{name}" CASCADE'))


def seed(connection: Connection, tables: SuiteTables) -> dict[str, int]:
    """One row in each table, wired together, for the cascade and constraint tests.

    Returns only the ids a test can address something by. The profile and indicator rows exist for
    the cascade counts, which never need to name them.
    """
    machine = connection.execute(
        insert(tables.machine).values(name="linux-x86_64").returning(tables.machine.c.id)
    ).scalar_one()
    commit = connection.execute(
        insert(tables.commit).values(commit="abc123", ordinal=1).returning(tables.commit.c.id)
    ).scalar_one()
    test = connection.execute(
        insert(tables.test).values(name="suite/benchmark").returning(tables.test.c.id)
    ).scalar_one()
    # A suite declaring the metric already holds its row (D5); one declaring none does not.
    metric = (
        connection.execute(
            select(tables.metric.c.id).where(tables.metric.c.name == "execution_time")
        ).scalar_one_or_none()
        or connection.execute(
            insert(tables.metric).values(name="execution_time").returning(tables.metric.c.id)
        ).scalar_one()
    )
    run = connection.execute(
        insert(tables.run)
        .values(uuid="11111111-1111-4111-8111-111111111111", machine_id=machine, commit_id=commit)
        .returning(tables.run.c.id)
    ).scalar_one()
    connection.execute(insert(tables.sample).values(run_id=run, test_id=test, repetition=0))
    connection.execute(insert(tables.test_coverage).values(machine_id=machine, test_id=test))
    regression = connection.execute(
        insert(tables.regression)
        .values(
            uuid="33333333-3333-4333-8333-333333333333",
            state=RegressionState.DETECTED,
            commit_id=commit,
        )
        .returning(tables.regression.c.id)
    ).scalar_one()
    profile = connection.execute(
        insert(tables.profile)
        .values(
            uuid="22222222-2222-4222-8222-222222222222",
            run_id=run,
            test_id=test,
            disassembly_format="raw",
            counters={"cycles": 2**63 - 1},
        )
        .returning(tables.profile.c.id)
    ).scalar_one()
    connection.execute(
        insert(tables.profile_function).values(
            profile_id=profile,
            name="main",
            counters={"cycles": 1.5},
            length=1,
            instructions=b"instructions",
        )
    )
    connection.execute(
        insert(tables.regression_indicator).values(
            uuid="44444444-4444-4444-8444-444444444444",
            regression_id=regression,
            machine_id=machine,
            test_id=test,
            metric_id=metric,
        )
    )
    connection.execute(
        insert(tables.run_summary).values(run_id=run, metric_id=metric, geomean_median=1.0)
    )
    return {
        "machine": machine,
        "commit": commit,
        "test": test,
        "metric": metric,
        "run": run,
        "regression": regression,
        "profile": profile,
    }


def count(connection: Connection, table: Table) -> int:
    return connection.execute(select(func.count()).select_from(table)).scalar_one()


class TestCreate:
    def test_puts_every_table_in_a_namespace_named_after_the_suite(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        make_suite("nts")

        inspector = inspect(db_engine)
        assert "nts" in inspector.get_schema_names()
        assert set(inspector.get_table_names(schema="nts")) == SUITE_TABLES

    def test_leaves_the_global_tables_where_they_are(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5 keeps the global tables in the default namespace; creating a suite must not touch
        # them, and must not put a second copy of anything beside them.
        make_suite("nts")

        public = set(inspect(db_engine).get_table_names(schema="public"))
        assert {table.name for table in global_metadata.sorted_tables} <= public
        assert public.isdisjoint(SUITE_TABLES)

    def test_two_suites_coexist_with_schemas_of_their_own(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        make_suite("nts", metrics=[{"name": "execution_time", "type": "real"}])
        make_suite("compile", metrics=[{"name": "size", "type": "integer"}])

        inspector = inspect(db_engine)
        assert "execution_time" in columns_of(inspector, "nts", "sample")
        assert "execution_time" not in columns_of(inspector, "compile", "sample")
        assert "size" in columns_of(inspector, "compile", "sample")

    def test_refuses_a_namespace_that_already_exists(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # Rather than mixing two suites' tables, or a suite's with anything else (D5).
        make_suite("nts")

        with pytest.raises(ProgrammingError):
            make_suite("nts")


class TestDrop:
    def test_removes_the_namespace_and_everything_in_it(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts", **FULL)
        with db_engine.begin() as connection:
            seed(connection, tables)

        with db_engine.begin() as connection:
            suite_tables.drop(connection, "nts")

        assert "nts" not in inspect(db_engine).get_schema_names()


class TestBuiltInColumns:
    @pytest.mark.parametrize(
        ("table", "expected"),
        [
            # D5's column list for each table, in order, with FULL's dynamic columns
            # appended where the table takes them -- so this also pins that a schema's entries come
            # after the built-ins rather than interleaved with them.
            (
                "commit",
                [
                    "id",
                    "commit",
                    "ordinal",
                    "tag",
                    "branch",
                    "first_seen_at",
                    "delete_after_inactive_days",
                    "git_sha",
                    "commit_timestamp",
                ],
            ),
            (
                "machine",
                [
                    "id",
                    "name",
                    "tracked",
                    "display_name",
                    "first_seen_at",
                    "delete_after_inactive_days",
                    "hardware",
                    "core_count",
                ],
            ),
            ("metric", ["id", "name"]),
            (
                "run",
                [
                    "id",
                    "uuid",
                    "machine_id",
                    "commit_id",
                    "submitted_at",
                    "measured_at",
                    "run_parameters",
                    "independent_samples",
                ],
            ),
            ("test", ["id", "name"]),
            (
                "sample",
                [
                    "run_id",
                    "test_id",
                    "repetition",
                    "execution_time",
                    "compile_status",
                    "build_id",
                    "measured_at",
                ],
            ),
            (
                "test_coverage",
                [
                    "machine_id",
                    "test_id",
                    "execution_time",
                    "compile_status",
                    "build_id",
                    "measured_at",
                ],
            ),
            (
                "regression",
                ["id", "uuid", "title", "bug", "notes", "state", "commit_id", "created_at"],
            ),
            (
                "regression_indicator",
                ["id", "uuid", "regression_id", "machine_id", "test_id", "metric_id"],
            ),
            (
                "profile",
                ["id", "uuid", "run_id", "test_id", "created_at", "disassembly_format", "counters"],
            ),
            ("profile_function", ["profile_id", "name", "counters", "length", "instructions"]),
            (
                "run_summary",
                [
                    "run_id",
                    "metric_id",
                    "geomean_median",
                    "geomean_mean",
                    "geomean_min",
                    "geomean_max",
                ],
            ),
        ],
    )
    def test_each_table_carries_the_specified_columns(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        table: str,
        expected: list[str],
    ) -> None:
        make_suite("nts", **FULL)

        assert list(columns_of(inspect(db_engine), "nts", table)) == expected

    @pytest.mark.parametrize(
        ("table", "column", "nullable"),
        [
            ("commit", "commit", False),
            # D1: an ordinal is optional, and NULL means unordered.
            ("commit", "ordinal", True),
            ("commit", "tag", True),
            ("commit", "branch", True),
            # D5: the server always records when it first saw an entity, whereas deleting one after
            # inactivity is something only some entities ask for (O10).
            ("commit", "first_seen_at", False),
            ("commit", "delete_after_inactive_days", True),
            ("machine", "name", False),
            ("machine", "tracked", False),
            ("machine", "display_name", True),
            ("machine", "first_seen_at", False),
            ("machine", "delete_after_inactive_days", True),
            # O1: every run has a commit, and the submission cannot supply the timestamp. D5: a run
            # always has a measurement time, which defaults to its submission time.
            ("run", "commit_id", False),
            ("run", "submitted_at", False),
            ("run", "measured_at", False),
            # D5: a regression need not name a commit, but must have a state, and the server always
            # records when it was created.
            ("regression", "commit_id", True),
            ("regression", "state", False),
            ("regression", "created_at", False),
            ("profile", "disassembly_format", False),
            ("profile", "counters", False),
            ("profile_function", "counters", False),
            ("profile_function", "length", False),
            ("profile_function", "instructions", False),
            # D5: a flag is never unknown, and a metric's flag is one whatever the metric's own
            # type -- FULL's `build_id` is text.
            ("test_coverage", "build_id", False),
        ],
    )
    def test_each_built_in_column_is_nullable_where_specified(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        table: str,
        column: str,
        nullable: bool,
    ) -> None:
        make_suite("nts", **FULL)

        assert columns_of(inspect(db_engine), "nts", table)[column]["nullable"] is nullable

    def test_a_machine_is_tracked_unless_told_otherwise(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # O1: `tracked` defaults to true when a submission omits it.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            connection.execute(insert(tables.machine).values(name="m"))
            assert connection.execute(select(tables.machine.c.tracked)).scalar_one() is True

    def test_a_run_without_parameters_stores_an_empty_object(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # The Run object reports `{}` when the submission supplied none (E4).
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            seed(connection, tables)
            assert connection.execute(select(tables.run.c.run_parameters)).scalar_one() == {}

    def test_a_profile_round_trips(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # The top-level counters are integers as wide as D3's, which JSONB holds exactly.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            seed(connection, tables)
            assert connection.execute(select(tables.profile.c.counters)).scalar_one() == {
                "cycles": 2**63 - 1
            }
            function = connection.execute(
                select(tables.profile_function.c.counters, tables.profile_function.c.instructions)
            ).one()
            assert tuple(function) == ({"cycles": 1.5}, b"instructions")

    @pytest.mark.parametrize(
        ("table", "column"),
        [("run", "submitted_at"), ("run", "measured_at"), ("profile", "created_at")],
    )
    def test_every_timestamp_is_timezone_aware(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables], table: str, column: str
    ) -> None:
        # D5's convention for every timestamp column in the instance. A naive column would be read
        # back in whatever zone the session happens to be in, and I4 serializes these with a `Z`.
        make_suite("nts")

        assert sql_type_of(db_engine, "nts", table, column) == "TIMESTAMP WITH TIME ZONE"


class TestDynamicColumns:
    @pytest.mark.parametrize(
        ("attribute", "sql_type"),
        [
            # D3's type table, which is the contract a schema author reads.
            ("real", "DOUBLE PRECISION"),
            ("integer", "BIGINT"),
            ("text", "TEXT"),
            ("datetime", "TIMESTAMP WITH TIME ZONE"),
        ],
    )
    def test_each_declared_type_becomes_its_column_type(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        attribute: str,
        sql_type: str,
    ) -> None:
        make_suite("nts", metrics=[{"name": "measurement", "type": attribute}])

        assert sql_type_of(db_engine, "nts", "sample", "measurement") == sql_type

    @pytest.mark.parametrize(
        ("list_name", "table"),
        [("metrics", "sample"), ("commit_fields", "commit"), ("machine_fields", "machine")],
    )
    def test_are_always_nullable(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        list_name: str,
        table: str,
    ) -> None:
        # D2: adding an entry leaves existing rows with no value for it, and O2 lets a submission
        # send any subset of a record's metadata.
        make_suite("nts", **{list_name: [{"name": "added", "type": "text"}]})

        assert columns_of(inspect(db_engine), "nts", table)["added"]["nullable"] is True

    def test_a_name_that_is_a_reserved_word_works_end_to_end(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # The name rule admits PostgreSQL's reserved words (see schema.py), so every identifier is
        # quoted. Unquoted, the CREATE TABLE below is a syntax error.
        tables = make_suite(
            "nts",
            metrics=[{"name": "order", "type": "integer"}],
            machine_fields=[{"name": "user", "type": "text"}],
        )

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            connection.execute(
                tables.sample.update()
                .where(tables.sample.c.run_id == rows["run"])
                .values({"order": 7})
            )
            assert connection.execute(select(tables.sample.c["order"])).scalar_one() == 7


class TestNamingConvention:
    def test_every_composed_name_reaches_the_database_intact(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        """The check `tables.py` says per-suite tables owe (D4).

        PostgreSQL truncates an identifier over 63 bytes with a warning rather than an error, so a
        name that overflows is not the name a violation is reported under -- attribution (O8)
        would read a name and silently never match.
        """
        tables = make_suite("nts", **FULL)

        assert_names_survived(inspect(db_engine), tables.metadata, schema="nts")

    def test_two_suites_carry_identical_names(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # What lets O8's violation attribution write a constraint name out rather than compose it
        # per suite: the convention names a constraint after its table and columns, neither of
        # which mentions the suite.
        make_suite("nts", **FULL)
        make_suite("compile", **FULL)

        inspector = inspect(db_engine)

        assert stored_names(inspector, schema="nts") == stored_names(inspector, schema="compile")

    def test_the_written_out_machine_name_constraint_is_the_one_postgres_holds(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # `tables.MACHINE_NAME_CONSTRAINT` is written out so that the machine endpoints can tell a
        # repeated name (409 `duplicate`) from any other integrity failure. A convention change
        # must fail here rather than silently turn that 409 into a 500.
        make_suite("nts")

        assert MACHINE_NAME_CONSTRAINT in stored_names(inspect(db_engine), schema="nts")["machine"]

    @pytest.mark.parametrize(
        ("table", "constraint"),
        [
            # Each of these is written out so that an endpoint can attribute a violation to it and
            # answer the specific 409 I4 gives it: `duplicate` or `conflict`.
            ("commit", COMMIT_VALUE_CONSTRAINT),
            ("commit", COMMIT_BRANCH_ORDINAL_CONSTRAINT),
            ("run", RUN_UUID_CONSTRAINT),
            ("run", RUN_MACHINE_CONSTRAINT),
            ("run", RUN_COMMIT_CONSTRAINT),
            ("regression", REGRESSION_UUID_CONSTRAINT),
            ("regression", REGRESSION_COMMIT_CONSTRAINT),
            ("regression_indicator", REGRESSION_INDICATOR_CONSTRAINT),
            ("regression_indicator", REGRESSION_INDICATOR_METRIC_CONSTRAINT),
            ("regression_indicator", REGRESSION_INDICATOR_MACHINE_CONSTRAINT),
            ("regression_indicator", REGRESSION_INDICATOR_REGRESSION_CONSTRAINT),
        ],
    )
    def test_the_other_written_out_constraints_are_the_ones_postgres_holds(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        table: str,
        constraint: str,
    ) -> None:
        make_suite("nts")

        assert constraint in stored_names(inspect(db_engine), schema="nts")[table]


class TestReservedColumns:
    @pytest.mark.parametrize("entry", [Metric, CommitField, MachineField])
    def test_each_entry_class_reserves_exactly_its_table_s_built_ins(
        self, entry: type[Entry]
    ) -> None:
        """The two statements of "these are the built-in columns" must agree.

        `schema.py` names them as a literal per entry class, and `build()` creates them. It cannot
        derive one from the other -- `tables.py` imports `schema.py`, not the reverse -- so nothing
        but this catches a built-in column added to `build()` without being reserved. The failure it
        prevents is quiet: `Table()` would let a schema's dynamic, nullable column replace the
        built-in one outright.

        A suite with no entries, so every column present is a built-in.
        """
        bare = suite_tables.build(SuiteSchema.model_validate({"name": "nts"}), "nts")

        for table, reserved in entry.RESERVED_COLUMNS.items():
            assert set(getattr(bare, table).c.keys()) == reserved, table


class TestIndexes:
    def test_tag_is_indexed_only_where_it_is_set(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5 makes this index partial: only a handful of commits carry a tag, so an index over the
        # nulls would be most of the table for no lookups.
        make_suite("nts")

        tag = indexes_of(inspect(db_engine), "nts", "commit")["ix_commit_tag"]

        assert tag["column_names"] == ["tag"]
        assert tag.get("dialect_options", {}).get("postgresql_where") is not None

    def test_ordinals_are_unique_per_branch_among_the_commits_that_have_one(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # O6: unique within a branch, a null branch counting as one, and only over the commits with
        # an ordinal, which the ordinal also has a plain index of its own for (D5).
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "commit")
        unique = indexes[COMMIT_BRANCH_ORDINAL_CONSTRAINT]
        options = unique.get("dialect_options", {})

        assert unique["column_names"] == ["branch", "ordinal"]
        assert unique["unique"]
        assert options.get("postgresql_nulls_not_distinct")
        assert options.get("postgresql_where") is not None
        assert indexes["ix_commit_ordinal"]["column_names"] == ["ordinal"]
        assert not indexes["ix_commit_ordinal"]["unique"]

    def test_the_inactivity_setting_of_commits_is_indexed_only_where_it_is_set(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: O10 finds the few commits that have the setting without scanning the table.
        make_suite("nts")

        index = indexes_of(inspect(db_engine), "nts", "commit")[
            "ix_commit_delete_after_inactive_days"
        ]

        assert index["column_names"] == ["delete_after_inactive_days"]
        assert index.get("dialect_options", {}).get("postgresql_where") is not None

    def test_sample_is_keyed_by_run_and_indexed_by_test(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: the key leads with the run, which is how a run's samples are reached, and the index
        # leads with the test. No other index.
        make_suite("nts")

        inspector = inspect(db_engine)
        key = inspector.get_pk_constraint("sample", schema="nts")
        indexes = indexes_of(inspector, "nts", "sample")

        assert key["constrained_columns"] == ["run_id", "test_id", "repetition"]
        assert {name: index["column_names"] for name, index in indexes.items()} == {
            "ix_sample_test_id_run_id": ["test_id", "run_id"]
        }

    def test_run_is_indexed_by_machine_and_measurement_time(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: keeps both `?machine=...&sort=-measured_at` and the derived `last_run_at` to a bounded
        # index scan rather than a scan of the run table.
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "run")

        assert indexes["ix_run_machine_id_measured_at"]["column_names"] == [
            "machine_id",
            "measured_at",
        ]

    def test_run_is_indexed_by_machine_and_submission_time(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: O10 probes whether a machine has had a run submitted since a given time.
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "run")

        assert indexes["ix_run_machine_id_submitted_at"]["column_names"] == [
            "machine_id",
            "submitted_at",
        ]

    def test_run_is_indexed_by_each_timestamp_alone_as_well(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: the suite-wide `GET /runs?sort=-submitted_at` and `?sort=-measured_at` name no
        # machine. `id` is in each because the cursor orders by the timestamp, then `id`.
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "run")

        assert indexes["ix_run_submitted_at_id"]["column_names"] == ["submitted_at", "id"]
        assert indexes["ix_run_measured_at_id"]["column_names"] == ["measured_at", "id"]

    def test_regression_is_indexed_by_creation_time(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: `GET /regressions?sort=-created_at`, whose cursor orders by `(created_at, id)`.
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "regression")

        assert indexes["ix_regression_created_at_id"]["column_names"] == ["created_at", "id"]

    def test_regression_indicator_is_indexed_by_machine_test_and_metric(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: the indicator lookup across regressions narrows by machine and test and pages in this
        # order, which the unique constraint cannot serve since it leads with `regression_id`; and
        # deleting a machine cascades to its indicators, which PostgreSQL does not index on its own.
        make_suite("nts")

        indexes = indexes_of(inspect(db_engine), "nts", "regression_indicator")

        assert indexes["ix_regression_indicator_machine_id_test_id_metric_id_id"][
            "column_names"
        ] == ["machine_id", "test_id", "metric_id", "id"]


class TestUniqueness:
    def test_a_commit_string_names_one_commit(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(insert(tables.commit).values(commit="abc123"))

    def test_an_ordinal_is_held_by_one_commit(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # O6: a regular, non-deferred constraint. A write that would give two commits the same
        # ordinal is rejected, which the API reports as `conflict` (I4).
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(insert(tables.commit).values(commit="def456", ordinal=1))

    def test_many_commits_may_be_unordered(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D1's second tier: NULL means unordered, and NULLs do not collide under a unique
        # constraint. Throwaway A/B commits rely on this.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            connection.execute(insert(tables.commit).values(commit="one"))
            connection.execute(insert(tables.commit).values(commit="two"))

            assert count(connection, tables.commit) == 2

    def test_a_run_uuid_names_one_run(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # O1: a repeated UUID is a 409, which is why attribution has to tell this constraint from
        # the ordinal one.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(
                    insert(tables.run).values(
                        uuid="11111111-1111-4111-8111-111111111111",
                        machine_id=rows["machine"],
                        commit_id=rows["commit"],
                    )
                )

    def test_a_run_and_test_have_at_most_one_profile(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(
                    insert(tables.profile).values(
                        uuid="55555555-5555-4555-8555-555555555555",
                        run_id=rows["run"],
                        test_id=rows["test"],
                        **PROFILE_COLUMNS,
                    )
                )

    def test_an_indicator_names_one_machine_test_and_metric_per_regression(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # What makes a repeated indicator silently ignored rather than a duplicate row (E8).
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(
                    insert(tables.regression_indicator).values(
                        uuid="66666666-6666-4666-8666-666666666666",
                        regression_id=rows["regression"],
                        machine_id=rows["machine"],
                        test_id=rows["test"],
                        metric_id=rows["metric"],
                    )
                )

    def test_many_runs_may_share_a_machine_and_commit(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # endpoints.md: v5 always creates a new run, and multiple runs per machine+commit are
        # allowed. Nothing may constrain the pair.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            connection.execute(
                insert(tables.run).values(
                    uuid="77777777-7777-4777-8777-777777777777",
                    machine_id=rows["machine"],
                    commit_id=rows["commit"],
                )
            )

            assert count(connection, tables.run) == 2


class TestRegressionState:
    @pytest.mark.parametrize("state", list(RegressionState))
    def test_accepts_every_state(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables], state: RegressionState
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            connection.execute(
                insert(tables.regression).values(
                    uuid=f"00000000-0000-4000-8000-00000000000{state.value}", state=state
                )
            )

    @pytest.mark.parametrize("state", [-1, 5, 99])
    def test_rejects_a_state_outside_that_set(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables], state: int
    ) -> None:
        # Cheap insurance against a bug writing a regression no `?state=` filter can find.
        tables = make_suite("nts")

        with db_engine.begin() as connection, pytest.raises(IntegrityError):
            connection.execute(
                insert(tables.regression).values(
                    uuid="88888888-8888-4888-8888-888888888888", state=state
                )
            )

    def test_the_stored_values_are_the_specified_ones(self) -> None:
        assert [(state.value, state.name.lower()) for state in RegressionState] == [
            (0, "detected"),
            (1, "confirmed"),
            (2, "not_to_be_fixed"),
            (3, "fixed"),
            (4, "false_positive"),
        ]


class TestInactivityColumns:
    @pytest.mark.parametrize("table", ["machine", "commit"])
    @pytest.mark.parametrize("days", [1, 36500, None])
    def test_accepts_the_specified_range(
        self,
        db_engine: Engine,
        make_suite: Callable[..., SuiteTables],
        table: str,
        days: int | None,
    ) -> None:
        tables = make_suite("nts")
        identity = "name" if table == "machine" else "commit"

        with db_engine.begin() as connection:
            connection.execute(
                insert(getattr(tables, table)).values(
                    {identity: "x", "delete_after_inactive_days": days}
                )
            )

    @pytest.mark.parametrize("table", ["machine", "commit"])
    @pytest.mark.parametrize("days", [0, -1, 36501])
    def test_rejects_anything_outside_it(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables], table: str, days: int
    ) -> None:
        tables = make_suite("nts")
        identity = "name" if table == "machine" else "commit"

        with db_engine.begin() as connection, pytest.raises(IntegrityError):
            connection.execute(
                insert(getattr(tables, table)).values(
                    {identity: "x", "delete_after_inactive_days": days}
                )
            )

    @pytest.mark.parametrize("table", ["machine", "commit"])
    def test_records_when_the_entity_was_first_seen(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables], table: str
    ) -> None:
        tables = make_suite("nts")
        identity = "name" if table == "machine" else "commit"

        with db_engine.begin() as connection:
            connection.execute(insert(getattr(tables, table)).values({identity: "x"}))
            first_seen_at = connection.execute(
                select(getattr(tables, table).c.first_seen_at)
            ).scalar_one()

        assert recent(first_seen_at)


class TestCascades:
    def test_deleting_a_commit_takes_its_runs_and_keeps_its_regressions(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D1 and D5.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)

            connection.execute(tables.commit.delete().where(tables.commit.c.id == rows["commit"]))

            assert count(connection, tables.run) == 0
            assert count(connection, tables.sample) == 0
            assert count(connection, tables.profile) == 0
            assert count(connection, tables.profile_function) == 0
            assert count(connection, tables.run_summary) == 0
            # D5: the regression attributed to the commit stays, with its indicators, and only its
            # commit is cleared.
            assert connection.execute(select(tables.regression.c.commit_id)).scalars().all() == [
                None
            ]
            assert count(connection, tables.regression_indicator) == 1

    def test_deleting_a_machine_takes_its_runs_and_indicators(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)

            connection.execute(
                tables.machine.delete().where(tables.machine.c.id == rows["machine"])
            )

            assert count(connection, tables.run) == 0
            assert count(connection, tables.sample) == 0
            assert count(connection, tables.profile) == 0
            assert count(connection, tables.profile_function) == 0
            assert count(connection, tables.run_summary) == 0
            assert count(connection, tables.regression_indicator) == 0
            assert count(connection, tables.test_coverage) == 0

    def test_deleting_a_machine_leaves_the_regression_itself(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: a regression left with no indicators keeps its title, bug, notes and commit. An
        # empty indicator set is a legal state.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)

            connection.execute(
                tables.machine.delete().where(tables.machine.c.id == rows["machine"])
            )

            assert count(connection, tables.regression) == 1

    def test_deleting_a_run_takes_its_samples_profiles_and_summaries(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)

            connection.execute(tables.run.delete().where(tables.run.c.id == rows["run"]))

            assert count(connection, tables.sample) == 0
            assert count(connection, tables.profile) == 0
            assert count(connection, tables.profile_function) == 0
            assert count(connection, tables.run_summary) == 0
            assert count(connection, tables.machine) == 1

    def test_removing_a_metric_takes_its_indicators_and_run_summaries(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D2: removing a metric destroys everything stored for it.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            seed(connection, tables)

            suite_tables.remove_metrics(connection, tables.metric, ["execution_time"])

            assert count(connection, tables.regression_indicator) == 0
            assert count(connection, tables.run_summary) == 0
            assert count(connection, tables.run) == 1

    def test_deleting_a_regression_takes_its_indicators(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)

            connection.execute(
                tables.regression.delete().where(tables.regression.c.id == rows["regression"])
            )

            assert count(connection, tables.regression_indicator) == 0
            assert count(connection, tables.machine) == 1

    def test_a_test_in_use_cannot_be_deleted(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # Nothing deletes a test -- the Tests endpoint is read-only and tests are created
        # implicitly by submission -- so refusing is the safe answer rather than cascading away
        # every sample that mentions it.
        tables = make_suite("nts")

        with db_engine.begin() as connection:
            rows = seed(connection, tables)
            with pytest.raises(IntegrityError):
                connection.execute(tables.test.delete().where(tables.test.c.id == rows["test"]))


class TestEvolution:
    def test_a_column_can_be_added_to_a_populated_table(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D2: adding an entry leaves existing rows with no value for it.
        make_suite("nts")
        grown = suite_tables.build(
            SuiteSchema.model_validate(
                {"name": "nts", "machine_fields": [{"name": "hardware", "type": "text"}]}
            ),
            "nts",
        )

        with db_engine.begin() as connection:
            connection.execute(insert(grown.machine).values(name="before"))

            suite_tables.add_column(connection, grown.machine.c.hardware)

            assert connection.execute(select(grown.machine.c.hardware)).scalar_one() is None
            connection.execute(insert(grown.machine).values(name="after", hardware="arm64"))

    def test_a_column_can_be_added_for_every_type(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # That `add_column` reaches every declared type. Which SQL type each becomes is
        # `test_each_declared_type_becomes_its_column_type`' job.
        make_suite("nts")
        added = ("execution_time", "compile_status", "build_id", "measured_at")
        grown = suite_tables.build(SuiteSchema.model_validate({"name": "nts", **FULL}), "nts")

        with db_engine.begin() as connection:
            for name in added:
                suite_tables.add_column(connection, grown.sample.c[name])

        assert set(added) <= set(columns_of(inspect(db_engine), "nts", "sample"))

    def test_an_added_flag_starts_false_on_existing_rows(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D5: nothing has a value for a metric that did not exist, so every existing coverage row
        # already has the right flag for it.
        tables = make_suite("nts")
        grown = suite_tables.build(
            SuiteSchema.model_validate(
                {"name": "nts", "metrics": [{"name": "execution_time", "type": "real"}]}
            ),
            "nts",
        )

        with db_engine.begin() as connection:
            seed(connection, tables)
            suite_tables.add_column(connection, grown.test_coverage.c.execution_time)

            added = select(grown.test_coverage.c.execution_time)
            assert connection.execute(added).scalar_one() is False

    def test_a_column_can_be_removed(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        # D2: removing an entry permanently destroys every value stored for it, which is why the
        # endpoint that reaches this requires `?confirm=true`.
        tables = make_suite("nts", metrics=[{"name": "execution_time", "type": "real"}])

        with db_engine.begin() as connection:
            suite_tables.drop_column(connection, tables.sample, "execution_time")

        assert "execution_time" not in columns_of(inspect(db_engine), "nts", "sample")

    def test_a_column_named_for_a_reserved_word_can_be_added_and_removed(
        self, db_engine: Engine, make_suite: Callable[..., SuiteTables]
    ) -> None:
        tables = make_suite("nts", metrics=[{"name": "order", "type": "integer"}])
        grown = suite_tables.build(
            SuiteSchema.model_validate(
                {
                    "name": "nts",
                    "metrics": [
                        {"name": "order", "type": "integer"},
                        {"name": "user", "type": "text"},
                    ],
                }
            ),
            "nts",
        )

        with db_engine.begin() as connection:
            suite_tables.add_column(connection, grown.sample.c["user"])
            suite_tables.drop_column(connection, tables.sample, "order")

        columns = columns_of(inspect(db_engine), "nts", "sample")
        assert "user" in columns
        assert "order" not in columns
