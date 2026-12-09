"""Give every stored metric the `deterministic` key, unset.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-09

D4 now lets a metric say that a single run measures it, with `deterministic: true`, which defaults
to false. Earlier builds had no notion of it, so setting it to false on every stored metric changes
nothing a suite does, but keeps stored schemas normalized (D5).

Like the earlier revisions, this one is frozen: it reads and writes `schema_json` with the standard
library rather than through `lnt_v5.suites.schema`, which always describes the latest format.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_KEY = "deterministic"

_schema = sa.table("schema", sa.column("id", sa.Integer), sa.column("schema_json", sa.Text))
_schema_version = sa.table(
    "schema_version", sa.column("id", sa.Integer), sa.column("version", sa.Integer)
)


def _metrics(document: Any) -> list[dict[str, Any]]:
    """The metrics of a stored schema, whatever their type, since false is valid for every type.

    Anything that is not an object is left alone rather than refused, as in 0003: a global revision
    that raises stops the server from starting at all (D6).
    """
    if not isinstance(document, dict):
        return []
    metrics = document.get("metrics")
    if not isinstance(metrics, list):
        return []
    return [metric for metric in metrics if isinstance(metric, dict)]


def _add(document: Any) -> bool:
    """Give each metric that lacks the key one, unset. Earlier builds refused it, so a metric that
    has one is already in this format."""
    changed = False
    for metric in _metrics(document):
        if _KEY not in metric:
            metric[_KEY] = False
            changed = True
    return changed


def _strip(document: Any) -> bool:
    changed = False
    for metric in _metrics(document):
        if _KEY in metric:
            del metric[_KEY]
            changed = True
    return changed


def _rewrite(change: Callable[[Any], bool]) -> None:
    connection = op.get_bind()
    # Locked like any other change to a stored schema, so that nothing changes a row between
    # reading and rewriting it. By identity: a suite's name is only unique within its project (D7).
    rows = connection.execute(sa.select(_schema.c.id, _schema.c.schema_json).with_for_update())
    rewritten = False
    for id_, schema_json in rows.all():
        try:
            document = json.loads(schema_json)
        except ValueError:
            continue
        if change(document):
            # With the separators the server itself writes.
            text = json.dumps(document, ensure_ascii=False, separators=(",", ":"))
            connection.execute(
                sa.update(_schema).where(_schema.c.id == id_).values(schema_json=text)
            )
            rewritten = True

    # A changed stored schema bumps the counter, like any other change to one (D2).
    if rewritten:
        connection.execute(
            sa.update(_schema_version)
            .where(_schema_version.c.id == 1)
            .values(version=_schema_version.c.version + 1)
        )


def upgrade() -> None:
    _rewrite(_add)


def downgrade() -> None:
    # Earlier builds reject the key, so it goes, whatever its value.
    _rewrite(_strip)
