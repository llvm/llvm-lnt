# v5 Database Layer: Operations

This document covers how data flows through the v5 database: run submission,
machine and commit metadata, search, cursor pagination, ordinal management,
profiles, concurrent submission, run summaries, and the deletion of machines
and commits after inactivity.


## O1: Submission Format

Runs are submitted as JSON via
`POST /api/projects/{project}/suites/{suite}/runs`.

The machine and the commit are each submitted as an entity object of the same
shape: the identity attribute, any built-in attributes, and a `fields` dict
holding the schema-declared metadata. Keeping declared metadata in its own dict
means a field can never collide with an identity or built-in key, and makes the
object identical to the one the entity's own creation endpoint accepts (see
O2).

```json
{
  "format_version": "5",
  "uuid": "550e8400-e29b-41d4-a716-446655440000",
  "measured_at": "2026-08-25T14:02:17Z",
  "machine": {
    "name": "my-machine",
    "display_name": "My machine / O3",
    "tracked": true,
    "fields": {
      "hardware": "x86_64",
      "os": "linux"
    }
  },
  "commit": {
    "value": "abc123def456",
    "ordinal": 593922,
    "tag": "release-18.1",
    "branch": "main",
    "fields": {
      "git_sha": "abc123def456789...",
      "author": "Jane Doe",
      "commit_message": "Fix vectorizer regression"
    }
  },
  "run_parameters": {
    "build_config": "Release"
  },
  "tests": [
    {
      "name": "test.suite/benchmark",
      "samples": [
        {"execution_time": 1.23, "compile_time": 0.45},
        {"execution_time": 1.25}
      ],
      "profile": "<base64 of a gzip-compressed profile document>"
    }
  ]
}
```

- `format_version`: required, must be `"5"`.
- `uuid`: optional. A client-provided UUID for the run, in the standard
  hyphenated `8-4-4-4-12` hex format (e.g. the output of `uuidgen`). It is
  case-insensitive on input, and stored in lowercase. Any UUID version is
  accepted (v4, v5, v7, etc.): only the format is checked. If a run with the
  same UUID already exists in the test suite, the server returns 409
  `duplicate` (see I4). If omitted, the server generates a random UUID v4.
- `measured_at`: optional `datetime` (see D3), when the run's data was
  measured. It defaults to the run's `submitted_at`, which the server records
  (see D5).
- `machine`: required object identifying the machine this run was measured on.
  - `name`: required string, the machine's identity.
  - `display_name`: optional string, a built-in attribute rather than a
    `machine_field`: how the UI names the machine (see D5). Like `tracked`, it
    only applies when the machine is created, and is ignored for a machine that
    already exists, whether or not that machine has one. A machine created
    before its submitter started sending it therefore gets one only through
    `PATCH /api/projects/{project}/suites/{suite}/machines/{name}`, which is
    also how it is changed or cleared afterwards.
  - `fields`: optional. Every key must be declared in the schema's
    `machine_fields`. See O2 for undeclared keys, and for how metadata is
    reconciled when the machine already exists.
  - `tracked`: optional boolean, a built-in attribute rather than a
    `machine_field`. It controls whether the machine takes part in automatic
    machine selection. It only applies when the machine is created (first write
    wins), and defaults to `true` when omitted. Submitting it for a machine that
    already exists has no effect. Use
    `PATCH /api/projects/{project}/suites/{suite}/machines/{name}` to change it
    afterwards.
  - `delete_after_inactive_days`: optional integer from 1 to 36500, a built-in
    attribute: the number of days without activity after which the machine is
    deleted (see O10). Like `tracked`, it only applies when the machine is
    created, and is ignored for a machine that already exists, whatever the
    machine's current setting. Use
    `PATCH /api/projects/{project}/suites/{suite}/machines/{name}` to change it
    afterwards.
- `commit`: required object identifying the commit this run belongs to.
  - `value`: required string, the commit's identity.
  - `fields`: optional. Every key must be declared in the schema's
    `commit_fields`. See O2 for undeclared keys, and for how metadata is
    reconciled when the commit already exists.
  - `ordinal`: optional integer, a built-in attribute rather than a
    `commit_field`. It places the commit in the total order of its branch. It
    is set if the commit has no ordinal yet. If the commit already has a
    different one, the submission is rejected with 409 (see O2). Use
    `PATCH /api/projects/{project}/suites/{suite}/commits/{value}` to change an
    ordinal once set. Ordinals are unique within a branch, so a value already
    held by another commit of the commit's branch is also rejected with 409
    (see O6).
  - `tag`: optional string, a built-in attribute rather than a `commit_field`: a
    human-readable label such as a release name. Several commits may share a tag
    (see D5). It is set if the commit has no tag yet. If the commit already has
    a different one, the submission is rejected with 409 (see O2). Use
    `PATCH /api/projects/{project}/suites/{suite}/commits/{value}` to change or
    clear a tag once set.
  - `branch`: optional string, a built-in attribute rather than a
    `commit_field`: the line of history the commit is on (see D1). It is set if
    the commit has no branch yet. If the commit already has a different one,
    the submission is rejected with 409 (see O2). Use
    `PATCH /api/projects/{project}/suites/{suite}/commits/{value}` to change or
    clear a branch once set. Setting it is also rejected with 409 if another
    commit of that branch has the commit's ordinal (see O6).
  - `delete_after_inactive_days`: optional, as for the machine (see O10). It
    only applies when the commit is created, and is ignored for a commit that
    already exists. Use
    `PATCH /api/projects/{project}/suites/{suite}/commits/{value}` to change it
    afterwards.
- `run_parameters`: optional, stored as JSONB on the run. Runs have no declared
  field list, so this is a free-form blob rather than a `fields` dict. Its only
  validation is D3's rule on values that cannot be stored.
- `independent_samples`: optional boolean, `false` when omitted. It says that
  the samples of each test in this run were measured independently of each
  other, so that they vary as much as separate runs would, as when each
  repetition runs in a process of its own. It describes how the run was
  measured, and lets the Compare page compute a confidence interval from
  samples rather than from runs (see CP2 "Computation Reference").
- `tests`: required list of test entries, which may be empty. Each entry has a
  `name`, its `samples`, and optionally a `profile`.
  - `name` is required, non-empty, and no longer than `{suite}.test.name`
    allows (see D5).
  - Two entries with the same test name are rejected with 400: a test measured
    several times in one run has one entry with several samples, and D5 allows
    only one profile per run and test.
  - `samples` is required, and holds the test's samples: one object per
    repetition of the test in this run. Each object maps metric names to
    values, and holds only the metrics that sample has a value for, so the
    samples of one test need not have the same metrics.
  - `samples` must not be empty, since every entry records that its test ran
    in this run. A sample may be empty: `[{}]` records that the test ran
    without a value for any metric, and `[{}, {}]` that it ran twice.
  - Every key in a sample must be declared in the schema's `metrics`; an
    undeclared one is rejected with 400. Values are typed per D3.
  - A metric with no value must be omitted from the sample rather than sent as
    `"metric": null`.
  - An optional `profile` holds the test's profile: a JSON profile document,
    gzip-compressed and base64-encoded (see O7).

**Null values.** An explicit `null` means "omitted" on `uuid`, `measured_at`,
`machine.display_name`, `machine.delete_after_inactive_days`, `commit.ordinal`,
`commit.tag`, `commit.branch`, `commit.delete_after_inactive_days`, a test
entry's `profile`, and each entry of `machine.fields` and `commit.fields`.
Anywhere else, `null` is rejected with 400. Unlike with `PATCH`, a `null` in
`fields` never clears a stored value (see O2). This lets a client submit the
`fields` dict a response returned, which has a `null` for every unset field (see
I4).


## O2: Machine and Commit Metadata Population

Machines and commits are the two entities that carry schema-declared metadata
(`machine_fields` and `commit_fields`, see D4), and that a run submission can
create implicitly. Both are represented by an entity object of the same shape
-- identity attribute, built-in attributes, and a `fields` dict of declared
metadata -- and every write path accepts that same object:

1. **Inline in a run submission**: the submission's `machine` and `commit`
   objects fill in the record when it is first created. If the record already
   exists, its metadata is NOT overwritten, and the submitted values must match
   the stored ones, or the submission is rejected.
2. **Explicit creation**: `POST /api/projects/{project}/suites/{suite}/machines`
   and `POST /api/projects/{project}/suites/{suite}/commits` take the same
   entity object, and create the record without a run.
3. **PATCH**: `PATCH /api/projects/{project}/suites/{suite}/machines/{name}` and
   `PATCH /api/projects/{project}/suites/{suite}/commits/{value}` set or update
   metadata at any time, overwriting existing values. Inside `fields`, an
   explicit `null` clears a stored value, and a key that is omitted is left
   unchanged.

**Declared keys only.** On every path, each metadata key must be declared in the
suite's schema; an undeclared key is rejected with 400. Neither entity has a
catch-all blob, so the schema states exactly what can be stored on it. Declaring
a new field is a schema change
(`PATCH /api/projects/{project}/suites/{suite}/schema`, see D2); a submission
cannot do it implicitly.

**Matching on re-submission.** In path 1, only the keys present in the
submission are compared, and a key sent as `null` counts as absent (see O1). An
omitted key is not compared, so its stored value is left alone and never causes
a rejection. Submitters that send different subsets of a record's metadata can
therefore coexist, and a field added by a schema change does not break
producers that don't send it yet.

For each key the submission sends:
- if the record has no value for it, the submitted value is filled in;
- if the stored value is equal to it, it is accepted;
- otherwise, the submission is rejected with 409 `conflict` (see I4).

Stored metadata is never overwritten by a submission: `PATCH` is the only way to
change it.

Per-entity specifics:

| | Machine | Commit |
|---|---|---|
| Identity attribute | `name` | `value` |
| Declared metadata | `fields`, per `machine_fields` | `fields`, per `commit_fields` |
| Built-in mutable attributes | `display_name`, `tracked`, `delete_after_inactive_days` | `ordinal`, `tag`, `branch`, `delete_after_inactive_days` |
| Settable during run submission | `tracked` (first-write-wins); `display_name`, `delete_after_inactive_days` (creation-only) | `ordinal`, `tag`, `branch` (must match if already set); `delete_after_inactive_days` (creation-only) |
| Settable at explicit creation | `display_name`, `tracked`, `delete_after_inactive_days` | `ordinal`, `tag`, `branch`, `delete_after_inactive_days` |
| Renameable via PATCH | yes | no |

Built-in mutable attributes sit beside the identity attribute rather than
inside `fields`:

- `tracked` is not matched. It is a non-nullable policy flag that operators are
  expected to change, so re-submitting it for an existing machine is never a
  mismatch.
- `display_name` is not matched either, and a submission never fills it in,
  even when the stored value is null. It is how the UI names the machine, which
  belongs to whoever edits it through `PATCH` (from the UI, say): a submission
  that rejected a display name changed there, or filled in one cleared there,
  would undo that choice.
- `delete_after_inactive_days` is not matched either, on either entity, and a
  submission never fills it in, even when the stored value is null. It is a
  policy rather than a fact about the entity, like `tracked`. And since it
  decides whether the entity and its runs are deleted, it is settable only by
  whoever creates the entity, and afterwards only through `PATCH`, which
  requires the scope that deleting the entity does: run submission only
  requires `submit`.
- `ordinal`, `tag` and `branch` are nullable and describe the commit, so they
  are matched like `fields`: set when unset, rejected when they contradict the
  stored value. As with `fields`, once one of them is changed through `PATCH`,
  a submitter still sending the old value is rejected until it is updated.

See D5 for their columns and O6 for ordinal assignment.

Run metadata is deliberately not covered here: run attributes are written once
at submission time and never updated (see D5), so there is nothing to
reconcile.


## O3: No Regression Auto-Detection

All regressions and their indicators are created, updated, and deleted through
the API. LNT v5 does not detect regressions automatically: it only provides
CRUD operations.

Detecting regressions is the job of an external process (a separate tool or an
AI agent), which analyzes time-series data and creates regressions through the
API when it finds significant changes.


## O4: Search

List endpoints for commits, machines, tests, runs, and regressions accept a
`?search=` parameter. It is a case-insensitive substring match unless specified
otherwise, and when it covers several columns or related entities, a row
matches if any of them does. A UUID is matched by case-insensitive prefix
instead. An empty term matches every row.

| Endpoint | Matches against |
|----------|-----------------|
| `GET /api/projects/{project}/suites/{suite}/commits?search=abc` | The `commit` column, the `tag` column, the `branch` column, and any `searchable` commit field |
| `GET /api/projects/{project}/suites/{suite}/machines?search=x86` | The `name` column, the `display_name` column, and any `searchable` machine field |
| `GET /api/projects/{project}/suites/{suite}/tests?search=bench` | The `name` column |
| `GET /api/projects/{project}/suites/{suite}/runs?search=x86` | The run's machine, as the Machines `search=` above matches it; the run's commit, as the Commits `search=` above matches it; and the run's `uuid`, by prefix |
| `GET /api/projects/{project}/suites/{suite}/regressions?search=slowdown` | The `title` column, and the `uuid` by prefix |

The term is plain text: `%`, `_` and regex syntax have no special meaning.


## O5: Cursor Pagination

Cursor pagination (I2) requires a deterministic row order with no repeats. The
server appends an internal unique tiebreaker to the caller's sort to guarantee
this. The tiebreaker is opaque to clients, and cursors are treated as opaque
tokens. When no sort is requested, results come in an arbitrary but
deterministic order suitable for pagination.

A cursor names a *position* in that order -- the sort key values of the last
row served -- rather than the row itself, so that resuming still works after
that row has been deleted. Re-reading a stored row's sort values would not.
Each page reads the database as of its own request, and pagination is
forward-only (I2): a row that starts matching mid-traversal, because it was
inserted or because it now matches the filters, is served only if it falls
after the cursor. A row that matches throughout is served exactly once, unless
its sort values change: reassigning an ordinal (O6) while a client pages by
ordinal can move a commit from behind the cursor to ahead of it, and the client
then sees it twice. No cursor scheme prevents that.

A null sort value compares as unknown against a cursor's value, so a row with
one would fall on neither side of the position and vanish from every page. A
sort key is therefore either never null, or the endpoint handles the rows where
it is null in one of two ways: it excludes them, or it serves them after every
row that has a value, ordered among themselves by the rest of the sort. The
commit list sorted by ordinal does either, depending on `has_ordinal` (see E3).


## O6: Ordinal Management

- Ordinals can be set in three ways: inline as `commit.ordinal` in a run
  submission, at creation with
  `POST /api/projects/{project}/suites/{suite}/commits`, or at any time with
  `PATCH /api/projects/{project}/suites/{suite}/commits/{value}`.
- An inline ordinal is set if the commit has none, and a submission that sends
  a different one from the commit's current ordinal is rejected with 409.
  `PATCH` is the only way to change an ordinal once set.
- A commit whose ordinal is never set in any of these ways stays `NULL`, which
  means unordered.
- The server never assigns an ordinal from the commit string, even a numeric
  one (e.g. `"311066"`): an ordinal must be provided explicitly in one of the
  three ways above.
- Ordinals are unique within a branch (see D1): two commits on different
  branches may have the same ordinal, and the commits without a branch count as
  one branch. The uniqueness is regular (non-deferred). Ordinals are assigned
  once and are not expected to be reassigned often. A write that would give two
  different commits of a branch the same ordinal is rejected with 409, whether
  it sets the ordinal, the branch or both, including one that arrives inline in
  a run submission.
- `previous` and `next` navigation on a commit is computed by querying for the
  nearest lower and higher ordinal on the commit's branch (not with a linked
  list). The `after_commit` and `before_commit` bounds of the commit list and
  of the series (see E3 and E9) likewise only keep the commits of the named
  commit's branch.
- An ordinal is typed like a declared `integer` (D3): `"5"` and `true` are
  rejected, and `8.0` is read as 8. An ordinal outside the range of its
  `INTEGER` column (D5) is rejected with 400 rather than failing in the
  database.


## O7: Profile Submission and Storage

A profile records hardware performance counters per instruction, for one test
in one run. It is submitted inline as a test entry's `profile` (see O1): a JSON
**profile document**, gzip-compressed and base64-encoded.

```json
{
  "disassembly_format": "llvm-objdump",
  "counters": {"cycles": 9123456, "instructions": 12000000},
  "functions": [
    {
      "name": "main",
      "instructions": [
        {"address": 4096, "counters": {"cycles": 1200, "instructions": 900}, "text": "push rbp"},
        {"address": 4100, "counters": {"cycles": 300, "instructions": 450}, "text": "ret"}
      ]
    }
  ]
}
```

- `disassembly_format`: how the instruction text was produced.
- `counters`: the profile's top-level counters, each a non-negative `integer`
  as D3 reads one. They are totals for the whole profile, including functions
  it does not list.
- `functions`: each function's `name` and its `instructions`, in order. Each
  instruction has its `address` (a non-negative `integer`), its `counters`
  (non-negative `real`s) and its disassembled `text`. Either list may be empty.

Every counter value is a **raw count**, never a percentage.

An instruction's `counters` holds the counters it has a value for, and may
leave out any of the top-level counters. A counter left out has no value at
that instruction, which is not the same as a value of 0: this lets a producer
say that a counter was not measured for some code. Likewise, a producer may
leave out a function, for example one it cannot name within the limits below.

A function's own counters are not submitted: a function has each counter that
at least one of its instructions has, and the server computes it as the sum
over the instructions that have it. A function with no instructions therefore
has no counters.

**Decoding and validation.** The `profile` string is decoded as standard,
padded base64, ignoring ASCII whitespace (so line-wrapped output is accepted),
and then as exactly one gzip member. Each of the following is rejected with
400:

- Any other character outside the base64 alphabet, bad padding, or data that is
  not one complete gzip member.
- More than 4 MiB (4,194,304 bytes) compressed, or more than 32 MiB
  (33,554,432 bytes) decompressed.
- A document that is not valid JSON of the shape above, with exactly those keys
  and types as D3 reads them.
- An empty function or counter name, a NUL in any string (see D3), or two
  functions with the same name.
- More than 10,000 functions, a function name longer than 2,048 bytes in UTF-8,
  or a function with more than 100,000 instructions.
- An instruction counter that is not one of the profile's top-level counters.
- A function whose sum for some counter is too large to be a finite `real`.

**Storage and reading back.** A stored profile is returned with the values it
was submitted with, each typed as above (an address `8.0` is returned as `8`,
an instruction counter `5` as a `real`), with each function's counters computed
as above, and with each function's instructions in the order the document
listed them. Each instruction is returned with exactly the counters it was
submitted with. It is stored as D5's `{suite}.profile` and
`{suite}.profile_function` rows. Since everything is validated at submission,
the read endpoints can serve any stored profile. Profiles are read-only after
creation, and deleting a run deletes its profiles.

The order of a profile's functions is not stored, so a profile read back whole,
as a document (see E7), may list its functions in a different order than the
one submitted.


## O8: Concurrent Submission

Run submission (`POST /api/projects/{project}/suites/{suite}/runs`) is atomic
from the API user's point of view: it either fully succeeds (201) or fully
fails, with no partial side effects.

Machines, commits, and tests are created with a get-or-create pattern, so
concurrent submissions naming the same entity race to create it. An
implementation must guarantee that:

- **A lost race resolves to the winner's row.** The submission that loses the
  race to create a machine, a commit, or a test uses the row the winner
  created, and does not fail. Any other integrity failure is reported as its
  own error (e.g. a taken `ordinal`, see O6).
- **A machine or commit deleted meanwhile is a retryable 409.** If the machine
  or the commit a submission resolved is deleted before the submission's run is
  stored (by its `DELETE` route, or by O10), the submission is rejected with
  I4's `retry`: resending it unchanged creates the entity again.
- **O2 holds under concurrency.** Two submissions filling in the same unset
  value cannot both succeed with different values.
- **Concurrent submissions cannot deadlock each other.**
- **Resolving test names takes a fixed number of round trips**, however many
  names a submission carries.

The payload should be validated outside the write transaction, so that reading
a large submission does not hold a connection and an open transaction. A
schema change between validation and the write then gets D2's retryable 409
(`retry`).

With PostgreSQL, this is achieved as follows:

- Machines and commits are resolved with a **savepoint-based retry**: the
  INSERT runs inside a SAVEPOINT, and if it fails, only the savepoint is rolled
  back and the row is re-read by its identity. If the row is there now, the race
  was lost and the winner's row is used, whichever unique index reported the
  failure. Otherwise the failure (e.g. a taken `ordinal`) fails the submission.
- An existing row is reconciled against the submission (see O2). If a NULL must
  be filled in, the row is re-read `FOR NO KEY UPDATE` and reconciled again, and
  that second reconciliation decides the write. A submission with nothing to
  fill in takes no lock.
- Every submission resolves the machine, then the commit, then the test names.
  Inserting the run then takes key-share locks on its machine and commit
  through the foreign keys, so the fill lock must not be `FOR UPDATE`: that
  conflicts with key-share, and two submissions could deadlock.
- Test names are resolved as a set: read the ones that exist, insert the rest
  while skipping conflicts, and re-read the ones that were skipped. Names are
  inserted in ascending order, so that submissions with overlapping sets lock
  them in the same order.
- `{suite}.test_coverage` is written last, in one statement, with its rows in
  `(machine_id, test_id)` order, so that submissions for the same machine lock
  them in the same order. A row that already holds everything the submission
  would add is neither locked nor rewritten. Reading without a lock is safe
  because flags are never cleared (D5).


## O9: Run Summaries

Run submission also stores, in the same transaction, a summary of the run for
every numeric metric (see D3). A summary holds statistics computed from the
run's samples, so that later reads do not have to read every sample again. The
only statistic so far is the run's geomean, which the summary holds under every
sample aggregation: `median`, `mean`, `min` and `max`. Each is computed in two
steps:

1. Each test's samples in the run that have a value for the metric are reduced
   to one value with the sample aggregation. The median of an even number of
   values is the mean of the middle two. A test with no value for the metric is
   left out.
2. The geomean, `exp(mean(ln(v)))`, is taken over those per-test values,
   skipping any that are zero or negative.

If a metric has no positive per-test value under an aggregation, it has no
geomean under that aggregation, and its summary holds none for it. A metric with
no geomean under any aggregation has no summary. Summaries are stored in
`{suite}.run_summary` (see D5), which lets a trend read a few rows per commit
rather than every sample (see
`GET /api/projects/{project}/suites/{suite}/trends`).

Adding a metric needs no backfill: existing samples have no value for it, so
existing runs have no summary of it either.


## O10: Deletion After Inactivity

A machine or a commit can ask to be deleted once it has seen no activity for a
given number of days, by setting its `delete_after_inactive_days` (see D5). This
is meant for throwaway experiments, such as the A/B runs of a pull request: they
are submitted on an unordered commit (see D1), on a machine of their own when
they measure a configuration no existing machine has, and then clean up after
themselves.

**Activity.** An entity's last activity is the later of its `first_seen_at`
and the `submitted_at` of its latest run. Submitting a run therefore keeps both
its machine and its commit alive. Nothing else counts: reading the entity,
changing it with `PATCH`, or referring to it from a regression does not. It is
`submitted_at` rather than `measured_at` because the latter is supplied by the
client: data measured long ago and submitted today is activity today. The last
activity is derived when needed rather than stored, so that a submission writes
nothing more than it already does. Deleting runs can therefore move it back.
Every time involved is the database's, so that workers whose clocks disagree
still agree on which entities are due.

**Eligibility.** An entity is due for deletion when all of these hold:

- its `delete_after_inactive_days` is set;
- for a commit, it has no ordinal: an ordered commit is part of the suite's
  history, and is never deleted this way whatever its setting. The setting
  takes effect again if the ordinal is cleared;
- its last activity is more than `delete_after_inactive_days` days ago.

Setting `delete_after_inactive_days` on an entity that has already been
inactive for longer makes it due at once.

**Deletion.** A due entity is deleted exactly as its `DELETE` route deletes it
(see E2 and E3, and D5 for what that takes with it). Nothing protects an entity
that a regression refers to.

**The sweep.** The server finds and deletes due entities periodically, by
default about once an hour, with a first round shortly after it starts, so that
a deployment that restarts often still sweeps. An entity can therefore outlive
its eligibility by up to one period. A deployment may change the period, or
turn the periodic sweep off and run the standalone operation below instead.
Until an entity is deleted it stays visible: no read filters on
`delete_after_inactive_days`.

- At most one process sweeps at a time. In a deployment with several workers,
  each one tries, and those that find a sweep already under way skip that
  round.
- A round visits every suite. Finding the due entities must scan neither the
  run table nor the commit table: it reads the suite's machines, which are few
  (see D5), and the commits that have the setting, and checks each through an
  index on its runs. For a machine, whose history may be long, that check is a
  single index probe; a commit has few runs, about one per machine.
- Each entity is deleted in a transaction of its own, so that deleting one
  with a long history does not hold a single transaction over all of them.
- Its eligibility is checked again inside that transaction, after the entity
  is locked against concurrent writes, and after every run already being
  inserted for it has been committed. Such a run keeps the entity alive. A
  submission that has resolved the entity but not yet inserted its run when the
  entity is deleted gets the retryable 409 of O8 instead, and resending it
  creates the entity again.
- A failure, such as a suite deleted or a schema changed concurrently, is
  logged, and the round carries on with the other entities and suites. The
  next round tries again. A sweep never stops the server from starting or
  serving.

The sweep is also available as a standalone administrative operation, which runs
one round and reports what it deleted, or reports that a round is already under
way. Its report and its logs name each suite by its full name (see D7).
