# v5 Web UI: Detail pages

Page specifications for the various detail pages. The detail pages present
detailed information about various entities. They are accessible by clicking
on these entities from other pages (e.g. a suite's Runs tab).

Above its header, each detail page shows a breadcrumb trail leading back to the
Projects page (TS1): the label of the suite's project, linking to
`/projects/{p}`, then the suite's label, linking to `/projects/{p}/suites/{s}`
(see AR22), then the name of the tab listing the kind of entity the page is
about, linking to that tab -- Machines, Runs, Commits or Regressions. The tab
opens in its default state: no search, no filters, its first page. The trail's
links depend only on the page's path, so it is shown whatever the state of the
page's data: while it loads, when it cannot be fetched, and when the entity or
the suite does not exist. It does not name the entity, which the
header does.


## DT1: Machine Detail -- `/projects/{p}/suites/{s}/machines/{name}`

Deep dive into a single machine, which its name identifies: unlike its display
name, it is unique. Layout:

```
libc++ › Benchmarks › Machines

# Machine: Linux / x86-64

+-----------------------------------------------------------------------+
| Name:                     linux-x86_64-20260812    [Edit]             |
| Display name:             Linux / x86-64    [Edit]                    |
| Tracked:                  [x]                                         |
| Delete after inactivity:  --    [Edit]                                |
| compiler:                 clang version 22.1.0    [Edit]              |
| sdk:                      26.5    [Edit]                              |
| etc...                                                                |
+-----------------------------------------------------------------------+

[View Graph] [Compare] [Delete Machine]

## Active Regressions

UUID          Title                   State             Tests
-------------------------------------------------------------
3f0ac112...   find_if slowdown        detected          12
etc...

## Run History

Run                   Commit                Measured
------------------------------------------------------------------
573af861...           014621ede7c1          2026-08-25, 2:22:41 PM
2cb00c2d...           e8cb3559eec0          2026-08-18, 3:57:56 AM
etc..

[<- Previous] [Next ->]
```

### Action buttons

"View Graph" (pre-filled machine), "Compare" (pre-selected machine), and red "Delete Machine" button.
Clicking "Delete Machine" shows its confirmation prompt (see AR16) below the action row.
Deletion requires `manage` scope. On success, navigates to the Machines tab of the Test
Suites page. While the delete is in progress, a message reassures the user that deletion
may take a while for machines with many runs.

The header names the machine by its label (see AR23), and so does the prompt confirming its
deletion, whose text to type is its name.

### Name

The info box shows the machine's name in a `Name` row, edited in place (see
AR12) through `PATCH /machines/{name}`, which requires `manage` scope. A name is
required, so emptying the input makes its text invalid (see AR11), as does a
name that I1 rejects: one containing `/` or `%`, or exactly `.` or `..`. Saving
a new name first asks for a plain confirmation (see AR16), with OK and Cancel,
which names the old and the new name and says that run submissions that still
use the old name will create a new machine, so whatever submits runs for this
machine must be updated too (see E2). Only OK sends the rename. Cancel, or
Escape, closes the prompt and returns to the input, with its text. A name
already taken by another machine is refused, and the input says so (see AR12).

The page header changes only once a rename is saved. The page then shows the
machine at `/projects/{p}/suites/{s}/machines/{new name}`, which takes the place
of the old name's URL in the history, unless the user has left the page
meanwhile (see AR16). The page stays that of the same machine, so the focus
stays on the Edit button of its name (see AR12), even though its URL has
changed. Once the rename has succeeded, no page shows the machine under its old
name. The old name's URL is not redirected: it says that the machine does not
exist, unless another machine has taken the name since.

### Display name

The info box shows the machine's display name in a `Display name` row, or `--` when it has none.
It is edited in place (see AR12) through `PATCH /machines/{name}`, which requires `manage` scope,
in a single-line input that takes at most 256 characters (see D5). Emptying the input, or leaving
only whitespace in it, clears the display name. Saving is not confirmed. A change shows in the
header once saved.

### Tracked toggle

The info box shows a `Tracked` checkbox reflecting the machine's `tracked` flag.
Toggling it saves the change at once with `PATCH /machines/{name}`, which
requires `manage` scope (see AR13). Unchecking it excludes the machine from the
Dashboard's trend overview, and lists it after the tracked machines wherever a
machine is picked (see AR18) -- it stays fully available in Graph, Compare,
Profiles, and every listing. The label carries a help tooltip saying so.

### Deletion after inactivity

The info box shows the machine's `delete_after_inactive_days` (see O10) in a
`Delete after inactivity` row: `N days` (`1 day`), or `--` when it is not set.
It is edited in place (see AR12) through `PATCH /machines/{name}`, which requires
`manage` scope. The input takes a number of days: any text other than a whole
number from 1 to 36500 is invalid (see AR11), and emptying it clears the
setting. The label carries a help tooltip saying what the setting does (see
O10): the machine is deleted, with its runs, once that many days have passed
since it was created or since a run was last submitted for it, whichever is
later. Saving is not confirmed.

### Fields

The info box shows a row for each machine field of the schema (see D4), in
schema order, labelled as AR6 says, with the machine's value for it, or `--`
when it has none: a `datetime` in local time (see AR6), a number in its JSON
form, and `text` as it is, or as a link when it is a URL (see AR6). Each field
is edited in place on its own (see AR12) through `PATCH /machines/{name}`,
which requires `manage` scope, sending only that field. Emptying the input
clears the field. Saving is not confirmed.
What the input takes depends on the field's type (see D3), and any other text is
invalid (see AR11):

- `text`: any text, in a multi-line input, since a value can span lines, such as
  a compiler's whole `--version` output.
- `integer`: a whole number, in digits after an optional minus sign, from
  -(2^53 - 1) to 2^53 - 1: the integers a browser holds exactly, which its
  column holds too.
- `real`: a finite number in decimal notation, optionally with an exponent
  (`1.5`, `-.5`, `2e-3`).
- `datetime`: a date and time, `YYYY-MM-DD` and `HH:MM`, optionally with
  seconds and a fraction of a second, separated by `T` or a space, and followed
  by an offset in the form `±HH:MM`, or by `Z` (`2026-08-25T14:22:41-04:00`).
  The input opens with the value in local time, with the offset local time has
  at that instant. The text is sent as typed, once trimmed (see AR12), for the
  API to read (see D3): a date or time that does not exist is refused, and the
  input says so.

### Active regressions table

A section showing the regressions still being worked on (`detected` and `confirmed`, see E8)
with at least one indicator on this machine, newest first
(`GET /regressions?machine={name}&state=detected&state=confirmed&sort=-created_at&limit=25`).
Each row's title links to its regression detail page.

Each row shows:
- UUID: the regression's shortened UUID, linking to its detail page like Title. As in the
  Regressions tab (TS5), it tells regressions without a title apart.
- Title: the regression's title (truncated to 50 chars, whole on hover), link to the regression detail page
- State: a colored state badge
- Tests: the regression's `test_count`, which counts the tests across all of its
  indicators rather than only those on this machine

If the machine has no such regressions, it shows "No active regressions on this machine."
The table has no Previous/Next: below it, a "Show all regressions" button links to the
Regressions tab of the Projects page, filtered by this machine only, whatever the state.
It is shown even when the table is empty, since the machine may have resolved regressions.

### Run History table

Shows the runs of this machine, most recently measured first, 25 per page
(`GET /runs?machine={name}&sort=-measured_at&limit=25`). Entities (runs, commits) are clickable and
lead to the details page for that object. A commit's link has its card (see AR21).


## DT2: Run Detail -- `/projects/{p}/suites/{s}/runs/{uuid}`

All data from a single run. Layout:

```
libc++ › Benchmarks › Runs

# Run: 573af861-8303-4a5b-a643-b8321e0142c4

+-------------------------------------------------+
| UUID              <uuid>                        |
| Machine           linux-x86_64                  |
| Commit            014621ede7c1                  |
| Measured          2026-08-25, 2:02:17 PM        |
| Submitted         2026-08-25, 2:22:41 PM        |
| Independent samples  No                         |
| <run-parameters>                                |
+-------------------------------------------------+

[Compare with...] [Compare with previous commit] [Delete run]

Metric [metric dropdown]

[Filter tests...]

Test                                                                                  Value
-------------------------------------------------------------------------------------------
BM_align/1                                                                            1.264
BM_ascii_text<char>                                                                   66656
BM_BitsetToString<1048576>/Dense_(90%)/90                                             59243
```

The `Commit` row links to the commit's page, showing its display value, with its card (see AR21).

`Independent samples` says `Yes` or `No`: whether the run declares its samples independent (see
O1).

The info box has one row per top-level key of the run's `run_parameters`, ordered by key: a
string value as it is, and any other value as compact JSON.

### Action buttons

"Compare with..." button navigates to the Compare page with side A set to this run's commit and
machine, with only this run selected (`runs_a={uuid}`), and the metric selected on this page
(see CP7).

"Compare with previous commit" navigates to the Compare page set up to compare this run with
the commit before it on the same machine: side A is the previous commit (see below) on this
run's machine, with all of its runs, side B is this run's commit and machine with only this
run selected (`runs_b={uuid}`), and the metric is the one selected on this page. The previous
commit is the one on the same branch with the nearest lower ordinal at which this machine has
runs (`GET commits?machine={name}&before_commit={value}&sort=-ordinal&limit=1`, whose bound keeps
only the commit's branch, see E3), not the commit's `previous` neighbour, which may have no runs
on this machine. The button is disabled, with a tooltip saying why, when the run's commit has no
ordinal or the machine has no earlier commit on its branch, and while the previous commit is
being looked up or could not be.

Both are links, so a modified click opens the comparison in a new tab (see AR2 "Routing"),
unless "Compare with previous commit" is disabled (see AR8).

Clicking "Delete run" shows its confirmation prompt (see AR16) below the action row.
Deletion requires `manage` scope. On success, navigates to the machine detail page.

### Metric selector

The metric selector drop-down controls which metric column is shown in the
samples table. It offers every metric of the suite, and defaults to the first
numeric metric (see D3) in schema order, or to the first metric if none is
numeric. The selected metric is kept in the URL as `?metric={name}`, and is
passed on by the Compare links above; Compare drops a metric it does not offer
(see AR2 "State"). A suite with no metrics has no selector, and no value column.

### Test filter

Text input for substring matching on test names (client-side), kept in the URL as
`?test_filter={text}`.

### Samples table

All samples + selected metric value, sorted by test name, with no control to sort them
otherwise. The value column is headed by the selected metric's label (see AR6).

Samples are loaded progressively -- the table renders immediately with the first
page and grows as more pages arrive, with a progress indicator showing the
count (see AR7). Once they are all loaded, the count reflects the filter (e.g.
"2 of 25 samples matching"). Multiple samples for the same test (repetitions)
appear as separate rows. The table says `This run has no samples.` when there are none, and
`No tests match the filter.` when the filter keeps none.

Tests with profiles show a "Profile" link in the samples table. The link leads to the
Profiles page, with side A set to this run and the row's test (see PF1).


## DT3: Commit Detail -- `/projects/{p}/suites/{s}/commits/{value}`

The "what happened at this commit?" page. Key investigation page for developers.
Layout:

```
libc++ › Benchmarks › Commits

# Commit: 014621ede7c175aece29796adcaf5000f891cf0c

+-------------------------------------------------------------------+
| Commit                  014621ede7c175aece29796adcaf5000f891cf0c  |
| Ordinal                 593922    [Edit]                          |
| Branch                  --        [Edit]                          |
| Tag                     --        [Edit]                          |
| Delete after inactivity --        [Edit]                          |
| svn_revision [display]  r593922   [Edit]                          |
| <other commit-fields>                                             |
+-------------------------------------------------------------------+

[<- Previous commit] [Next commit ->] [View on GitHub] [Delete commit]

## Regressions

UUID          Title                   State             Tests
-------------------------------------------------------------
3f0ac112...   find_if slowdown        detected          12
etc...

[<- Previous] [Next ->]

## Runs

10 runs across 3 machines

[Filter machines...]

Machine                                       Run             Measured
------------------------------------------------------------------------------------------------------
linux-x86_64                                  67713ef1...     2026-08-25, 2:22:36 PM    [Compare with previous]
etc...
```

### Display and edit

The page header and the `Commit` row show the commit string itself rather than its display
value. The commit fields are shown and edited like a machine's fields (see DT1), through
`PATCH /commits/{value}`. The commit field the schema marks `display: true` (see D4), if
any, carries a small grey `display` badge next to its label, like TS3's `untracked` badge,
even when this commit has no value for it. Hovering the badge explains that the UI shows a
commit by that field's value, when it has one, rather than by its commit string (see AR6). A
change to that field changes the commit's display value wherever the UI shows it, but not on
this page, which shows the commit string. The ordinal, the branch and the tag are edited in
place (see AR12) through `PATCH /commits/{value}`, which requires `manage` scope. Emptying
any of them clears it. An ordinal is an integer that its column can hold (see D3 and D5):
any other text is invalid (see AR11). The commit's `delete_after_inactive_days` is shown and
edited in a `Delete after inactivity` row, as on the Machine Detail page (see DT1). While
the setting is set and the commit has an ordinal, the row says after the number of days that
it has no effect (see O10). It can still be edited, since it takes effect again if the
ordinal is cleared.

The branch's input also suggests the suite's named branches (see AR14), from `GET branches`
(E3), listed anew each time it opens. That list covers only the commits with an ordinal, which
is enough: a branch only matters once its commits are ordered. Below the input, a muted `New
branch` note shows while the trimmed text is not empty, not the commit's branch, and not one of
the suggestions. If the branches cannot be listed, the note's place says so, with a way to try
again (see AR7).

### Navigation

Previous / next buttons allow navigating to the previous or next commit on the same branch
based on ordinals (see E3). Each is greyed out when there is no such commit: when the commit has
no ordinal, and at either end of its branch's ordered range.

"View on {label}" (see AR20) follows them, as a button like them. The changes since the previous
commit are left to the Graph and Compare pages.

### Delete commit

A red "Delete commit" button follows the navigation buttons. Clicking it shows
its confirmation prompt (see AR16) below them, saying that the commit's runs,
with their samples and profiles, are deleted too, and that the regressions
attributed to it are kept, with no commit (see E3). Deletion requires `manage`
scope. While it is in progress, a message reassures the user that deletion may
take a while for commits with many runs. On success, navigates to the Commits
tab of the Projects page (`/projects/{p}/suites/{s}?tab=commits`).

### Regressions section

Section listing regressions where `commit` matches this commit's value, newest first,
25 per page with Previous/Next (`sort=-created_at`; see AR7). Its rows are those of DT1's
active regressions table: UUID, Title, State and Tests. Displays
`No regressions at this commit.` if there are no regressions.

### Runs section

Displays every run at this commit in a table, sorted by machine (see AR23), and on each machine
most recently measured first. The runs are loaded progressively, as DT2's samples are, with
a count of those loaded so far (see AR7). A text input for substring matching on machines (see
AR23), kept in the URL as `?machine_filter={text}`, filters the runs table. Once every run has loaded, a
summary counts them and their machines, and reflects the filter (e.g. "12 runs across 8
machines", "5 of 12 runs across 2 of 8 machines"). The table says `No runs at this commit.`
when there are none, and `No machines match the filter.` when the filter keeps none.

Each row has a "Compare with previous" link, which does what the Run Detail page's "Compare
with previous commit" does for that row's run (see DT2). Since this page has no metric
selector, the link carries the metric Run Detail would select by default. The previous commit
is looked up once per machine rather than once per run. The link is disabled, with a tooltip
saying why, when this commit has no ordinal or the row's machine has no earlier commit on its
branch.


## DT4: Regression Detail -- `/projects/{p}/suites/{s}/regressions/{uuid}`

Investigation and management page for a single regression. Layout:

```
libc++ › Benchmarks › Regressions

# Regression: find_if slowdown

+---------------------------------------------------------------+
| Title      find_if slowdown                          [Edit]   |
| State      (confirmed) [confirmed v]                          |
| Bug        https://github.com/llvm/llvm-project/...  [Edit]   |
| Commit     014621ede7c1                              [Edit]   |
| Created    2026-08-31, 3:03:36 PM                             |
+---------------------------------------------------------------+

[Delete regression]

## Notes [Edit]

+---------------------------------------------------------------+
| Bisected to the vectorizer change. Only x86 regressed:        |
|                                                               |
| Machine          Change                                       |
| -----------------------                                       |
| linux-x86_64     +15%                                         |
+---------------------------------------------------------------+

## Add indicators

Metric              Machines (1 of 2 machines selected)     Tests (2 of 1200 tests selected)
[Execution Time v]  [Filter machines...]                    [Filter tests...]
                    [-] Machine                             [-] Test
                    [x] linux-x86_64                        [x] BM_find_if/1024
                    [ ] macos-26.5-arm64                    [x] BM_find_if/4096
                                                            etc...

This will add 2 indicators.  [Add]

## Indicators (2 tests across 1 machine across 1 metric)

[Filter indicators...]                                  [Remove selected]

[ ]  Machine          Test                 Metric
-----------------------------------------------------------------------------
[ ]  linux-x86_64     BM_find_if/1024      Execution Time    View on graph  x
[ ]  linux-x86_64     BM_find_if/4096      Execution Time    View on graph  x
```

### Page header

The header shows "Regression: {title}", or "Regression: {shortened UUID}" when
the regression has no title. It changes only once an edit to the title is saved.

### Info box

The info box shows the regression's title, state, bug and commit, and when it
was created (`created_at`). Everything but the creation time can be edited with
`triage` scope. A field with no value shows `--`, the title included.

- Title and Bug are edited in place (see AR12). The bug is displayed as AR6
  describes.
- State shows the state's colored badge, then a dropdown listing every state.
  Picking a state saves it (see AR13).
- Commit links to the commit's detail page, showing its display value, with its
  card (see AR21). It is edited in place with a commit picker that offers every
  commit of the suite (see AR15). Emptying the picker clears the regression's
  commit.

### Delete regression

A red "Delete regression" button follows the info box. Clicking it shows its
confirmation prompt (see AR16) below it; the prompt says that the regression's
indicators are deleted too. Deletion requires `triage` scope. Once the
regression is deleted, the page goes to the Regressions tab of the Projects
page (`/projects/{p}/suites/{s}?tab=regressions`).

### Notes

The notes follow the Delete regression button, in a section of their own,
headed "Notes" with their Edit button. They are edited in place (see AR12), as
raw text, in a multi-line input, with `triage` scope, and shown whole, however
long, in a box of their own. Without notes, the box shows `--`, as the info box
does a field with no value.

The notes are rendered as Markdown: CommonMark with the GitHub Flavored
Markdown extensions (tables, strikethrough, autolinks, footnotes, and task
lists, whose checkboxes cannot be changed), so that notes pasted from GitHub
read as they did there. As in a GitHub comment, a single newline is a line
break. Anyone with `triage` scope can write notes, so:

- Raw HTML is not rendered, and shows as text.
- Links and autolinks whose target is an `http` or `https` URL are links, which
  open in a new tab. Any other shows as its text alone, except a footnote's
  links to and from its note, which stay within the notes.
- An image is never loaded, so that the page fetches nothing from other hosts.
  One whose target is an `http` or `https` URL is shown as a link to it, opening
  in a new tab, named by its alternative text, or by its URL when it has none.
  Any other image, and an image within a link, shows as its alternative text
  alone.

Headings in the notes rank below the section's heading. Code blocks and tables
scroll sideways rather than widen the page.

### Add indicators panel

The panel adds indicators to the regression: one for every machine and test
selected, on the metric selected. It shows the metric, the machines and the
tests side by side, in the order they are picked. It is a form (see AR2
"State").

- Metric: a dropdown over every metric of the suite, which starts on the metric
  Run Detail selects by default (DT2). A suite with no metrics has no dropdown,
  and nothing can be added to it.
- Machines: a list of every machine of the suite, each with a checkbox, the
  untracked ones last (see AR18).
- Tests: a list of the tests that have a value for the metric on at least one of
  the machines selected, sorted by name, each with a checkbox. Until a machine
  is selected, the list says so.
- Each list scrolls in a box of its own: the machines' list shows only a few
  machines at once. Each list also has a text filter, and a checkbox in its
  header that selects every item shown (see AR10). A filter does not change the
  selection: items can be selected under one filter, then others under another.
  Each list says how many of its items are selected, and how many of those its
  filter hides.
- A machine or test that its list no longer offers, because the metric or the
  machines selected have changed, is deselected once every list it depends on
  has loaded (see AR2 "State"). Until then, nothing can be added.
- Preview: "This will add N indicators", for every machine and test selected.
- "Add" adds them all in one request. It is disabled, saying why on hover, when:
  - the API token does not have `triage` scope,
  - a list is still loading, or has failed to load,
  - nothing is selected, or
  - there are more indicators than one request can carry (I2's maximum page
    size; see E8), as in CP9.
- Once they are added, the panel says how many were added, and how many of those
  selected already existed and were not added again. The tests sent are
  deselected.

### Indicators table

- Heading: "Indicators (X tests across Y machines across Z metrics)", counting
  the distinct tests, machines and metrics that the indicators name, or plain
  "Indicators" when there are none. While the filter is active, it counts both
  the indicators shown and all of them: "Indicators (showing N of X tests across
  M of Y machines across ...)".
- Order: as E8 returns them, oldest first.
- Filter: a text input above the table, keeping the indicators whose machine,
  test or metric (by name or label) contains the text, case-insensitive. It is
  kept in the URL as `?indicator_filter={text}`. When there are no indicators,
  it is neither shown nor kept in the URL. Unlike the panel's filters, it
  deselects the rows it hides, so that only rows shown are ever removed.
- Columns: a checkbox, the machine (a link to its detail page), the test, the
  metric (by label), a "View on graph" link, and a remove button (×).
- Checkboxes: rows are selected one at a time, a range at a time with Shift, or
  all at once from the header (see AR10).
- "Remove selected" removes the selected indicators in one request, and says how
  many are selected. It is disabled when none is, and when more are selected
  than one request can carry (see E8).
- Removing indicators, one or many, is not confirmed (see AR16). Once one is
  removed with its ×, the focus moves to the × of the nearest row after it still
  shown, or else before it, or to the table if no row is left.
  After "Remove selected", it moves to the table. When the table takes the
  focus, the page does not scroll. If the user has meanwhile moved the focus
  elsewhere, outside the table, it stays there.
- "View on graph" opens the Graph page with the regression's suite, the branch
  of the regression's commit (GR14), the indicator's machine, metric and test
  selected, and regression annotations showing every state (`regressions=all`;
  see GR15), which marks this regression's commit on the chart, if it has an
  ordinal. The link is disabled (see AR8) while the commit is being looked up.
  For a regression without a commit, once the lookup has failed, or when it
  finds no such commit, it has no `branch` in its URL, so the Graph shows the
  suite's default (GR14). The Graph page
  plots only numeric metrics (GR1), so for an indicator on any other metric,
  the link is disabled and says why.

Every change to the indicators needs `triage` scope. Without it, the panel's
lists and the table's filter can still be used.
