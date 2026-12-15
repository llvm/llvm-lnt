# v5 Web UI: Graph Page

Page specification for the Graph (time series) page at `/graph`.


## Graph (Time Series) -- `/graph?project={p}&suite={s}&machine={name}&metric={name}`

The primary performance-over-time visualization. This page is suite-agnostic:
the suite and its project are query parameters, not path segments. It can plot
several metrics at once, each in a panel of its own.


### GR1: Controls and Chart

- **Suite selector**: A required dropdown at the top of the page, over the test
  suites defined on the instance, grouped by project (see AR22). All other
  controls (branch, machines, metrics, test filter, aggregation, regression
  annotations, baselines) are disabled until a suite is selected. Changing the
  suite clears the branch, the machines, the metrics, the selected tests, the
  highlighted commits (GR16) and the chart. The test filter, the aggregation,
  the regression annotation mode (GR15) and the baselines (GR9) are kept: a
  baseline names its own suite. When the page is loaded with `project=` and
  `suite=` in the URL, the dropdown is pre-selected.

- **Branch selector**: A dropdown after the suite selector, over the suite's
  branches (see AR25). The chart plots one branch at a time, since the ordinals
  of different branches are unrelated (see D1): the x-axis (GR3) and the traces
  (GR2) hold the commits of that branch alone. The selector is always there.
  Until a suite is selected, it says to select a branch; while the suite's
  branches are being listed, it says so; once they are, it shows the branch
  plotted. For a suite whose list holds no named branch, it shows "No branch",
  disabled, and says why on hover and to assistive technology, as it does when
  the branches could not be listed. Without a branch in the URL (GR14), or once
  one that the list does not hold is dropped (see AR2 "State"), the page plots
  the suite's default branch (AR25). Once the branches are listed, the page
  writes the branch it plots to the URL, whether or not it is the default, so
  that the URL keeps showing it if the default changes: a missing `branch` only
  matters when the page is loaded. A suite with no commit with an ordinal lists
  no branch, and keeps none in the URL. Nothing is plotted until the branches are
  listed, which the page does anew each time it is opened or a suite is picked,
  rather than trusting a list fetched before. Changing the branch keeps
  everything else: the machines, the metrics, the selected tests, the baselines
  and the highlighted commits.

- **Machine chip input**: The machine selector is a chip-based multi-select
  input: the user adds a machine by picking it from a combobox (see AR14), and
  each added machine appears as a chip with an x button to remove it. The
  combobox does not offer the machines already added, and lists the others as
  every machine picker does (see AR18). Multiple machines can be
  added to overlay their data on the same chart. Removing the last machine
  clears the chart and the selected tests. Every selected metric is plotted for
  every machine. The suite's full machine list is fetched once and filtered
  locally by case-insensitive substring as the user types (instant, no
  per-keystroke API calls). A "Loading machines..." hint is shown until the
  initial fetch completes.

- **Metric selector**: A dropdown of checkboxes, before the aggregation
  controls, with one per numeric metric of the suite (see D3), in schema order,
  labelled with the metric's label (see AR6): non-numeric metrics cannot be
  plotted on a value axis. Any number of them can be checked, and the list stays
  open while they are checked and unchecked, the chart following at once. No
  metric is checked initially. The metrics are plotted in the order they were
  checked, which is the order of the chart's panels: a metric checked goes after
  the others, and unchecking one moves those after it up. The closed dropdown
  names the metric checked, or says how many are checked when there are several,
  and says to select metrics while none is checked. A suite with no numeric
  metric says so in place of the dropdown.

- **Explicit test selection**: There is no "Plot" button or auto-plot. When at
  least one machine and one metric are selected, the test table is populated
  with ALL the tests that have a value for one of the metrics on one of the
  machines (no cap). **Nothing is plotted by default** -- the chart starts
  empty with the x-axis scaffold. The user explicitly selects which tests to
  plot by clicking rows in the test table, unless the URL already names some
  (see GR14). Data is fetched on-demand when tests are selected.

- **Selection across changes**: Changing the metrics or the machines keeps the
  selected tests that the new test list holds, and deselects the others, once
  the test lists of every selected machine and metric have loaded (see AR2
  "State"). Removing one of several metrics therefore deselects the tests that
  only it listed. Removing the last metric is the exception: unlike removing
  the last machine, it keeps the selected tests, which have no test list to be
  checked against until a metric is added again, so that a metric can be
  replaced by another without losing the selection.

- **Panels**: The chart has a panel per selected metric, stacked vertically in
  the order the metrics were selected in. The panels share the x-axis, whose
  commit labels are shown once, under the bottom panel: zooming or panning along
  it in one panel moves every panel. Each panel has a y-axis of its own, titled
  with its metric's label followed, in parentheses, by the unit its values are
  shown with (GR10), when it has one: "Execution Time (s)". The panels are as
  tall as one another, and the chart grows taller with each panel. Before any
  metric is selected, the chart is a single panel without a title. The encoding
  below is the same in every panel: the panel stands for the metric, which needs
  no encoding of its own.

- **Multi-machine trace naming and symbols**: Each trace is named `{test name} -
  {machine label}` (test name first for natural sorting; see AR23). Machines are visually
  distinguished by marker symbols, assigned in the order of their chips: the
  first machine uses circles (default), the second triangles, then squares,
  diamonds, etc., so that removing a machine shifts the symbols of the machines
  after it. Each chip shows its machine's symbol. Colors represent test
  identity: a test's color is derived from its name alone, so that it is the
  same whatever the machines, the metrics, the selection or the filter, and on
  every visit to the page. Two tests may therefore share a color. The same test
  on different machines shares the same color but has a different marker
  shape. While the points have no markers (see the line chart below), the
  traces of a test on different machines therefore look alike: the tooltip
  (GR10) names the machine, and zooming in brings the markers back.

- **Test filter**: A text filter (like the Compare page) that controls which
  tests appear in the test table. The filter matches on **test name only** (not
  machine name), and has regex mode (see AR9). It only narrows the table: it
  never changes the selection, so tests can be selected under one filter, then
  others under another, and the chart plots every selected test whether the
  filter shows its row or not.

- **X-axis is always commit** (not date -- commits are not necessarily
  correlated to dates). Commits are placed in ordinal order, at the positions
  the x-axis scaffold gives them (GR3), and are labelled with their display
  value (see AR6). Each commit has its own position, even when two commits
  share a display value.

- Line chart: in each panel, its metric's value vs commit, one trace per
  selected test and machine.
  A trace's line runs straight across the commits where it has no value. Each
  point has a marker, as long as at most 200 commits of the x-axis (GR3) are in
  view: beyond, markers are too close together to tell apart, and the traces
  are drawn as lines alone, until a zoom brings 200 or fewer into view again. A
  trace with a single point keeps its marker, without which it would not show.
  A point without a marker can still be hovered and clicked (GR10, GR11).

- **Aggregation controls**: a point is the value of one test on one machine at
  one commit, in one panel. Its samples are the samples of that test on that
  machine at that commit that have a value for the panel's metric (a run with N
  such samples contributes N of them), and its runs are the runs they belong to.
  Its value is computed from its samples as Compare computes a side's value (see
  CP2 "Aggregation pipeline"): the sample aggregation combines the samples
  within each run into a per-run value, and the run aggregation combines the
  per-run values of the point's runs. Each is median, mean, min or max, and
  defaults to median.


### GR2: Lazy Loading with Progressive Rendering

Data is fetched on-demand when tests are selected (not eagerly on discovery).
Each selected test's data for each selected metric on each machine is fetched
on its own via `GET /series`, and each trace is drawn once all of its data has
arrived, never in part, so that the chart fills in as the traces arrive rather
than waiting for the whole selection.
So that a large selection does not flood the server, only a few requests are in
flight at once, the traces' and the baselines' (GR9) together; the others wait
for their turn.

Deselecting a test stops loading its data, removing a machine stops loading
that machine's, and removing a metric stops loading that metric's, without
disturbing the rest. Leaving the page stops all loading.


### GR3: X-axis Scaffolding

To prevent the x-axis from resizing/shifting as the traces' data arrives, the
graph page pre-fetches the complete list of commit values of the branch plotted
(GR1) for each selected machine via paginated calls to
`GET commits?machine={name}&branch={branch}&has_ordinal=true&sort=ordinal`, or
with `has_branch=false` in place of `branch=` for the commits without a branch.
This returns the branch's commits in ordinal order, excluding commits without
ordinals (which have no meaningful position in a time series). When multiple
machines are selected, the scaffold is the **union** of all machines' commit
values, sorted by ordinal, so the x-axis spans the full range across all
machines. A trace has no value at
the commits where its machine has no data for its test. Data on a commit that
is not on the scaffold, such as one without an ordinal, has no position and is
not plotted, and neither is data on a commit of another branch. Each machine's
scaffold is fetched and cached independently; the union is recomputed when
machines are added or removed, or the branch changes.

If a machine's scaffold cannot be fetched, the page says so (GR4), and that
machine's traces are not drawn until its scaffold has loaded, since their
commits would have no position on the x-axis.


### GR4: Errors

When something the page needs cannot be fetched -- the suites, the branches,
the machine list, a test list, a scaffold, the data of the selected tests, a
baseline, or the regression annotations -- the page says what could not be
loaded, with a way to try again (see AR7), and keeps showing what it already
has: traces that are drawn stay drawn, and other machines and panels
are unaffected.


### GR5: Zoom Preservation During Progressive Loading

The chart is updated in place as the traces' data arrives. If the user zooms
into the chart while data is still loading, the zoom is preserved across
incremental updates. The x-axis range is always preserved (it was established by
the scaffold or by user zoom), until the scaffold itself changes, because the
branch changed, a machine was removed or a machine's scaffold has arrived, which
resets the zoom of every panel. A branch change resets the zoom even if its
scaffold is cached. Each panel's y-axis range is preserved only when the user
has explicitly zoomed it, and only until the metric at the panel's place
changes, since another metric has another scale; otherwise, it auto-ranges to
accommodate new data as it arrives. Adding a metric therefore keeps every
panel's zoom, whereas removing one resets the zoom of the panels below it,
which move up to places that showed other metrics. Double-clicking the chart
resets the zoom of every panel to the full range as usual.


### GR6: Test Selection Table

Below the chart, a table lists ALL tests matching the current filter, sorted
alphabetically by test name. One row per test name (not per test x machine
combination -- selecting a test plots it in every panel, on every active
machine). The table is part of the normal page flow (no scrollable container). A
message line above the rows says how many of the table's rows are selected, e.g.
"3 of 1200 tests selected". When the test filter is set, it counts the rows the
filter keeps and also gives the unfiltered total: "3 of 42 matching tests
selected · 1200 tests in total". When some selected tests do not match the
filter, it also says how many: "2 of 42 matching tests selected · 1200 tests in
total · 5 more hidden by the filter". When the URL does not reflect the
selection (see GR14), it then says so, and why on hover and to assistive
technology: "11 of 11 tests selected · too many to reflect in the URL". Last,
while selected tests' data is loading, it says so: "3 of 1200 tests selected ·
loading...". The message follows the filter as it changes. Each row has: a
checkbox cell (checked = selected/plotted), a color cell (a swatch of the test's
color, only when selected, empty otherwise; it has no shape, since shapes stand
for machines), and the test name.


### GR7: Selection Interactions

A header "check all" checkbox in the table header selects or deselects all
visible tests (tri-state over the visible tests: unchecked, indeterminate when
some are selected, checked when all are). Clicking a row toggles its selection
(and triggers data fetch if selecting). Shift-clicking selects a range of rows
(see AR10). A row's text can be selected, to copy the test's name, without
toggling the row (see AR26). Double-clicking a row isolates that test among the
visible ones: it deselects the other visible tests. Double-clicking the only
selected visible test selects every visible test again. None of these
interactions ever changes a test that the filter hides. Selected tests with data
still loading, on any machine and for any metric, show a loading indicator. The
chart has no legend of its own; the table, the machine chips (GR1) and the
panels' titles serve as one. Bidirectional hover highlighting: hovering a table
row highlights the corresponding chart trace(s), in every panel; hovering a
chart trace highlights the test's row, if the filter shows it. A test's baseline
lines (GR9) count as its traces for both. A selection of up to 10 tests is kept
in the URL, along with the rest of the page's state (see GR14).

At most 100 tests can be selected at once, including those the filter hides:
well before that, the chart is unreadable, and the data of thousands of tests is
more than the page can load. Once 100 tests are selected, the rows not selected
cannot be selected, and the header checkbox cannot select every visible test
when that would select more than 100. Each says why on hover. A click on a row,
a Shift-click range or a double-click that would select more than 100 tests
does nothing, not even moving the anchor (AR10). Instead, it says why beside
the row clicked, where the user is looking, and to assistive technology: how
many tests would then be selected, and that at most 100 can be. This takes
neither the focus nor the clicks on what it covers, and stays shown until the
next click anywhere or Escape, or until the selection or the rows shown
change.

Unlike the interactions above, "Deselect all" at the end of the message line
(GR6) deselects every selected test, those the filter hides included. It reads
as part of the message, and is shown while the message counts any selected
test. Unlike the header checkbox, it is available however many tests the table
lists, since deselecting is never refused. Once it is used, the focus moves to
the table, without scrolling the page.


### GR8: Client-Side Caching

While the page is open, it keeps what it has fetched: in the selected suite,
test names per machine and metric (all of them, filtered client-side), data per
branch, machine, metric and test, and scaffolds per branch and machine; and, for
each baseline, its machine's test names and its data per metric and test. In
particular:

- Changing the aggregation redraws the traces from the data already loaded,
  without fetching any again. Changing the test filter changes only the test
  table (GR1).
- Adding a machine fetches only that machine's data, while the other machines'
  traces stay displayed.
- Going back to a branch plotted before fetches neither its scaffolds nor its
  data again.
- Adding a metric fetches only that metric's test lists, data and regression
  annotations (GR15), while the other panels stay displayed. Removing a metric,
  adding it back or changing the order of the metrics fetches no test list and
  no data. The regression annotations are fetched as GR15 says: removing a
  metric may deselect tests (GR1), which asks again for the other metrics'
  annotations.


### GR9: Baselines

Users can overlay one or more baselines as horizontal dashed lines on the chart.
Each baseline is a (suite, machine, commit) tuple, allowing cross-suite
comparisons. The selector is the baseline panel, opened by a "+" button beside
the "Baselines" label, with cascading selectors: Suite (a dropdown over the test
suites defined on the instance, grouped by project; see AR22) -> Machine
(populated from the selected suite's machines endpoint, see AR18) -> Commit
(populated from the selected machine's commits of every branch via
`GET commits?machine={name}&sort=-ordinal`; see AR15). A baseline has no
position on the x-axis, so its commit may be on another branch than the one
plotted. Picking a commit adds the
baseline and closes the baseline panel; "+" closes it too. Added baselines
appear as removable chips labeled `{suite} › {machine} › {display_value}`, where
`{suite}` is the suite's full label (see AR22) and `display_value` the commit's
display value (see AR6), or the commit string until the display value is known,
followed, set apart as secondary, by the commit's branch, when it has one.
A baseline loaded from the URL is looked up like a commit given to the commit
picker: through `GET commits?machine={machine}&commit={commit}` in the
baseline's suite, which returns the commit, with its display value, only if the
machine has runs at it. If that lookup succeeds without returning it, the
baseline is unusable, and is dropped (see AR2 "State"). A baseline can also be
added from a point's details (GR11): the point's suite, machine and commit. Like
a commit picked in the baseline panel, it is not looked up (AR15): its point
shows that the machine has runs at the commit.

A baseline has no metric of its own: it is drawn in every panel, for the panel's
metric, provided that its suite declares that metric as a numeric metric with
the same `unit` (an unset unit matching only an unset one), as CP1 requires of a
metric compared across suites. A baseline may therefore be drawn in some panels
and not in others. Its data is fetched from its suite, for each selected metric
so declared -- no other metric is asked for, which the suite may not declare at
all -- and each selected test that the baseline's machine lists for that metric
there (`GET tests?machine={machine}&metric={metric}`, which never misses a test
with data), via
`GET /api/projects/{project}/suites/{suite}/series?machine={machine}&metric={metric}&test={test}&commit={commit}`.
A test that the list does not hold, such as one the baseline's suite does not
have, is not asked for, and has no line. As for the traces (GR2), deselecting a
test or removing a metric stops loading its data. In each panel it is drawn in,
a baseline renders as a horizontal dashed line per selected test, spanning the
full chart width, colored to match that test's traces. The baseline's Y value
for each test is computed with the same sample and run aggregation as the
traces (GR1), so that when the baseline's suite and machine are plotted and its
commit is on the x-axis, the dashed line meets that machine's trace at the
baseline commit. A baseline's line for a test is drawn once all of that test's
data for the panel's metric has arrived, never in part. Each panel's y-axis
range includes the baselines' lines in it. A baseline draws no line for a test
it has no data for. Hovering a dashed line shows a tooltip with: the baseline
suite, machine, commit, the commit's branch when it has one, test name, and
value, labelled with the panel's metric
as a point's is (GR10). A point on a dashed line keeps its tooltip and details
(GR10, GR11). Baselines are encoded in
the URL query string for shareability as `{project}/{suite}/{machine}/{commit}`,
by name (e.g.
`&baseline=llvm/nts/machine1/abc123&baseline=libcxx/benchmarks/machine2/def456`).
None of the four can contain a `/` (see D4, D7 and I1). If the URL names a
baseline twice, it is added once. A trace is drawn once its own data has
arrived, whether or not the baselines' has.


### GR10: Hover Behavior

Hover a data point: tooltip showing test name, machine label, commit,
aggregated value with its run count, and a last line saying that clicking the
point shows its details (GR11). The value is labelled with the panel's metric:
the metric's label (see AR6), then the value followed by the metric's unit
abbreviation, or by its unit when it has no abbreviation, and by nothing when
it has neither, as in "Execution Time: 0.412 s (3 runs)". The point details
(GR11), a baseline's tooltip (GR9) and a sample's tooltip (below) label their
value so too. The tooltip only appears when the
cursor is within a few pixels of a data point, so that tooltips are not sticky.
When hovering over a point that has more than one sample, its samples (see
GR1) are shown, before any aggregation, as a scatter of markers at the point's
x-position in its panel, in the same trace color but faded (opacity 0.3). This
scatter is computed lazily on hover and removed on unhover, unless the point's
details are open (see below). Showing it does not rescale the chart: a sample
outside the panel's y-axis range is not shown.

While the pointer is on a point of a trace, a thin vertical line, in a neutral
color that no other mark uses, spans every panel at the point's commit, so that
the same commit can be found in the other panels. It does not react to hover or
click, and goes away once the pointer leaves the point. Hovering anything else
-- a point on a baseline's line (GR9), which is not at a commit, a regression's
marker (GR15) or a marker of a point's scatter -- draws no such line.

While a point's details are open (GR11), its scatter stays shown, wherever the
pointer is, and is removed when they close. Hovering another point meanwhile
shows that point's scatter as well, as above. Hovering a marker of the open
point's scatter shows a tooltip with that sample's value and its run: the run's
measurement time and shortened UUID, as the details list them.


### GR11: Point Details

Clicking a data point opens a popover beside it, without covering its scatter
(GR10), which takes the focus and stays open as the pointer moves, so that its
links can be followed. It takes the place of the point's tooltip, which is
hidden until the pointer moves again. It shows:

- the test name;
- the machine, linking to its Machine Detail page;
- the commit, linking to its Commit Detail page, with its card (see AR21);
- the point's value and run count, labelled with the panel's metric (GR10);
- the point's runs, in the order they were measured, each with its measurement
  time, its shortened UUID linking to its Run Detail page, and the values of its
  samples (GR1), in ascending order and on one line. The list scrolls when it is
  long or wide;
- two links about the previous point of the same trace, the one at the nearest
  lower commit on the x-axis where this trace has a value in this panel, so that
  unlike the previous commit of Run Detail's "Compare with previous commit"
  (DT2), it always has data for the test. Both links are disabled (see AR8) at
  the first point of a trace. The links are:
  - "Compare prev", which leads to the Compare page set up to compare this point
    with the previous point. Side A is the previous point's commit, side B this
    point's commit, both in this suite and on this machine with all their runs,
    with the panel's metric, and with the Graph's sample and run aggregation,
    so that Compare's Value A and Value B are the two points' values.
  - "Diff prev on {label}" (see AR20), which leads to the changes between the
    two commits that "Compare prev" compares, the previous point's filling in
    `from`'s placeholders and this point's `to`'s. It is also disabled while
    the two commits cannot fill its template in, saying which commit has no
    usable value for which field.
- in a row below them, three buttons:
  - "Highlight commit", which adds the point's commit to the highlighted
    commits (GR16). It is disabled, with the reason, when the maximum number of
    commits is already highlighted. When the point's commit is already
    highlighted, the button is "Remove highlight" instead, and removes it.
    Either way, the popover stays open and the button keeps the focus.
  - "Add baseline", which adds the point's suite, machine and commit as a
    baseline (GR9). When it is already a baseline, the button is "Remove
    baseline" instead, and removes it. Either way, the popover stays open and
    the button keeps the focus.
  - "Create regression", which gives way to a form below the row that creates a
    regression in this suite, attributed to the point's commit, with a single
    indicator naming the point's machine and test and the panel's metric. The
    form asks only for the regression's title, which may be left empty: the
    regression otherwise has E8's default state, and can be completed on its
    Regression Detail page (DT4). The form opens with the focus in its empty
    input, and is used as an inline edit is (AR12): whitespace at either end of
    the title is ignored, so that a title of only whitespace is none; Enter or
    its Create button creates the regression; nothing in the form can be used
    while it is being created; and Escape or its Cancel button closes the form,
    forgetting its title, gives the focus back to "Create regression", and
    leaves the popover open. It is a form (see AR2 "State"). Creating the
    regression needs `triage` scope (see AR17). Once it is created, the form
    gives way to "Regression created: " followed by a link to its Regression
    Detail page, whose text is its title, or its shortened UUID when it has
    none, and which takes the focus. When regression annotations are shown, the
    chart marks it at once (GR15), whether or not the popover is still open. If
    creating it fails, the form says why and keeps the title typed, and the
    focus stays where it was.

While it is open, the popover follows its point -- as more data arrives or a
baseline changes the y-axis range, the chart is resized or the page scrolls --
and updates its contents as the data arrives. It closes on Escape, unless the
commit's card is open, which Escape then closes alone (see AR21), or Escape is
pressed in its "Create regression" form, which closes alone; on its close
button; on a click anywhere but on it, a marker of its point's scatter or its
commit's card; and on any change to the chart other than data arriving, such as
a zoom or pan, or a change to the branch, selected tests, machines, metrics,
aggregation or regression annotation mode, and once its point is no longer
drawn. A change
to the baselines (GR9) or the highlighted commits (GR16) does not close it:
neither changes which point it is about.
Moving the focus out of it does not close it. A click on another point opens
that point's popover instead.
Clicking anything else on the chart does what its own section says (GR15), or
nothing.


### GR12: Empty State

When a panel has no point to draw, while neither the branches nor any scaffold,
nor any of its metric's test lists or of the data of the selected tests for it,
is loading or has failed to load -- before a machine and a metric are chosen,
when no test is selected, or when the selected tests have no data for its
metric on the selected machines -- the panel displays an overlay "No data to
plot" centered on it, preserving the x-axis scaffold, if there is one, so the
user can see the commit range.
Baseline lines (GR9), regression annotations (GR15) and the highlighted commits
(GR16) are not points.


### GR13: API Calls

- `GET branches` (the branch plotted, and its selector)
- `GET series?machine={name}&metric=...&test={test}&branch={branch}&has_ordinal=true`
  (or `has_branch=false` in place of `branch=`; one per selected test, metric
  and machine, on the branch plotted)
- `GET series?machine={name}&metric=...&test={test}&commit={value}` in a
  baseline's suite (baseline data, one per baseline, metric it is drawn for,
  and selected test its machine lists; see GR9)
- `GET tests?machine=...&metric=...` (test name discovery, one per selected
  machine and metric, and in a baseline's suite, the tests its machine lists)
- `GET commits?machine={name}&branch={branch}&has_ordinal=true&sort=ordinal`,
  or with `has_branch=false` in place of `branch=` (x-axis scaffold, per
  machine, on the branch plotted)
- `GET commits?machine={name}&sort=-ordinal&search=...` (baseline commit picker)
- `GET commits?machine={name}&commit={value}` (baselines loaded from the URL)
- `GET machines` (machine combobox, and the baseline panel's machines)
- `GET /api/projects` (suite selector, and the selected suite's metrics)
- `POST regressions/indicators/query` and `GET regressions` (regression
  annotations, one of each per selected metric; see GR15)
- `POST regressions` (creating a regression from a point; see GR11)


### GR14: URL State

`?project={p}&suite={s}&branch={name}&machine={name}&machine={name2}&metric={name}&metric={name2}&test_filter={text}&test_filter_regex=true&test={name}&test={name2}&run_agg={fn}&sample_agg={fn}&regressions={mode}&baseline={project}/{suite}/{machine}/{commit}&baseline={project2}/{suite2}/{machine2}/{commit2}&highlight={commit}&highlight={commit2}`

`branch` names the branch plotted (GR1), and is empty for the commits without a
branch, since a branch name never is (see E3). Without it, the page plots the
suite's default branch (AR25). A link to the page about a commit, such as
Regression Detail's (DT4) and Compare's (CP3), or from a page showing a branch,
such as a Dashboard card's (DA2), names the branch when it knows it, empty or
not, rather than leaving it to the default, which may be another; otherwise it
leaves it out. Links about no branch in particular, such as the navigation
bar's (AR4) and Machine Detail's (DT1), leave it out too.

`metric` is repeated once per metric, in the order of the panels (GR1), from the
top, and a page loaded from the URL stacks its panels in that order. A URL
naming a single metric, as the links of other pages do, plots it in a single
panel. A `metric` that the suite does not declare as numeric is dropped, and if
the URL names a metric twice, it is added once.

`test` is present only while at most 10 tests are selected: with more, the URL
holds no `test` at all, and the page says that the URL does not reflect the
selection. `test_filter_regex=true` turns on the test filter's regex mode (see
AR9). On load, `test_filter` filters the test table as if it had been typed, and
a `test` that none of the test lists for the selected machines and metrics holds
is dropped. A `test` that does not match the filter stays selected (see GR1). Of
a URL naming more than 100 tests, which the page never writes, only the first
100 are selected (see GR7), before any of them is dropped.


### GR15: Regression Annotations

A dropdown toggle "Regressions: Off | Active | All" (default Off) in the
controls panel. "Active" covers the regressions still being worked on
(`detected` and `confirmed`, see E8), and "All" covers every state. When
enabled, a vertical dashed line is drawn in each panel at the commit of each
regression with an indicator naming one of the plotted machines, the panel's
metric, and one of the selected tests. A regression with indicators on several
of the selected metrics is therefore drawn in each of their panels. Lines are
color-coded by state: red for `confirmed`, yellow for `detected`, and gray for
the resolved states (`not_to_be_fixed`, `fixed` and `false_positive`). The line
itself is not hovered, so that the points along it can be: each line has a
marker of its color at the top of its panel, stacked downwards when several
regressions share a commit. A regression affects a selected test in a panel when
one of its indicators names the test, a plotted machine and the panel's metric.
Hovering a marker shows the regression title and which of the selected tests it
affects in that panel (the first ten, and how many others), and a last line
saying that clicking the marker shows the regression's details. Clicking it
opens a popover beside it, which behaves as a point's does (GR11): it shows the
regression's title, its UUID (shortened, see AR6, and linking to its Regression
Detail page), its state (as a colored badge), its commit (linking to its Commit
Detail page, with its card; see AR21), its bug (see AR6), or `--` when it has
none, when it was created, and the selected tests it affects in that panel. One
popover is open at a time, a point's or a regression's. A regression with no
commit, or whose commit is not on the x-axis scaffold (GR3), has no position on
the chart and is not drawn. The selected mode is persisted in the URL as
`regressions={off|active|all}`.

The matching indicators come from the indicator lookup
(`POST /regressions/indicators/query`; see E8), given the plotted machines, a
metric, the selected tests and the mode's states, once for each selected metric.
That lookup names each regression by UUID only; their title, state and commit
come from the regression list (`GET /regressions`) in the mode's states with an
indicator naming the metric, joined on the UUID, once for each selected metric
too. Adding a metric asks only about that metric, whereas a change to the
machines or the selected tests asks the indicator lookup again about every
metric.


### GR16: Highlighted Commits

Highlighting a commit shows where it is in the history. A commit is highlighted
from a point's details (GR11), or by a link from another page, such as Compare's
"View on graph" (CP3). At most 10 commits are highlighted at once. They are kept
in the URL as `highlight={commit}`, one parameter per commit, in the order they
were highlighted.

Each highlighted commit is marked by:

- A see-through vertical band at the commit, spanning every panel under the
  traces. All bands have the same color, which no regression annotation uses
  (GR15). The band's width is a fixed number of pixels, so that it stays visible
  both at the full range of a long history and when zoomed in. A regression's
  line at the same commit is drawn over it.
- An open circle around each drawn trace's point at the commit, in every panel,
  in the trace's color, so that the point stands out when the band covers
  several commits. A trace with no value at the commit has no circle. The
  circles fade with their trace when a test row is hovered (GR7).

The bands and circles don't react to hover or click: the points under them keep
their tooltips and details (GR10, GR11). A commit's band and circles are drawn
only while the commit is on the x-axis (GR3), like regression annotations.
Highlighted commits are not points: they don't affect the empty state (GR12),
and contribute no values to the y-axis range.

While a suite is selected, the controls show a removable chip for each
highlighted commit: "Highlighted: {display value}". The display value comes from
the x-axis, so while the commit is not on the x-axis, the chip shows the commit
string instead.

Highlighted commits are kept as given, without being looked up, even if the
suite has no such commit. This is an exception to AR2 "State": whether a commit
is drawn depends on the x-axis, which changes with the machines and the branch:
a commit of another branch than the one plotted is not drawn. The highlighted
commits change only through their chips, a point's details (GR11), or a suite
change (GR1). If the URL names a commit twice, it is highlighted once. If it
names more than 10 commits, which the page never does itself, only the first 10
are highlighted.
