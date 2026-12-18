/**
 * The Compare page (CP1-CP7), against the seeded libcxx history: the real machines measured every
 * synthetic commit, three samples per test and run.
 */

import type { APIRequestContext, Locator, Page } from '@playwright/test'
import type { components } from '../client/src/api/schema.d.ts'
import { comparePath, suitePath } from '../client/src/paths.ts'
import {
  AB,
  AB_COMMITS,
  AB_MACHINE,
  AB_ZERO_COMMITS,
  CODE_SIZE,
  CODE_SIZE_COMMITS,
  CODE_SIZE_MACHINE,
} from '../tools/seed.ts'
import { EXPERIMENT, HARDENED, LINUX, PROFILED_TEST, UNTRACKED } from '../tools/synthetic.ts'
import { cardOf } from './cards.ts'
import { expect, json, profiledRun, test } from './fixtures.ts'
import { ownSuite } from './own-suite.ts'
import { pickOption, pickSuggestion, pickSuite, selectButton, typeInto } from './select.ts'
import { plotOf, pointOf, type PlotDiv } from './plot.ts'
import { column, rows, table } from './tables.ts'
import { clickText, dragAcross, selectedText } from './text-selection.ts'

type Schemas = components['schemas']

/** The controls of `side`, whose fields are named without it: "Suite", "Machine", "Commit". */
function sideOf(page: Page, side: 'A' | 'B') {
  return page.getByRole('region', { name: new RegExp(`^Side ${side} `) })
}

/** The ⓘ of `side`, which gives the card of its commit (CP1). */
function commitButton(page: Page, side: 'A' | 'B') {
  return sideOf(page, side).getByRole('button', { name: /^Commit / })
}

/** The CSS `position` of `cell`, which is `sticky` for a cell kept in view (CP2 "Width"). */
const positionOf = (cell: Locator) =>
  cell.evaluate((element) => getComputedStyle(element).position)

/**
 * The tests of the rows of `comparison` highlighted (CP5): those whose background differs from the
 * geomean's, which is never highlighted.
 */
function highlightedRows(comparison: Locator) {
  return rows(comparison).evaluateAll((all) => {
    const background = (row: Element) => getComputedStyle(row).backgroundColor
    const usual = background(all[0])
    return all.filter((row) => background(row) !== usual).map((row) => row.children[1].textContent)
  })
}

/** Each test's cell in the column at `index` of `comparison`: Delta % is 5, Status 7. */
async function cellsByTest(comparison: Locator, index: number): Promise<Record<string, string>> {
  const tests = await column(comparison, 1)
  const shown = await column(comparison, index)
  return Object.fromEntries(tests.map((name, i) => [name, shown[i]]))
}

/**
 * What the chart draws: each trace's name and heights, the labels of the off-scale areas, the
 * y-axis's ticks and its range (CP3).
 */
function drawnOn(page: Page) {
  type Drawn = PlotDiv & {
    _fullLayout: { annotations: { text: string }[]; yaxis: { tickvals: number[] } }
  }
  return plotOf(page).evaluate((element) => {
    const { _fullData: data, _fullLayout: layout } = element as Drawn
    return {
      traces: data.map((trace) => ({ name: trace.name, y: trace.y })),
      labels: layout.annotations.map((annotation) => annotation.text),
      ticks: layout.yaxis.tickvals,
      range: layout.yaxis.range,
    }
  })
}

/** Whether what is drawn at each of `points`, in the page's viewport, is part of `element`. */
function drawsAt(element: Locator, points: { x: number; y: number }[]) {
  return element.evaluate(
    (root, points) =>
      points.map(({ x, y }) => {
        const hit = document.elementFromPoint(x, y)
        return hit !== null && root.contains(hit)
      }),
    points,
  )
}

/**
 * How far the page has scrolled, and for the open list of suggestions, how far it can scroll and
 * how far it is from its end, or null while none is open. What scrolls the list is the listbox or a
 * box holding it, the nearest of them whose overflow is `auto` or `scroll`. Self-contained, to run
 * in the page.
 */
function scrollState() {
  let box = document.querySelector('[role="listbox"]')
  while (box && !['auto', 'scroll'].includes(getComputedStyle(box).overflowY)) {
    box = box.parentElement
  }
  if (!box) return { page: window.scrollY, list: null }
  const max = box.scrollHeight - box.clientHeight
  return { page: window.scrollY, list: { max, toEnd: max - box.scrollTop } }
}

/** The two newest commits `machine` has runs at, by ordinal: the older first. */
async function newestCommits(request: APIRequestContext, machine = LINUX) {
  const path =
    `/api/projects/libcxx/suites/benchmarks/commits?machine=${machine}&sort=-ordinal&limit=2`
  const { items } = await json<Schemas['CommitCursorPage']>(request, path)
  return [items[1], items[0]]
}

test('compares the runs of two commits the URL names', async ({ page, request }) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )

  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  expect(await rows(comparison).count()).toBeGreaterThan(10)
  // Every test has a value on both sides, so each has a status other than N/A. Status is the
  // column after the checkboxes and the six others.
  const statuses = await column(comparison, 7)
  const comparable = ['Improved', 'Regressed', 'Unchanged', 'Inconclusive']
  expect(statuses.slice(1).every((status) => comparable.includes(status))).toBe(true)
  await expect(page.getByRole('list', { name: 'Summary' })).toContainText('Only in A 0')
  // A bar per compared test.
  const drawn = () =>
    plotOf(page).evaluate((element) => (element as PlotDiv)._fullData?.[0]?.y.length ?? 0)
  await expect.poll(drawn).toBe((await rows(comparison).count()) - 1)
  // The columns fit, so none sticks: sticky cells by the thousand are slow to scroll past.
  const box = comparison.locator('xpath=..')
  expect(await box.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  const cells = rows(comparison).nth(1).locator('td')
  expect(await positionOf(cells.nth(0))).toBe('static')
  expect(await positionOf(cells.nth(1))).toBe('static')
})

test('classifies the tests of commits measured more than once from their runs (CP2)', async ({
  page,
  request,
}) => {
  // The newest commit LINUX measured twice, against the experiment, measured twice too.
  const path = `/api/projects/libcxx/suites/benchmarks/commits?machine=${LINUX}&sort=-ordinal`
  const { items } = await json<Schemas['CommitCursorPage']>(request, path)
  let twice: string | undefined
  for (const { value } of items) {
    const runs = await json<Schemas['RunCursorPage']>(
      request,
      `/api/projects/libcxx/suites/benchmarks/runs?machine=${LINUX}&commit=${value}`,
    )
    if (runs.items.length > 1) {
      twice = value
      break
    }
  }
  expect(twice).toBeDefined()
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${twice}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${EXPERIMENT}` +
      '&metric=execution_time',
  )

  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  const statuses = (await column(comparison, 7)).slice(1)
  expect(statuses.some((status) => status !== 'Inconclusive')).toBe(true)
})

test('compares a deterministic metric exactly, with a run on each side (CP1, CP2, CP4)', async ({
  page,
}) => {
  const [first, second] = CODE_SIZE_COMMITS
  const side = (commit: string) => ({ suite: CODE_SIZE, machine: CODE_SIZE_MACHINE, commit })
  await page.goto(comparePath(side(first), side(second), { metric: 'code_size' }))

  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  const statuses = () => cellsByTest(comparison, 7)
  expect(await statuses()).toEqual({
    Geomean: 'Regressed',
    'std::vector<int>::push_back': 'Unchanged',
    'std::sort<int*>': 'Improved',
    'std::string::find': 'Regressed',
    // +0.05%, far below the margin, which plays no part.
    'std::regex_match': 'Regressed',
    // From and to 0, compared like any other value.
    'std::optional<int>::value': 'Improved',
    'std::bit_cast<float>': 'Regressed',
    'std::monostate::operator==': 'Unchanged',
    'std::any_cast<int>': 'N/A',
    'std::flat_map<int,int>::find': 'N/A',
  })
  // A zero baseline's Delta % is infinite, or 0 if nothing changed.
  expect(await cellsByTest(comparison, 5)).toMatchObject({
    'std::bit_cast<float>': '+∞%',
    'std::monostate::operator==': '0.00%',
  })
  const appeared = rows(comparison).filter({ hasText: 'std::bit_cast<float>' })
  await expect(appeared.getByText('Regressed')).toHaveAttribute(
    'title',
    'Compared exactly: the metric is deterministic',
  )
  await expect(page.getByRole('list', { name: 'Summary' }).getByRole('listitem')).toHaveText([
    'Improved 2 (28.6%)',
    'Regressed 3 (42.9%)',
    'Unchanged 2 (28.6%)',
    'Inconclusive 0 (0%)',
    'Only in A 1',
    'Only in B 1',
  ])
  // What only a comparison from intervals uses is disabled, saying why.
  const margin = page.getByRole('textbox', { name: 'Margin' })
  const hide = page.getByRole('checkbox', { name: 'Hide inconclusive' })
  for (const control of [margin, selectButton(page, 'Confidence'), hide]) {
    await expect(control).toBeDisabled()
    await expect(control).toHaveAccessibleDescription(/^Disabled: .*deterministic metric/)
  }

  // A metric that varies from run to run needs more than a run on each side.
  await pickOption(page, 'Metric', 'Compile Time')
  await expect(margin).toBeEnabled()
  await expect(hide).toBeEnabled()
  await expect
    .poll(async () => {
      const tests = Object.entries(await statuses()).filter(([name]) => name !== 'Geomean')
      return [...new Set(tests.map(([, status]) => status))].sort()
    })
    .toEqual(['Inconclusive', 'N/A'])
})

test('draws the tests from or to 0 off-scale, a shadow\'s points too (CP3, CP8)', async ({ page }) => {
  const [first, second, third] = CODE_SIZE_COMMITS
  const side = (commit: string) => ({ suite: CODE_SIZE, machine: CODE_SIZE_MACHINE, commit })
  const { project, suite } = CODE_SIZE
  await page.goto(
    `${comparePath(side(first), side(second), { metric: 'code_size' })}` +
      `&shadow=${project}/${suite}/${CODE_SIZE_MACHINE}/${third}`,
  )
  await expect(page.getByRole('list', { name: 'Shadows' })).toContainText('· 7 tests')

  const drawn = () => drawnOn(page)
  await expect.poll(async () => (await drawn()).traces.map((trace) => trace.name)).toEqual([
    'comparison',
    'shadow 1',
  ])
  const { traces, labels, ticks, range } = await drawn()
  // Removed first, added last, every other test, 0 to 0 included, within the finite scale.
  const [bars, line] = traces.map((trace) => trace.y)
  expect(bars).toHaveLength(7)
  const height = bars.at(-1)!
  expect(bars[0]).toBe(-height)
  const finite = bars.slice(1, -1).map(Math.abs)
  expect(Math.max(...finite)).toBeLessThan(height)
  expect(finite).toContain(0)
  // The shadow's points beyond it share the bars' height: one more removed at the third commit.
  expect(line.slice(0, 2)).toEqual([-height, -height])
  expect(line.at(-1)).toBe(height)
  expect(labels).toEqual(['from 0', 'to 0'])
  // No tick beyond the largest finite change, the axis fitting the off-scale areas.
  expect(Math.max(...ticks.map(Math.abs))).toBeLessThanOrEqual(Math.max(...finite))
  expect(range[0]).toBeLessThan(-height)
  expect(range[1]).toBeGreaterThan(height)
  // The off-scale bars are hatched, the others plain.
  const fills = await plotOf(page)
    .locator('.barlayer .point path')
    .evaluateAll((paths) => paths.map((path) => getComputedStyle(path).fill))
  expect(fills.map((fill) => fill.startsWith('url('))).toEqual(
    bars.map((y) => Math.abs(y) === height),
  )

  // Hovered half way up, an off-scale bar gives its values as the table does, and its details.
  const halfway = (index: number) => pointOf(page, 0, index, 0.5)
  const label = page.locator('.hoverlayer .hovertext')
  await plotOf(page).hover({ position: await halfway(6) })
  await expect(label).toContainText('std::bit_cast<float>')
  await expect(label).toContainText('Ratio: N/A')
  await expect(label).toContainText('Delta %: +∞%')
  await expect(label).toContainText('Status: Regressed, compared exactly')
  await plotOf(page).hover({ position: await halfway(0) })
  await expect(label).toContainText('Ratio: 0.0000')
  await expect(label).toContainText('Delta %: -100.00%')
  await plotOf(page).click({ position: await halfway(0) })
  await expect(page.getByRole('dialog', { name: 'std::optional<int>::value' })).toBeFocused()
  await page.keyboard.press('Escape')

  // Compile times go to and from 0 too, but are not compared exactly: with a run on each side,
  // the tests from or to 0 are drawn, inconclusive.
  await pickOption(page, 'Metric', 'Compile Time')
  await expect.poll(async () => (await drawn()).traces[0].y.length).toBe(7)
  const compiled = await drawn()
  expect(compiled.labels).toEqual(['from 0', 'to 0'])
  expect(compiled.traces[1].y).toHaveLength(7)
  await plotOf(page).hover({ position: await halfway(0) })
  await expect(label).toContainText('std::optional<int>::value')
  await expect(label).toContainText('Status: Inconclusive, only 1 run on each side')
})

test('compares the tests with runs of 0 from the interval of their difference (CP2, CP3, CP4)', async ({
  page,
}) => {
  const side = (commit: string) => ({ suite: AB, machine: AB_MACHINE, commit })
  const path = comparePath(side(AB_ZERO_COMMITS.base), side(AB_ZERO_COMMITS.change), {
    metric: 'execution_time',
  })
  await page.goto(path)

  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  expect(await cellsByTest(comparison, 7)).toEqual({
    // Over iota, count and push_back, the tests without a value of 0: iota doubles.
    Geomean: 'Regressed',
    'std::fill_n(char*)/64': 'Regressed',
    'std::vector<int>::clear/1024': 'Improved',
    'std::destroy(int*)/1024': 'Unchanged',
    // Side B is mostly 0 too, with a few ticks: not told from noise.
    'std::uninitialized_default_construct(int*)/1024': 'Inconclusive',
    // A run of 0 among side A's: doubled, then about 4% up, which may or may not be beyond 5%.
    'std::iota(int*)/1024': 'Regressed',
    'std::count(int*)/1024': 'Inconclusive',
    'std::vector<int>::push_back/1024': 'Unchanged',
  })
  const titleOf = (test: string) =>
    rows(comparison).filter({ hasText: test }).locator('[title]').last()
  await expect(titleOf('std::fill_n(char*)/64')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[\+[\d.]+e-9, \+[\d.]+e-9\]: a change from 0 exceeds any margin$/,
  )
  // To 0, against the margin from side A's mean.
  await expect(titleOf('std::vector<int>::clear/1024')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[-[\d.]+e-9, -[\d.]+e-9\]: over the 5% margin$/,
  )
  await expect(titleOf('std::destroy(int*)/1024')).toHaveAttribute(
    'title',
    '90% CI of the difference is [0, 0]: no change',
  )
  await expect(titleOf('std::uninitialized_default_construct(int*)/1024')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[-[\d.]+e-\d+, \+[\d.]+e-9\]: may or may not be a change$/,
  )
  await expect(titleOf('std::iota(int*)/1024')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[\+[\d.]+e-9, \+[\d.]+e-9\]: over the 5% margin$/,
  )
  await expect(titleOf('std::count(int*)/1024')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[-[\d.]+e-\d+, \+[\d.]+e-9\]: may or may not exceed the 5% margin$/,
  )
  await expect(page.getByRole('list', { name: 'Summary' }).getByRole('listitem')).toHaveText([
    'Improved 1 (14.3%)',
    'Regressed 2 (28.6%)',
    'Unchanged 2 (28.6%)',
    'Inconclusive 2 (28.6%)',
    'Only in A 0',
    'Only in B 0',
  ])

  // Every test is drawn, the three from or to 0 off-scale.
  await expect
    .poll(async () => {
      const { traces, labels } = await drawnOn(page)
      return { bars: traces[0].y.length, labels }
    })
    .toEqual({ bars: 7, labels: ['from 0', 'to 0'] })

  // No CI, which would be a percentage change, but the p-value of the difference, and the interval
  // of the difference on hover of the CI's N/A.
  await page.goto(`${path}&columns=ci&columns=pvalue`)
  await expect(rows(comparison).first()).toContainText('Geomean')
  expect((await cellsByTest(comparison, 7))['std::iota(int*)/1024']).toBe('N/A')
  expect((await cellsByTest(comparison, 8))['std::iota(int*)/1024']).toMatch(/^\d/)
  const ci = rows(comparison).filter({ hasText: 'std::iota(int*)/1024' }).locator('td').nth(7)
  await expect(ci.locator('[title]')).toHaveAttribute(
    'title',
    /^90% CI of the difference is \[\+[\d.]+e-9, \+[\d.]+e-9\]$/,
  )
})

test('compares the samples of runs that declare them independent, one run a side (CP1, CP2)', async ({
  page,
}) => {
  const side = (commit: string) => ({ suite: AB, machine: AB_MACHINE, commit })
  await page.goto(
    comparePath(side(AB_COMMITS.base), side(AB_COMMITS.first), { metric: 'execution_time' }),
  )

  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  // Every run of each side's commit declares its samples independent: the header says so, once.
  for (const letter of ['A', 'B'] as const) {
    const runs = sideOf(page, letter)
    await expect(
      runs.getByRole('checkbox', { name: 'Select all runs, independent samples' }),
    ).toBeVisible()
    await expect(runs.getByRole('checkbox', { name: /^Run \w+$/ })).toHaveCount(1)
    await expect(runs.getByText('independent samples')).toHaveAttribute(
      'title',
      /^Every run of this commit declares its samples independent/,
    )
  }
  // The tests' statuses, without the geomean's.
  const statuses = async () =>
    Object.fromEntries(
      Object.entries(await cellsByTest(comparison, 7)).filter(([name]) => name !== 'Geomean'),
    )
  expect(await statuses()).toEqual({
    'std::sort(vector<int>)/4096': 'Improved',
    'std::find(vector<char>)/1024': 'Improved',
    'std::map<int,int>::insert/1024': 'Regressed',
    'std::string::append/64': 'Regressed',
    'std::vector<int>::push_back/1024': 'Unchanged',
    'std::unordered_map<int,int>::find/1024': 'Unchanged',
    'std::to_chars(int)/1': 'Inconclusive',
    'std::stable_sort(vector<int>)/8192': 'Inconclusive',
  })
  const sorted = rows(comparison).filter({ hasText: 'std::sort(vector<int>)/4096' })
  await expect(sorted.getByText('Improved')).toHaveAttribute(
    'title',
    /^90% CI is \[.*\] from samples: over the 5% margin$/,
  )
  // A p-value needs no second run on a side.
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('checkbox', { name: 'P-value at most' })).toBeEnabled()
  await page.keyboard.press('Escape')

  // A run of the second revision does not declare its samples independent: the CI then comes from
  // the runs' values, of which side A has only one, until that run is deselected.
  await page.goto(
    comparePath(side(AB_COMMITS.base), side(AB_COMMITS.second), { metric: 'execution_time' }),
  )
  await expect(rows(comparison).first()).toContainText('Geomean')
  // Only one of its runs declares it: that run is marked, and the header no longer is.
  const second = sideOf(page, 'B')
  await expect(
    second.getByRole('checkbox', { name: 'Select all runs', exact: true }),
  ).toBeVisible()
  await expect(
    second.getByRole('checkbox', { name: /^Run \w+, independent samples$/ }),
  ).toHaveCount(1)
  await expect(second.getByText('independent samples')).toHaveAttribute(
    'title',
    /^This run declares its samples independent/,
  )
  await expect.poll(async () => new Set(Object.values(await statuses()))).toEqual(
    new Set(['Inconclusive']),
  )
  await expect(rows(comparison).nth(1).getByText('Inconclusive')).toHaveAttribute(
    'title',
    'Only 1 run on side A: a CI needs at least 2 runs on each side, since not every selected run ' +
      'declares its samples independent',
  )
  await sideOf(page, 'B').getByRole('checkbox', { name: /^Run \w+$/ }).click()
  await expect
    .poll(async () => (await statuses())['std::sort(vector<int>)/4096'])
    .toBe('Improved')
})

test("gives each side's commit card from its ⓘ, and links the changes from A to B (CP1)", async ({
  page,
  request,
}) => {
  const [older, newer] = await newestCommits(request)
  // To let time pass for the card without waiting for it.
  await page.clock.install()
  // Side A newer than side B: the changes are still from A to B.
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${newer.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${older.value}`,
  )

  const github = 'https://github.com/llvm/llvm-project'
  const changes = page.getByRole('main').getByRole('link', { name: /^Diff on GitHub: / })
  await expect(changes).toHaveAttribute('href', `${github}/compare/${newer.value}...${older.value}`)
  await expect(changes).toHaveAttribute('target', '_blank')

  // The commit's card (AR21), which hovering its ⓘ opens.
  const info = commitButton(page, 'B')
  await info.hover()
  const card = await cardOf(page, info)
  await expect(card.getByRole('link', { name: older.value, exact: true })).toHaveAttribute(
    'href',
    `/projects/libcxx/suites/benchmarks/commits/${older.value}`,
  )

  // Clicking it keeps the card open, rather than lead anywhere.
  await info.click()
  await expect(info).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('heading', { level: 1 }).hover()
  await page.clock.runFor(1000)
  await expect(card).toBeVisible()
  await expect(page).toHaveURL(/^[^#]*\/compare\?/)
  await info.click()
  await expect(card).toBeHidden()

  // The card leads to the commit's page.
  await info.click()
  await card.getByRole('link', { name: older.value, exact: true }).click()
  await expect(page).toHaveURL(`/projects/libcxx/suites/benchmarks/commits/${older.value}`)
})

test('the card a side’s ⓘ keeps open follows it from the keyboard (CP1, AR21)', async ({
  page,
  request,
}) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}`,
  )
  const info = commitButton(page, 'B')
  const picker = sideOf(page, 'B').getByRole('combobox', { name: 'Commit' })
  await expect(picker).toHaveValue(/.+/)

  // From the keyboard alone: Tab leads into the card, and Escape closes it, back to the ⓘ.
  await info.focus()
  await page.keyboard.press('Enter')
  const card = await cardOf(page, info)
  const pageLink = card.getByRole('link', { name: newer.value, exact: true })
  await page.keyboard.press('Tab')
  await expect(pageLink).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
  await expect(info).toBeFocused()

  // Opened on hover, then kept open with a click, while something else had the focus.
  await page.getByRole('combobox', { name: 'Machine' }).first().focus()
  await info.hover()
  await expect(await cardOf(page, info)).toBeVisible()
  await info.click()
  await page.keyboard.press('Tab')
  await expect(pageLink).toBeFocused()
  // Shift+Tab goes back to the ⓘ, with the card still open.
  await page.keyboard.press('Shift+Tab')
  await expect(info).toBeFocused()
  await expect(card).toBeVisible()
  // Tab past the card goes on to what follows the ⓘ, the picker, and closes the card.
  // Whether the card, which closes once the focus leaves it, holds the focus.
  const id = await info.getAttribute('aria-details')
  const inCard = () =>
    page.evaluate((id) => !!document.getElementById(id!)?.contains(document.activeElement), id)
  await page.keyboard.press('Tab')
  for (let stops = 0; stops < 10 && (await inCard()); stops++) await page.keyboard.press('Tab')
  await expect(picker).toBeFocused()
  await expect(card).toBeHidden()

  // A press outside it closes it, leaving the focus where the press put it.
  await info.click()
  await page.keyboard.press('Tab')
  await expect(pageLink).toBeFocused()
  await picker.click()
  await expect(picker).toBeFocused()
  await expect(card).toBeHidden()
})

test('highlights the row of the bar hovered on the chart (CP5)', async ({ page, request }) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )
  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')

  await plotOf(page).hover({ position: await pointOf(page, 0, 0) })
  const label = page.locator('.hoverlayer .hovertext')
  await expect(label).toBeVisible()
  const highlighted = () => highlightedRows(comparison)
  await expect.poll(highlighted).toHaveLength(1)
  await expect(label).toContainText((await highlighted())[0]!)
})

test("selects a test's name without hiding the test, which a click on the name does (AR10, CP2)", async ({
  page,
  request,
}) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )
  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  // The first test's name, after the geomean's row and the test's checkbox.
  const name = rows(comparison).nth(1).locator('td').nth(1)
  const test = (await name.textContent())!
  const box = comparison.getByRole('checkbox', { name: `Show ${test}`, exact: true })

  await dragAcross(name)
  expect(await selectedText(page)).toBe(test)
  await expect(box).toBeChecked()

  await clickText(name)
  await expect(box).not.toBeChecked()
  expect(await selectedText(page)).toBe('')
})

test("shows a bar's details, linking to the test's history on the Graph page (CP3)", async ({
  page,
  request,
}) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )
  await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')

  const position = await pointOf(page, 0, 0)
  const label = page.locator('.hoverlayer .hovertext')
  const comparison = table(page, 'Comparison')
  await plotOf(page).hover({ position })
  await expect(label).toContainText('Click for details')
  await expect.poll(() => highlightedRows(comparison)).toHaveLength(1)
  await plotOf(page).click({ position })
  const details = page.getByRole('dialog')
  await expect(details).toBeFocused()
  // The details take the place of Plotly's label, and its row is no longer highlighted (CP5).
  await expect(label).toHaveCount(0)
  await expect.poll(() => highlightedRows(comparison)).toEqual([])
  const test = (await details.getAttribute('aria-label'))!

  // Each side's run, three samples of the test on one line.
  for (const side of ['A', 'B']) {
    const runs = details.getByRole('table', { name: `Side ${side} runs` })
    await expect(runs.getByRole('link')).toHaveCount(1)
    const samples = runs.getByRole('cell').last()
    await expect(samples).toHaveText(/^[^·]+ · [^·]+ · [^·]+$/)
    const lines = await samples.evaluate((cell) => {
      const range = document.createRange()
      range.selectNodeContents(cell)
      return range.getClientRects().length
    })
    expect(lines).toBe(1)
  }
  const valueB = await details.getByRole('definition').nth(1).textContent()

  // Side B selects its commit's every run: the Graph's point at its commit is Value B. The link
  // highlights both sides' commits, on the same machine, once known to have an ordinal (CP3).
  const graphLink = details.getByRole('link', { name: 'View on graph' })
  await expect(graphLink).toHaveAttribute('href', /&highlight=/)
  await graphLink.click()
  await expect(page).toHaveURL(/\/graph\?/)
  expect([...new URL(page.url()).searchParams]).toEqual([
    ['project', 'libcxx'],
    ['suite', 'benchmarks'],
    ['branch', ''],
    ['machine', LINUX],
    ['metric', 'execution_time'],
    ['test', test],
    ['highlight', older.value],
    ['highlight', newer.value],
  ])
  await expect(table(page, 'Tests').getByRole('checkbox', { name: test, exact: true })).toBeChecked()
  const pointAtB = () =>
    plotOf(page).evaluate((element, commit) => {
      type Drawn = PlotDiv & { _fullData: { customdata: string[][] }[] }
      const trace = (element as Drawn)._fullData?.[0]
      const index = trace?.x.indexOf(commit) ?? -1
      return index < 0 ? null : trace!.customdata[index][1]
    }, newer.value)
  // As the Graph's tooltip labels it, with the metric and its unit (GR10).
  await expect.poll(pointAtB).toBe(`Execution Time: ${valueB} s`)
})

test('scrolls the table rather than the page when its columns do not fit', async ({
  page,
  request,
}) => {
  // Both sides have profiles, so that the Profile column is shown.
  const [, newest] = await newestCommits(request)
  const statistics = ['samples', 'mean', 'median', 'min', 'max', 'stddev', 'cv', 'ci', 'pvalue']
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${newest.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${EXPERIMENT}` +
      '&metric=execution_time' +
      statistics.map((key) => `&columns=${key}`).join(''),
  )
  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  // The Profile column's header is visually hidden, absolutely positioned, which the box must clip
  // as well for the page not to scroll: the check below covers that only while it is shown.
  await expect(comparison.getByRole('columnheader', { name: 'Profile' })).toHaveCount(1)
  const box = comparison.locator('xpath=..')
  expect(await box.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
  expect(
    await page.evaluate(() => {
      const { scrollWidth, clientWidth } = document.documentElement
      return scrollWidth <= clientWidth
    }),
  ).toBe(true)

  const row = rows(comparison).nth(1)
  const cells = row.locator('td')
  const [check, name] = [cells.nth(0), cells.nth(1)]
  const status = row.getByText(/^(Improved|Regressed|Unchanged|Inconclusive)$/)
  // The tests' names are not squeezed to make room for the other columns.
  expect((await name.boundingBox())!.width).toBeGreaterThanOrEqual(200)

  // The row in view, from the page's scrolling: scrolling the cell into view could scroll the box.
  await row.evaluate((element) =>
    window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - 100),
  )
  await expect(status).not.toBeInViewport()
  await box.evaluate((element) => (element.scrollLeft = element.scrollWidth))
  await expect(status).toBeInViewport()
  // The checkbox and the name stay in view, over the columns scrolled under them: they stick once
  // the page has found that the columns do not fit.
  await expect.poll(() => positionOf(check)).toBe('sticky')
  await expect.poll(() => positionOf(name)).toBe('sticky')
  const onTop = (cell: Locator) =>
    cell.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect()
      const hit = document.elementFromPoint(left + width / 2, top + height / 2)
      return hit !== null && element.contains(hit)
    })
  expect(await onTop(check)).toBe(true)
  expect(await onTop(name)).toBe(true)
  // With no gap between them, which the columns scrolled under them would show through.
  const [checkBox, nameBox] = [(await check.boundingBox())!, (await name.boundingBox())!]
  expect(nameBox.x - (checkBox.x + checkBox.width)).toBeCloseTo(0, 0)
})

test("shows a bar's details over the table's sticky columns (CP2, CP3)", async ({
  page,
  request,
}) => {
  // Side B's two runs make the details tall enough to reach the table.
  const [, newest] = await newestCommits(request)
  const statistics = ['samples', 'mean', 'median', 'min', 'max', 'stddev', 'cv', 'ci', 'pvalue']
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${newest.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${EXPERIMENT}` +
      '&metric=execution_time' +
      statistics.map((key) => `&columns=${key}`).join(''),
  )
  const comparison = table(page, 'Comparison')
  await expect(rows(comparison).first()).toContainText('Geomean')
  const name = comparison.getByRole('columnheader', { name: 'Test', exact: true })
  await expect.poll(() => positionOf(name)).toBe('sticky')

  // The first bar's details, on its right, reach down over the table's header.
  await plotOf(page).click({ position: await pointOf(page, 0, 0) })
  const details = page.getByRole('dialog')
  const link = details.getByRole('link', { name: 'View on graph' })
  await link.scrollIntoViewIfNeeded()
  const [box, header, linkBox] = [
    (await details.boundingBox())!,
    (await name.boundingBox())!,
    (await link.boundingBox())!,
  ]
  expect(box.x < header.x + header.width && header.x < box.x + box.width).toBe(true)
  expect(box.y < header.y + header.height && header.y < box.y + box.height).toBe(true)

  // Nothing of the table is drawn over them.
  const inset = 4
  const points = [
    { x: box.x + inset, y: box.y + box.height - inset },
    { x: box.x + box.width - inset, y: box.y + box.height - inset },
    { x: Math.max(box.x, header.x) + inset, y: header.y + header.height / 2 },
    { x: linkBox.x + linkBox.width / 2, y: linkBox.y + linkBox.height / 2 },
  ]
  expect(await drawsAt(details, points)).toEqual(points.map(() => true))
})

test('compares two commits chosen from scratch', async ({ page, request }) => {
  const [older, newer] = await newestCommits(request)
  await page.goto('/compare')

  for (const [side, commit] of [
    ['A', older],
    ['B', newer],
  ] as const) {
    const controls = sideOf(page, side)
    await pickSuite(controls, 'Suite', 'libc++', 'Microbenchmarks')
    await pickSuggestion(controls, 'Machine', LINUX)
    // The commit is searched by its commit string, and suggested by its display value.
    await pickSuggestion(controls, 'Commit', commit.value, String(commit.fields.svn_revision))
  }
  await pickOption(page, 'Metric', 'Execution Time')

  await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')
  await expect(page).toHaveURL(new RegExp(`commit_a=${older.value}.*commit_b=${newer.value}`))
})

test("gives a long machine name its side's width, runs listed or not (CP1)", async ({
  page,
  request,
}) => {
  const [, commit] = await newestCommits(request, HARDENED)
  await page.goto(`/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${HARDENED}`)
  const controls = sideOf(page, 'A')
  const machine = controls.getByRole('combobox', { name: 'Machine' })
  // Measured once the side shows what the URL names, and no longer its placeholders.
  await expect(controls.getByRole('button', { name: 'libc++ › Microbenchmarks Suite' })).toBeVisible()
  await expect(machine).toHaveValue(HARDENED)
  const width = () => machine.evaluate((element) => element.clientWidth)
  const before = await width()

  // The whole name shows: the combobox takes the side's width, rather than that of its text.
  expect(await machine.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(before)

  // Nor does it widen with the runs once they are listed.
  await pickSuggestion(controls, 'Commit', commit.value, String(commit.fields.svn_revision))
  await expect(controls.getByRole('checkbox', { name: 'Select all runs' })).toBeVisible()
  expect(await width()).toBe(before)
})

test('offers the untracked machines last, under their heading (AR18)', async ({ page }) => {
  await page.goto('/compare?project_a=libcxx&suite_a=benchmarks')
  const machine = sideOf(page, 'A').getByRole('combobox', { name: 'Machine' })

  await typeInto(machine, 'macos-26.5-arm64')

  const untracked = page.getByRole('group', { name: 'Untracked' })
  await expect(untracked.getByRole('option')).toHaveText([UNTRACKED])
  // After every tracked machine matching the text.
  await expect(page.getByRole('option').last()).toHaveText(UNTRACKED)
  await expect(page.getByRole('option').first()).not.toHaveText(UNTRACKED)
})

test("opens a combobox's list on a click, right below it, and stops scrolling it at its end (AR14)", async ({
  page,
  request,
}) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )
  await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')
  // The page could scroll, which would close the list.
  expect(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true)

  // Every machine of the suite, more than the list shows at once.
  const machine = sideOf(page, 'B').getByRole('combobox', { name: 'Machine' })
  await machine.click()
  await expect(page.getByRole('listbox')).toBeVisible()
  // Against the input, but for the room its focus ring takes.
  const input = (await machine.boundingBox())!
  const popover = (await page.locator('[data-trigger="ComboBox"]').boundingBox())!
  const gap = popover.y - (input.y + input.height)
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(4)
  await page.getByRole('listbox').hover()
  await page.mouse.wheel(0, 10_000)
  await expect
    .poll(async () => {
      const { list } = await page.evaluate(scrollState)
      return list !== null && list.max > 0 && list.toEnd < 1
    })
    .toBe(true)

  // Past its end, then back up a little. Wheel events are handled in order, so once the list has
  // scrolled up, the wheel past its end has been handled. Only that it scrolled up is checked, as
  // on macOS the list then bounces back to its end.
  const seen = await page.evaluateHandle(() => {
    const state = { scrolledUp: false }
    const onScroll = ({ target: box }: Event) => {
      const list = document.querySelector('[role="listbox"]')
      if (!(box instanceof Element) || !box.contains(list)) return
      const toEnd = box.scrollHeight - box.clientHeight - box.scrollTop
      if (toEnd >= 1) state.scrolledUp = true
    }
    addEventListener('scroll', onScroll, { capture: true })
    return state
  })
  await page.mouse.wheel(0, 1000)
  await page.mouse.wheel(0, -100)
  await expect
    .poll(async () => {
      const { page: scrollY, list } = await page.evaluate(scrollState)
      return { open: list !== null, scrollY, scrolledUp: await seen.evaluate((s) => s.scrolledUp) }
    })
    .toEqual({ open: true, scrollY: 0, scrolledUp: true })
})

test('suggests the commits highest ordinal first (AR15)', async ({ page, request }) => {
  const [, newest] = await newestCommits(request)
  await page.goto(`/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}`)

  await sideOf(page, 'A').getByRole('button', { name: 'Show suggestions Commit' }).click()

  // Not the experiment, although LINUX saw it last: it has no ordinal, so it comes after them.
  await expect(page.getByRole('option').first()).toContainText(String(newest.fields.svn_revision))
})

test("links a test to its profile on both sides, side B on its default test", async ({
  page,
  request,
}) => {
  const [, newest] = await newestCommits(request)
  const runA = await profiledRun(request, LINUX, newest.value)
  const runB = await profiledRun(request, LINUX, EXPERIMENT)
  const query = new URLSearchParams({
    project_a: 'libcxx',
    suite_a: 'benchmarks',
    machine_a: LINUX,
    commit_a: newest.value,
    project_b: 'libcxx',
    suite_b: 'benchmarks',
    machine_b: LINUX,
    commit_b: EXPERIMENT,
    metric: 'execution_time',
    test_filter: PROFILED_TEST,
  })
  await page.goto(`/compare?${query}`)

  const row = rows(table(page, 'Comparison')).filter({ hasText: PROFILED_TEST }).first()
  const profiles = new URLSearchParams({
    project_a: 'libcxx',
    suite_a: 'benchmarks',
    machine_a: LINUX,
    commit_a: newest.value,
    run_a: runA,
    test_a: PROFILED_TEST,
    project_b: 'libcxx',
    suite_b: 'benchmarks',
    machine_b: LINUX,
    commit_b: EXPERIMENT,
    run_b: runB,
  })
  await expect(row.getByRole('link', { name: 'Profile' })).toHaveAttribute(
    'href',
    `/profiles?${profiles}`,
  )
})

test("views a bar on the Graph on side B's branch, highlighting side A's commit only on it (CP3)", async ({
  page,
  request,
  tokenFor,
}, testInfo) => {
  const run = (commit: string, ordinal: number, value: number, branch?: string) => ({
    machine: 'm1',
    commit,
    ordinal,
    branch,
    tests: [{ name: 'bench', samples: [{ execution_time: value }] }],
  })
  // c1 without a branch, and r1 and r2 on a branch, r1 with c1's ordinal. The branch's name is too
  // long for a commit picker, which shows it after a commit's display value.
  const branch = 'release/1.x-with-a-name-far-too-long-to-show-whole-in-a-commit-picker'
  const runs = [run('c1', 1, 1), run('r1', 1, 2, branch), run('r2', 2, 3, branch)]
  await ownSuite(request, tokenFor, testInfo, runs, async (suite) => {
    const { project, suite: name } = suite
    const graphLink = async (commitA: string) => {
      await page.goto(
        `/compare?project_a=${project}&suite_a=${name}&machine_a=m1&commit_a=${commitA}` +
          `&project_b=${project}&suite_b=${name}&machine_b=m1&commit_b=r2&metric=execution_time`,
      )
      await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')
      // Hovered first, as Plotly reports a click on the bar whose hover label shows, from
      // elsewhere, where the pointer may still be from the previous comparison. Inside the bar,
      // whose top is at the top of the plot.
      const top = await pointOf(page, 0, 0)
      const position = { x: top.x, y: top.y + 20 }
      await page.mouse.move(0, 0)
      await plotOf(page).hover({ position })
      await expect(page.locator('.hoverlayer .hovertext')).toContainText('Click for details')
      await plotOf(page).click({ position })
      return page.getByRole('dialog').getByRole('link', { name: 'View on graph' })
    }
    const graph =
      `/graph?project=${project}&suite=${name}&branch=${encodeURIComponent(branch)}&machine=m1` +
      '&metric=execution_time&test=bench'

    // Side A's commit has no branch: it is not on the x-axis of side B's.
    await expect(await graphLink('c1')).toHaveAttribute('href', `${graph}&highlight=r2`)
    // Each picker shows its commit's branch after it, if it has one (AR15).
    const pickerOf = (side: string) =>
      page.getByRole('region', { name: side }).getByRole('combobox', { name: 'Commit' })
    await expect(pickerOf('Side B (New)')).toHaveValue('r2')
    await expect(pickerOf('Side B (New)')).toHaveAccessibleDescription(`On branch ${branch}`)
    await expect(pickerOf('Side A (Baseline)')).not.toHaveAccessibleDescription(/branch/)
    // Cut short before the button clearing the picker: what shows of the note ends left of it.
    const sideB = page.getByRole('region', { name: 'Side B (New)' })
    const shown = sideB.getByText(branch, { exact: true }).locator('..')
    const clear = sideB.getByRole('button', { name: 'Clear Commit' })
    const [line, button] = [(await shown.boundingBox())!, (await clear.boundingBox())!]
    expect(line.x + line.width).toBeLessThanOrEqual(button.x)

    const link = await graphLink('r1')
    await expect(link).toHaveAttribute('href', `${graph}&highlight=r1&highlight=r2`)
    await link.click()
    await expect(page).toHaveURL(`${graph}&highlight=r1&highlight=r2`)
    await expect(page.getByRole('list', { name: 'Highlighted commits' })).toHaveText(
      /Highlighted: r1.*Highlighted: r2/,
    )
  })
})

test('adds the comparison to a new regression, then to that one', async ({
  page,
  request,
  tokenFor,
  signIn,
}, testInfo) => {
  const run = (commit: string, ordinal: number, value: number) => ({
    machine: 'm1',
    commit,
    ordinal,
    tests: [{ name: 'bench', samples: [{ execution_time: value }] }],
  })
  await ownSuite(request, tokenFor, testInfo, [run('c1', 1, 1), run('c2', 2, 2)], async (suite) => {
    await signIn(page, 'triage')
    await page.goto(
      `/compare?project_a=${suite.project}&suite_a=${suite.suite}&machine_a=m1&commit_a=c1` +
        `&project_b=${suite.project}&suite_b=${suite.suite}&machine_b=m1&commit_b=c2` +
        '&metric=execution_time',
    )
    await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')

    const toggle = page.getByRole('button', { name: 'Add to regression' })
    await toggle.click()
    const create = page.getByRole('form', { name: 'Create new regression' })
    await create.getByLabel('Title').fill('From compare')
    await create.getByRole('button', { name: 'Create regression' }).click()
    const link = page.getByRole('status').getByRole('link', { name: 'From compare' })
    await expect(link).toBeVisible()
    const uuid = (await link.getAttribute('href'))!.split('/').at(-1)!
    const created = await json<Schemas['RegressionDetail']>(
      request,
      `/api${suitePath(suite)}/regressions/${uuid}`,
    )
    expect(created.commit).toBe('c2')
    expect(created.indicators).toMatchObject([
      { machine: 'm1', test: 'bench', metric: 'execution_time' },
    ])

    // Adding the same indicator again adds none.
    await toggle.click()
    const add = page.getByRole('form', { name: 'Add to existing' })
    await pickSuggestion(add, 'Regression', 'From', 'From compare')
    await add.getByRole('button', { name: 'Add indicators' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Added' })).toHaveText(
      'Added 0 indicators to From compare. 1 indicator already existed.',
    )
  })
})

test('overlays sides B pinned on the chart, keeping them on a swap', async ({ page, request }) => {
  const [older, newer] = await newestCommits(request)
  await page.goto(
    `/compare?project_a=libcxx&suite_a=benchmarks&machine_a=${LINUX}&commit_a=${older.value}` +
      `&project_b=libcxx&suite_b=benchmarks&machine_b=${LINUX}&commit_b=${newer.value}` +
      '&metric=execution_time',
  )
  await expect(rows(table(page, 'Comparison')).first()).toContainText('Geomean')

  const pin = page.getByRole('button', { name: 'Pin as shadow' })
  const chips = page.getByRole('list', { name: 'Shadows' }).getByRole('listitem')
  const shadows = () => new URL(page.url()).searchParams.getAll('shadow')
  // Named by its suite's full label (AR22).
  const first = `libc++ › Microbenchmarks › ${LINUX} › ${newer.fields.svn_revision}`
  await pin.click()
  const escaped = first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  await expect(chips).toHaveText([new RegExp(`^●Shadow: ${escaped} · \\d+ tests×$`)])
  await expect(page.getByRole('button', { name: `Dismiss the shadow ${first}` })).toBeFocused()
  await expect(pin).toBeDisabled()
  // Side B on the experiment: its comparison is the bars, and the newest commit's a line.
  await pickSuggestion(sideOf(page, 'B'), 'Commit', EXPERIMENT)
  await expect(page).toHaveURL(new RegExp(`[?&]commit_b=${EXPERIMENT}(&|$)`))
  const traces = () =>
    plotOf(page).evaluate((element) =>
      (element as PlotDiv)._fullData.map((trace) => ({ name: trace.name, y: trace.y })),
    )
  await expect.poll(async () => (await traces()).map((trace) => trace.name)).toEqual([
    'comparison',
    'shadow 1',
  ])
  // The line goes through a point per test, sorted by its own ratios.
  const points = (await traces())[1].y
  expect(points.length).toBeGreaterThan(10)
  expect(points).toEqual([...points].sort((x, y) => x - y))
  // Its chip counts them.
  await expect(chips).toHaveText([`●Shadow: ${first} · ${points.length} tests×`])

  // The experiment pinned too: two lines.
  await pin.click()
  await expect(chips).toHaveCount(2)
  expect(shadows()).toEqual([
    `libcxx/benchmarks/${LINUX}/${newer.value}`,
    `libcxx/benchmarks/${LINUX}/${EXPERIMENT}`,
  ])
  await expect.poll(async () => (await traces()).map((trace) => trace.name)).toEqual([
    'comparison',
    'shadow 1',
    'shadow 2',
  ])

  // Swapping the sides keeps both, compared with the new side A.
  await page.getByRole('button', { name: 'Swap sides' }).click()
  await expect(page).toHaveURL(new RegExp(`[?&]commit_a=${EXPERIMENT}(&|$)`))
  await expect(chips).toHaveCount(2)
  expect(shadows()).toHaveLength(2)
  await expect.poll(async () => (await traces()).length).toBe(3)

  // Dismissing the first gives the focus to the chip after it.
  await page.getByRole('button', { name: `Dismiss the shadow ${first}` }).click()
  await expect(chips).toHaveCount(1)
  await expect(page.getByRole('button', { name: /^Dismiss the shadow / })).toBeFocused()
  expect(shadows()).toEqual([`libcxx/benchmarks/${LINUX}/${EXPERIMENT}`])
})

test('leaves the slots the bars lack empty, the bars a slot wide, the axis fitting the slots (CP8)', async ({
  page,
  request,
  tokenFor,
}, testInfo) => {
  const run = (commit: string, ordinal: number, values: Record<string, number>) => ({
    machine: 'm1',
    commit,
    ordinal,
    tests: Object.entries(values).map(([name, value]) => ({
      name,
      samples: [{ execution_time: value }],
    })),
  })
  // Two bars, one on either side of 0%, apart, and a line of five tests.
  const runs = [
    run('c1', 1, { down: 1, up: 1, t1: 1, t2: 1, t3: 1 }),
    run('c2', 2, { down: 0.5, up: 2 }),
    run('c3', 3, { down: 0.8, up: 1.5, t1: 0.9, t2: 1.1, t3: 1.2 }),
  ]
  await ownSuite(request, tokenFor, testInfo, runs, async ({ project, suite }) => {
    await page.goto(
      `/compare?project_a=${project}&suite_a=${suite}&machine_a=m1&commit_a=c1` +
        `&project_b=${project}&suite_b=${suite}&machine_b=m1&commit_b=c2` +
        `&metric=execution_time&shadow=${project}/${suite}/m1/c3`,
    )
    await expect(page.getByRole('list', { name: 'Shadows' })).toContainText('· 5 tests')
    const drawn = () =>
      plotOf(page).evaluate((element) =>
        (element as PlotDiv)._fullData.map((trace) => ({ name: trace.name, x: trace.x })),
      )
    await expect.poll(drawn).toEqual([
      { name: 'comparison', x: [0, 4] },
      { name: 'shadow 1', x: [0, 1, 2, 3, 4] },
    ])

    // Plotly would fit the bars, and pad the axis, to the distance between them: four slots.
    const { range, slot } = await plotOf(page).evaluate((element) => {
      const { xaxis } = (element as PlotDiv)._fullLayout
      return { range: xaxis.range, slot: xaxis.d2p(1) - xaxis.d2p(0) }
    })
    expect(range).toEqual([-0.5, 4.5])
    // It rounds the bars' edges to whole pixels.
    const bars = plotOf(page).locator('.barlayer .point')
    await expect(bars).toHaveCount(2)
    for (const bar of await bars.all()) {
      const { width } = (await bar.boundingBox())!
      expect(Math.abs(width - 0.9 * slot)).toBeLessThan(2)
    }
  })
})
