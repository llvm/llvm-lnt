/**
 * The Graph page (GR1-GR16), against the seeded libcxx history: the real machines measured its
 * tests at every commit.
 */

import type { APIRequestContext, Locator, Page } from '@playwright/test'
import type { components } from '../client/src/api/schema.d.ts'
import { escapeHtml } from '../client/src/format.ts'
import { suitePath } from '../client/src/paths.ts'
import { LINUX, MACOS, uuidFor } from '../tools/synthetic.ts'
import { cardOf } from './cards.ts'
import { expect, json, test } from './fixtures.ts'
import { ownSuite } from './own-suite.ts'
import { plotOf, pointOf, tracesOf, zoomAround, type PlotDiv } from './plot.ts'
import {
  clickSuggestion,
  openSelect,
  optionGroup,
  pickOption,
  pickSuggestion,
  pickSuite,
  selectButton,
} from './select.ts'
import { table } from './tables.ts'
import { clickText, dragAcross, selectedText } from './text-selection.ts'

/** A page of a cursor-paginated list (I2). */
interface ListPage<Item> {
  items: Item[]
}

/** A test every real machine measured, at every commit. */
const TEST = 'BM_num_get<void*>'

/** Both real machines' execution time, on the commits without a branch (GR14). */
const GRAPHED =
  `/graph?project=libcxx&suite=benchmarks&branch=&machine=${LINUX}&machine=${MACOS}` +
  '&metric=execution_time'

/** The range of the x-axis as Plotly drew it. */
function xRange(page: Page) {
  return plotOf(page).evaluate((element) => (element as PlotDiv)._fullLayout.xaxis.range)
}

/** Whether the chart draws a trace named `name`. */
function draws(page: Page, name: string) {
  return plotOf(page).evaluate(
    // Undefined until the plot is first drawn.
    (element, name) => (element as PlotDiv)._fullData?.some((d) => d.name === name) ?? false,
    name,
  )
}

/**
 * A commit in the middle of LINUX's history without a branch, which the Graph plots by default: on
 * the x-axis, away from its ends.
 */
async function middleCommit(request: APIRequestContext) {
  const { items } = await json<ListPage<{ value: string }>>(
    request,
    `/api/projects/libcxx/suites/benchmarks/commits?machine=${LINUX}&has_ordinal=true` +
      '&has_branch=false&sort=ordinal&limit=10000',
  )
  return items[Math.floor(items.length / 2)].value
}

/** The index of `commit` among the points of the chart's first trace. */
function indexOf(page: Page, commit: string) {
  return plotOf(page).evaluate(
    (element, commit) => (element as PlotDiv)._fullData[0].x.indexOf(commit),
    commit,
  )
}

/** The display value of the commit of the point whose `details` are open, from their name. */
async function displayOf(details: Locator) {
  return (await details.getAttribute('aria-label'))!.split(' at ').at(-1)!
}

/** The Graph of TEST on LINUX. */
const LINUX_TEST =
  `/graph?project=libcxx&suite=benchmarks&machine=${LINUX}&metric=execution_time` +
  `&test=${encodeURIComponent(TEST)}`

function testBox(page: Page, name: string) {
  return table(page, 'Tests').getByRole('checkbox', { name, exact: true })
}

test("lists the suites under their projects' headings, without the projects that have none", async ({
  page,
}) => {
  await page.goto('/graph')

  // Other tests create projects of their own meanwhile, so only the seeded ones are checked.
  await openSelect(page, 'Suite', optionGroup(page, 'libc++'))
  await expect(optionGroup(page, 'libc++').getByRole('option')).toHaveText([
    'Microbenchmarks',
    'header-sizes',
    'Code Size',
    'A/B Experiments',
  ])
  await expect(optionGroup(page, 'LLVM').getByRole('option')).toHaveText(['nts'])
  await expect(optionGroup(page, 'swift')).toHaveCount(0)
  await optionGroup(page, 'LLVM').getByRole('option', { name: 'nts', exact: true }).click()

  // With the branch plotted, the commits without one (GR1).
  await expect(page).toHaveURL(/\/graph\?project=llvm&suite=nts&branch=$/)
  await expect(page.getByRole('button', { name: 'LLVM › nts Suite', exact: true })).toBeVisible()
})

test('plots a test chosen from scratch', async ({ page }) => {
  await page.goto('/graph')
  await expect(selectButton(page, 'Branch')).toBeDisabled()

  await pickSuite(page, 'Suite', 'libc++', 'Microbenchmarks')
  // The seeded commits without a branch come first, before release/22.x (GR1).
  await expect(selectButton(page, 'Branch')).toContainText('No branch')
  await expect(selectButton(page, 'Branch')).toBeEnabled()
  await pickSuggestion(page, 'Machines', LINUX)
  // The metric selector stays open while its metrics are checked.
  await pickOption(page, 'Metrics', 'Execution Time')
  await page.keyboard.press('Escape')
  // Found with the filter, which then only narrows the table: the test stays drawn under a filter
  // that hides it, and comes back selected once the filter is cleared (GR1).
  const filter = page.getByRole('searchbox', { name: 'Filter tests' })
  await filter.fill(TEST)
  await testBox(page, TEST).check()
  await expect(tracesOf(page)).toHaveCount(1)
  await filter.fill('no test is named so')
  await expect(page.getByText('No tests match the filter.')).toBeVisible()
  await expect(
    page.getByText(
      /^0 of 0 matching tests selected · \d+ tests in total · 1 more hidden by the filter$/,
    ),
  ).toBeVisible()
  await expect(tracesOf(page)).toHaveCount(1)
  await filter.fill('')

  await expect(testBox(page, TEST)).toBeChecked()
  await expect(tracesOf(page)).toHaveCount(1)
  await expect(page).toHaveURL(
    `/graph?project=libcxx&suite=benchmarks&branch=&machine=${LINUX}&metric=execution_time` +
      `&test=${encodeURIComponent(TEST)}`,
  )
})

test('keeps the x-axis as it is while the data arrives (GR3)', async ({ page, request }) => {
  // The axis spans every commit of both machines on the branch plotted, the commits without one,
  // before anything is plotted.
  const commits = new Set<string>()
  for (const machine of [LINUX, MACOS]) {
    const path =
      `/api/projects/libcxx/suites/benchmarks/commits?machine=${machine}&has_ordinal=true` +
      '&has_branch=false&sort=ordinal&limit=10000'
    const list = await json<ListPage<{ value: string }>>(request, path)
    for (const commit of list.items) commits.add(commit.value)
  }
  await page.goto(GRAPHED)
  await expect.poll(() => xRange(page)).toEqual([-0.5, commits.size - 0.5])
  const before = await xRange(page)

  await testBox(page, TEST).check()

  await expect(tracesOf(page)).toHaveCount(2)
  expect(await xRange(page)).toEqual(before)
})

test('restores the chart from its URL, after a reload too', async ({ page }) => {
  await page.goto(`${GRAPHED}&test=${encodeURIComponent(TEST)}`)
  await expect(tracesOf(page)).toHaveCount(2)
  await expect(testBox(page, TEST)).toBeChecked()

  await page.reload()

  await expect(tracesOf(page)).toHaveCount(2)
  await expect(page.getByText(/^1 of \d+ tests selected$/)).toBeVisible()
})

test("selects a test's name without selecting the test, which a click on the name does (AR10, GR7)", async ({
  page,
}) => {
  await page.goto(GRAPHED)
  const name = table(page, 'Tests').getByText(TEST, { exact: true })

  await dragAcross(name)
  expect(await selectedText(page)).toBe(TEST)
  await expect(testBox(page, TEST)).not.toBeChecked()

  await clickText(name)
  await expect(testBox(page, TEST)).toBeChecked()
  expect(await selectedText(page)).toBe('')
})

/** The Dashboard's Execution Time card of libc++ › Microbenchmarks (DA2). */
function executionTimeCard(page: Page) {
  // Other tests create projects of their own, which the Dashboard lists too.
  return page
    .getByRole('main')
    .getByRole('region', { name: 'libc++', exact: true })
    .getByRole('region', { name: 'Microbenchmarks', exact: true })
    .getByRole('article', { name: 'Execution Time', exact: true })
}

test("lists the tests of a Dashboard card's machines, and plots none", async ({ page }) => {
  await page.goto('/')
  const card = executionTimeCard(page)
  await card.getByRole('link', { name: 'Execution Time', exact: true }).click()

  // On the card's branch, the commits without one, which the link names empty (GR14).
  await expect(page).toHaveURL(
    /\/graph\?project=libcxx&suite=benchmarks&branch=&machine=.*&metric=execution_time$/,
  )
  await expect(testBox(page, TEST)).not.toBeChecked()
  await expect(tracesOf(page)).toHaveCount(0)
})

test('lists the branches of a suite picked anew, though the Dashboard just listed them (GR1)', async ({
  page,
}) => {
  await page.goto('/')
  // Once the Dashboard has listed the suite's branches, which are then fresh in the cache.
  await expect(selectButton(executionTimeCard(page), 'Branch of Execution Time')).toHaveText(
    /^No branch/,
  )
  await page.getByRole('navigation').first().getByRole('link', { name: 'Graph', exact: true }).click()
  await expect(page).toHaveURL('/graph')

  await pickSuite(page, 'Suite', 'libc++', 'Microbenchmarks')
  await expect(selectButton(page, 'Branch')).toContainText('No branch')
  await expect(selectButton(page, 'Branch')).toBeEnabled()
  await expect(page).toHaveURL('/graph?project=libcxx&suite=benchmarks&branch=')
})

test("shows a point's samples on hover, and keeps them with its details (GR10, GR11)", async ({
  page,
  request,
}) => {
  await page.goto(LINUX_TEST)
  await expect(tracesOf(page)).toHaveCount(1)

  // A point of a single run, whose samples the hover scatter shows (GR10), and that has a point
  // before it to compare with (GR11).
  const { index, commit } = await plotOf(page).evaluate((element) => {
    const [trace] = (element as PlotDiv & { _fullData: { customdata: string[][] }[] })._fullData
    const index = trace.customdata.findIndex(([, , runs], i) => i > 0 && runs === '1 run')
    return { index, commit: String(trace.x[index]) }
  })
  expect(index).toBeGreaterThan(0)
  // Retried, since a series is cut short when any suite's schema changes (E9), as the suites other
  // tests create do.
  let body = ''
  await expect(async () => {
    const response = await request.get('/api/projects/libcxx/suites/benchmarks/series', {
      params: { metric: 'execution_time', machine: LINUX, test: TEST, commit },
    })
    body = await response.text()
    expect(response.status(), body).toBe(200)
  }).toPass()
  // One sample per line (NDJSON).
  const items = body
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { run_uuid: string })
  const samples = items.length
  expect(samples).toBeGreaterThan(1)

  const position = await pointOf(page, 0, index)
  const plotLabel = page.locator('.hoverlayer')
  const circles = page.locator('svg[class*="scatter"] circle')
  // The background of the test's row, which hovering its line highlights (GR7).
  const box = page.getByRole('checkbox', { name: TEST, exact: true })
  const row = table(page, 'Tests').getByRole('row').filter({ has: box })
  const background = () => row.evaluate((element) => getComputedStyle(element).backgroundColor)
  const usual = await background()
  await plotOf(page).hover({ position })
  await expect(plotLabel).toContainText('Click for details')
  await expect(circles).toHaveCount(samples)
  await expect.poll(background).not.toBe(usual)

  await plotOf(page).click({ position })
  const details = page.getByRole('dialog')
  await expect(details).toBeFocused()
  // The details take the place of Plotly's label, which would linger over the samples, and the
  // hover ends with it.
  await expect(plotLabel).not.toContainText('Click for details')
  await expect.poll(background).toBe(usual)
  expect(await details.getAttribute('aria-label')).toMatch(`${TEST} on ${LINUX} at `)
  await expect(details.getByRole('link', { name: LINUX })).toBeVisible()
  const compare = details.getByRole('link', { name: 'Compare prev' })
  await expect(compare).toHaveAttribute(
    'href',
    /^\/compare\?project_a=libcxx&suite_a=benchmarks&machine_a=.*&commit_b=/,
  )
  // Its buttons fit on one row.
  const tops = await Promise.all(
    ['Highlight commit', 'Add baseline', 'Create regression'].map(
      async (name) => (await details.getByRole('button', { name }).boundingBox())!.y,
    ),
  )
  expect(new Set(tops).size).toBe(1)
  // The run's samples are on one line: the list scrolls sideways rather than wrap them.
  const samplesCell = details.getByRole('table', { name: 'Runs' }).getByRole('cell').last()
  const lines = await samplesCell.evaluate((cell) => {
    const range = document.createRange()
    range.selectNodeContents(cell)
    return range.getClientRects().length
  })
  expect(lines).toBe(1)

  // The samples stay while the details are open, wherever the pointer is.
  await plotOf(page).hover({ position: { x: 5, y: 5 } })
  await expect(circles).toHaveCount(samples)

  // Hovering one shows its tooltip in place of Plotly's. The sample at the point's value, which is
  // their median, is within the plot whatever its range, and over the point itself: Plotly's label
  // shows beside it.
  await plotOf(page).hover({ position: { x: position.x + 6, y: position.y } })
  await expect(plotLabel).toContainText('Click for details')
  const top = (await plotOf(page).boundingBox())!.y + position.y
  const nearest = await circles.evaluateAll((all, top) => {
    const off = all.map((circle) => Math.abs(circle.getBoundingClientRect().y + 4 - top))
    return off.indexOf(Math.min(...off))
  }, top)
  const median = circles.nth(nearest)
  await median.hover()
  const tip = page.getByRole('tooltip')
  const run = items[0].run_uuid.slice(0, 8)
  await expect(tip.locator('span')).toHaveText([/^\d{4}-\d\d-\d\d, /, `${run}…`, /^Execution Time: \d.* s$/])
  await expect(plotLabel).not.toContainText('Click for details')

  // Pressing it leaves the details open, with the focus for Escape to close them, and their links.
  await median.click()
  await expect(details).toBeFocused()

  await details.getByRole('table', { name: 'Runs' }).getByRole('link').first().click()
  await expect(page).toHaveURL(/\/projects\/libcxx\/suites\/benchmarks\/runs\//)
})

test("shows the card of a point's commit, as part of its details (GR11, AR21)", async ({
  page,
}) => {
  await page.goto(LINUX_TEST)
  await expect(tracesOf(page)).toHaveCount(1)
  await plotOf(page).click({ position: await pointOf(page, 0, 1) })
  const details = page.getByRole('dialog')
  const link = details.getByRole('link', { name: /^r\d+/ })

  await link.hover()
  const card = await cardOf(page, link)
  await expect(card.getByRole('link', { name: 'View on GitHub' })).toBeVisible()
  await expect(details.getByRole('link', { name: 'View on GitHub' })).toHaveCount(0)

  // A press in it is none outside the details, which stay open.
  await card.getByRole('button', { name: 'Copy commit' }).click()
  await expect(details).toBeVisible()

  // Escape closes the card first, then the details.
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
  await expect(details).toBeVisible()
  await expect(link).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
})

test("marks a regression at its commit, and shows its details from its marker (GR15)", async ({
  page,
  request,
}) => {
  const uuid = uuidFor('libcxx/regression/format')
  const regression = await json<components['schemas']['RegressionDetail']>(
    request,
    `/api/projects/libcxx/suites/benchmarks/regressions/${uuid}`,
  )
  const { test: name } = regression.indicators.find((indicator) => indicator.machine === LINUX)!
  const graph = `/graph?project=libcxx&suite=benchmarks&machine=${LINUX}&metric=execution_time`
  await page.goto(`${graph}&test=${encodeURIComponent(name)}&regressions=all`)

  const marker = `regression ${uuid}`
  await expect.poll(() => draws(page, marker)).toBe(true)
  // Wait for the test's line too: its data may arrive after the marker's, and drawing it drops the
  // hover label of a pointer that does not move. Named as the trace is, its test name escaped (see
  // client/src/pages/graph/chart.ts).
  await expect.poll(() => draws(page, `${escapeHtml(name)} - ${LINUX}`)).toBe(true)
  const position = await pointOf(page, marker, 0)
  await plotOf(page).hover({ position })
  await expect(page.locator('.hoverlayer')).toContainText('std::format slowdown')

  await plotOf(page).click({ position })
  const details = page.getByRole('dialog', { name: 'Regression: std::format slowdown' })
  await expect(details).toBeFocused()
  await expect(page.locator('.hoverlayer')).not.toContainText('std::format slowdown')
  await details.getByRole('link', { name: `${uuid.slice(0, 8)}…` }).click()
  await expect(page).toHaveURL(`/projects/libcxx/suites/benchmarks/regressions/${uuid}`)
})

test('creates a regression from a point, and marks it at once (GR11, GR15)', async ({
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
      `/graph?project=${suite.project}&suite=${suite.suite}&machine=m1&metric=execution_time` +
        '&test=bench&regressions=all',
    )
    await expect(tracesOf(page)).toHaveCount(1)

    await plotOf(page).click({ position: await pointOf(page, 0, 1) })
    const details = page.getByRole('dialog', { name: 'bench on m1 at c2' })
    await details.getByRole('button', { name: 'Create regression' }).click()
    const title = details.getByRole('textbox', { name: 'Title' })
    await expect(title).toBeFocused()
    await title.fill('bench slowed down')
    await title.press('Enter')
    const link = details.getByRole('status').getByRole('link', { name: 'bench slowed down' })
    await expect(link).toBeFocused()
    const uuid = (await link.getAttribute('href'))!.split('/').at(-1)!
    const created = await json<components['schemas']['RegressionDetail']>(
      request,
      `/api${suitePath(suite)}/regressions/${uuid}`,
    )
    expect(created).toMatchObject({
      title: 'bench slowed down',
      state: 'detected',
      commit: 'c2',
      indicators: [{ machine: 'm1', test: 'bench', metric: 'execution_time' }],
    })

    // The chart marks it without a reload, which leaves the details open.
    await expect.poll(() => draws(page, `regression ${uuid}`)).toBe(true)
    await expect(details).toBeVisible()
    await link.click()
    await expect(page).toHaveURL(`${suitePath(suite)}/regressions/${uuid}`)
  })
})

test("shows a test's name as it is in the tooltip, even with Plotly's template syntax (GR10)", async ({
  page,
  request,
  tokenFor,
}, testInfo) => {
  const name = 'fmt/%{x} <&>'
  const run = {
    machine: 'm1',
    commit: 'c1',
    ordinal: 1,
    tests: [{ name, samples: [{ execution_time: 1 }] }],
  }
  await ownSuite(request, tokenFor, testInfo, [run], async (suite) => {
    const query = new URLSearchParams({
      project: suite.project,
      suite: suite.suite,
      machine: 'm1',
      metric: 'execution_time',
      test: name,
    })
    await page.goto(`/graph?${query}`)
    await expect(tracesOf(page)).toHaveCount(1)

    await plotOf(page).hover({ position: await pointOf(page, 0, 0) })
    await expect(page.locator('.hoverlayer .hovertext')).toContainText(name)
  })
})

test('plots one branch at a time, with a baseline of any (GR1, GR3, GR9)', async ({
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
  // c1 to c3 without a branch, and r1 and r2 on release/1.x, with the ordinals of c1 and c2.
  const runs = [
    run('c1', 1, 1),
    run('c2', 2, 2),
    run('c3', 3, 3),
    run('r1', 1, 10, 'release/1.x'),
    run('r2', 2, 20, 'release/1.x'),
  ]
  await ownSuite(request, tokenFor, testInfo, runs, async (suite) => {
    const commits = () =>
      plotOf(page).evaluate(
        (element) => (element as PlotDiv)._fullData.find((d) => d.name === 'bench - m1')?.x,
      )
    const branch = () => new URL(page.url()).searchParams.get('branch')
    await page.goto(
      `/graph?project=${suite.project}&suite=${suite.suite}&branch=nope&machine=m1` +
        `&metric=execution_time&test=bench&baseline=${suite.project}/${suite.suite}/m1/r2`,
    )

    // A branch no commit with an ordinal is on gives way to the default, the commits without one,
    // which the page writes (GR1).
    await expect.poll(branch).toBe('')
    await expect(selectButton(page, 'Branch')).toContainText('No branch')
    await expect.poll(commits).toEqual(['c1', 'c2', 'c3'])
    // The baseline, of another branch, says which.
    const chips = page.getByRole('list', { name: 'Baselines added' })
    await expect(chips).toContainText(`m1 › r2 · release/1.x`)
    await expect(tracesOf(page)).toHaveCount(2)

    await pickOption(page, 'Branch', 'release/1.x')

    await expect.poll(branch).toBe('release/1.x')
    await expect.poll(commits).toEqual(['r1', 'r2'])
    await expect(tracesOf(page)).toHaveCount(2)
    await page.reload()
    await expect.poll(commits).toEqual(['r1', 'r2'])
    await expect(selectButton(page, 'Branch')).toContainText('release/1.x')
  })
})

test("shows a suite's default branch, marked, on the Dashboard and the Graph (AR25, DA2, GR1)", async ({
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
  // The old history without a branch, c1 and c2, and the new one on main, n3 and n4.
  const runs = [run('c1', 1, 1), run('c2', 2, 2), run('n3', 3, 3, 'main'), run('n4', 4, 4, 'main')]
  await ownSuite(request, tokenFor, testInfo, runs, async (suite) => {
    const headers = { Authorization: `Bearer ${await tokenFor('manage')}` }
    const patched = await request.patch(`/api${suitePath(suite)}/schema`, {
      headers,
      data: {
        default_branch: 'main',
        metrics: { update: [{ name: 'execution_time', dashboard: true }] },
      },
    })
    expect(patched.status(), await patched.text()).toBe(200)
    const commits = () =>
      plotOf(page).evaluate(
        (element) => (element as PlotDiv)._fullData.find((d) => d.name === 'bench - m1')?.x,
      )
    const branch = () => new URL(page.url()).searchParams.get('branch')

    // The card shows main, rather than the commits without a branch, listed first.
    await page.goto(`/?project=${suite.project}`)
    const card = page.getByRole('article', { name: 'execution_time', exact: true })
    await expect(selectButton(card, 'Branch of execution_time')).toHaveText(/^main/)
    await card.getByRole('link', { name: 'execution_time', exact: true }).click()

    // Its link names it, though it is the default (GR14).
    await expect(page).toHaveURL(
      `/graph?project=${suite.project}&suite=${suite.suite}&branch=main&machine=m1` +
        '&metric=execution_time',
    )
    await testBox(page, 'bench').check()
    await expect.poll(commits).toEqual(['n3', 'n4'])
    const marked = page.getByRole('option', { name: 'main default', exact: true })
    await openSelect(page, 'Branch', marked)
    await page.getByRole('option', { name: 'No branch', exact: true }).click()

    await expect.poll(branch).toBe('')
    await expect.poll(commits).toEqual(['c1', 'c2'])
    await page.reload()
    await expect.poll(commits).toEqual(['c1', 'c2'])
    await expect(selectButton(page, 'Branch')).toContainText('No branch')
  })
})

test('adds a baseline from its panel, drawn across the chart (GR9)', async ({ page, request }) => {
  // The commit the picker suggests first (AR15).
  const path =
    `/api/projects/libcxx/suites/benchmarks/commits?machine=${MACOS}&sort=-ordinal&limit=1`
  const [newest] = (await json<components['schemas']['CommitCursorPage']>(request, path)).items
  const revision = String(newest.fields.svn_revision)
  await page.goto(LINUX_TEST)
  await expect(tracesOf(page)).toHaveCount(1)

  await page.getByRole('button', { name: 'Add a baseline' }).click()
  await pickSuite(page, 'Baseline suite', 'libc++', 'Microbenchmarks')
  await pickSuggestion(page, 'Baseline machine', MACOS)
  const commit = page.getByRole('combobox', { name: 'Baseline commit' })
  await commit.click()
  await commit.press('ArrowDown')
  // By name: until the suggestions arrive, the list's only option is its "Loading..." message.
  await clickSuggestion(page.getByRole('option', { name: revision, exact: true }))

  await expect
    .poll(() => new URL(page.url()).searchParams.get('baseline'))
    .toBe(`libcxx/benchmarks/${MACOS}/${newest.value}`)
  // Its suite by its full label (AR22).
  const chips = page.getByRole('list', { name: 'Baselines added' })
  await expect(chips).toContainText(`libc++ › Microbenchmarks › ${MACOS} › ${revision}`)
  await expect(tracesOf(page)).toHaveCount(2)
})

test("adds a baseline from a point's details, which stay open (GR9, GR11)", async ({
  page,
  request,
}) => {
  const commit = await middleCommit(request)
  await page.goto(LINUX_TEST)
  await expect(page.getByText(/^1 of \d+ tests selected$/)).toBeVisible()
  // Drawn, which comes after the status says that the data has arrived.
  await expect(tracesOf(page)).toHaveCount(1)
  const index = await indexOf(page, commit)
  const yRange = () =>
    plotOf(page).evaluate((element) => (element as PlotDiv)._fullLayout.yaxis.range)
  const before = await yRange()
  const position = await pointOf(page, 0, index)
  await plotOf(page).click({ position })
  const details = page.getByRole('dialog')
  await expect(details).toBeFocused()
  const display = await displayOf(details)
  // Where the details are on the plot, which the chip added moves down the page.
  const placement = async () => {
    const [box, plot] = [(await details.boundingBox())!, (await plotOf(page).boundingBox())!]
    return { x: box.x - plot.x, y: box.y - plot.y }
  }
  const placed = await placement()

  await details.getByRole('button', { name: 'Add baseline' }).click()

  await expect
    .poll(() => new URL(page.url()).searchParams.get('baseline'))
    .toBe(`libcxx/benchmarks/${LINUX}/${commit}`)
  const chips = page.getByRole('list', { name: 'Baselines added' })
  await expect(chips).toContainText(`libc++ › Microbenchmarks › ${LINUX} › ${display}`)
  await expect(tracesOf(page)).toHaveCount(2)
  // Its line runs through the point, which stays where it was, and so do its details.
  expect(await yRange()).toEqual(before)
  expect(await placement()).toEqual(placed)
  await expect(details.getByRole('button', { name: 'Remove baseline' })).toBeFocused()

  // Under its line, once loaded from the URL, the point keeps its tooltip and details, which
  // remove the baseline.
  await page.reload()
  await expect(page.getByText(/^1 of \d+ tests selected$/)).toBeVisible()
  await expect(tracesOf(page)).toHaveCount(2)
  await plotOf(page).hover({ position })
  await expect(page.locator('.hoverlayer')).toContainText('Click for details')
  await plotOf(page).click({ position })
  await details.getByRole('button', { name: 'Remove baseline' }).click()
  await expect(tracesOf(page)).toHaveCount(1)
  expect(new URL(page.url()).searchParams.has('baseline')).toBe(false)
  await expect(details.getByRole('button', { name: 'Add baseline' })).toBeFocused()
})

test("draws a long history's points without markers until zoomed in, and they keep their tooltip and details (GR1, GR9, GR11)", async ({
  page,
  request,
  tokenFor,
}, testInfo) => {
  // One more commit than are marked in view (MARKED_POSITIONS in chart-markers.ts).
  const runs = Array.from({ length: 201 }, (_, i) => ({
    machine: 'm1',
    commit: `c${i}`,
    ordinal: i + 1,
    tests: [{ name: 'bench', samples: [{ execution_time: 1 + (i % 10) / 10 }] }],
  }))
  await ownSuite(request, tokenFor, testInfo, runs, async (suite) => {
    // With a baseline at the commit of the point, whose line runs through it.
    const query = new URLSearchParams({
      project: suite.project,
      suite: suite.suite,
      machine: 'm1',
      metric: 'execution_time',
      test: 'bench',
      baseline: `${suite.project}/${suite.suite}/m1/c100`,
    })
    await page.goto(`/graph?${query}`)
    await expect(tracesOf(page)).toHaveCount(2)
    const markers = page.locator('.scatterlayer .points path')
    await expect(markers).toHaveCount(0)

    const position = await pointOf(page, 'bench - m1', 100)
    await plotOf(page).hover({ position })
    // The point's tooltip, rather than the baseline's, which has no such line.
    await expect(page.locator('.hoverlayer')).toContainText('Click for details')
    await plotOf(page).click({ position })
    const details = page.getByRole('dialog', { name: 'bench on m1 at c100' })
    await expect(details).toBeFocused()
    await page.keyboard.press('Escape')

    // Zoomed in around it, the points have their markers, those in view only, until the zoom is
    // reset.
    await zoomAround(page, position)
    await expect.poll(() => markers.count()).toBeGreaterThan(0)
    expect(await markers.count()).toBeLessThan(runs.length / 2)
    // Away from any point, whose details the first click would open.
    await plotOf(page).dblclick({ position: { x: position.x, y: 20 } })
    await expect(markers).toHaveCount(0)
  })
})

test('highlights a commit with a band of fixed width, circling its point (GR16)', async ({
  page,
  request,
}) => {
  const commit = await middleCommit(request)
  await page.goto(`${LINUX_TEST}&highlight=${commit}`)
  // Named as the trace is, its test name escaped (see client/src/pages/graph/chart.ts).
  const circle = `BM_num_get&lt;void*&gt; - ${LINUX} - highlighted`
  await expect.poll(() => draws(page, circle)).toBe(true)

  const index = await indexOf(page, commit)
  const band = plotOf(page).locator('.shapelayer path')
  // Centred on the point, relative to the plot as pointOf places it, and 12 pixels wide.
  const expectAround = async () => {
    const { x } = await pointOf(page, 0, index)
    const plot = (await plotOf(page).boundingBox())!
    const box = (await band.boundingBox())!
    expect(Math.abs(box.x - plot.x + box.width / 2 - x)).toBeLessThan(1)
    expect(Math.round(box.width)).toBe(12)
  }
  await expectAround()

  // The point keeps its tooltip and details.
  const position = await pointOf(page, 0, index)
  await plotOf(page).hover({ position })
  await expect(page.locator('.hoverlayer')).toContainText('Click for details')
  await plotOf(page).click({ position })
  const details = page.getByRole('dialog')
  await expect(details).toBeFocused()
  const display = await displayOf(details)
  // Its details remove the highlight, and put it back, staying open (GR11).
  await details.getByRole('button', { name: 'Remove highlight' }).click()
  await expect(band).toHaveCount(0)
  expect(new URL(page.url()).searchParams.has('highlight')).toBe(false)
  await details.getByRole('button', { name: 'Highlight commit' }).click()
  await expect(band).toHaveCount(1)
  expect(new URL(page.url()).searchParams.get('highlight')).toBe(commit)
  await expect(details.getByRole('button', { name: 'Remove highlight' })).toBeFocused()
  await page.keyboard.press('Escape')

  // Zoomed in around it, it keeps its width.
  const before = await xRange(page)
  await zoomAround(page, await pointOf(page, 0, index))
  await expect.poll(() => xRange(page)).not.toEqual(before)
  await expectAround()

  const chip = page.getByRole('list', { name: 'Highlighted commits' })
  await expect(chip).toContainText(`Highlighted: ${display}`)
  await chip.getByRole('button', { name: `Remove the highlight of ${display}` }).click()
  await expect(band).toHaveCount(0)
  await expect.poll(() => draws(page, circle)).toBe(false)
  expect(new URL(page.url()).searchParams.has('highlight')).toBe(false)
})

test('plots each metric in a panel of its own, with a line across them at a point hovered (GR1, GR10)', async ({
  page,
}) => {
  await page.goto(`${LINUX_TEST}&metric=cycles`)
  await expect(tracesOf(page)).toHaveCount(2)
  // The metric selector counts the metrics, and lists them from the top panel on hover.
  await expect(selectButton(page, 'Metrics')).toHaveText(/^2 selected/)
  await expect(selectButton(page, 'Metrics')).toHaveAccessibleDescription(
    'Execution Time, Cycles Elapsed',
  )
  // Each panel's y-axis is titled with its metric and unit.
  await expect(plotOf(page).locator('text.ytitle')).toHaveText('Execution Time (s)')
  await expect(plotOf(page).locator('text.y3title')).toHaveText('Cycles Elapsed (cycles)')

  // A point of the bottom panel, in the middle of the history, and the same commit's above it.
  const index = await plotOf(page).evaluate(
    (element) => Math.floor((element as PlotDiv)._fullData[1].x.length / 2),
  )
  const below = await pointOf(page, 1, index)
  const above = await pointOf(page, 0, index)
  expect(below.y).toBeGreaterThan(above.y)
  const line = page.locator('[class*="hoverLine"]')
  await expect(line).toHaveCount(0)

  await plotOf(page).hover({ position: below })
  await expect(page.locator('.hoverlayer')).toContainText('Cycles Elapsed: ')
  // From the top panel to the bottom one, at the commit hovered.
  const plot = (await plotOf(page).boundingBox())!
  const box = (await line.boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - plot.x - below.x)).toBeLessThan(1)
  expect(box.y - plot.y).toBeLessThan(above.y)
  expect(box.y + box.height - plot.y).toBeGreaterThan(below.y)

  await plotOf(page).hover({ position: { x: 5, y: 5 } })
  await expect(line).toHaveCount(0)
})

test('resets the zoom of every panel on a double-click in any of them (GR5)', async ({ page }) => {
  await page.goto(`${LINUX_TEST}&metric=cycles`)
  await expect(tracesOf(page)).toHaveCount(2)
  const axis = (name: string) =>
    plotOf(page).evaluate((element, name) => {
      const { range, autorange, _offset, _length } = (element as PlotDiv)._fullLayout[name]!
      return { range: [...range], autorange, _offset, _length }
    }, name)
  const full = (await axis('yaxis')).range
  const index = await plotOf(page).evaluate(
    (element) => Math.floor((element as PlotDiv)._fullData[0].x.length / 2),
  )

  await zoomAround(page, await pointOf(page, 0, index), 'y')
  await expect.poll(async () => (await axis('yaxis')).range).not.toEqual(full)

  // A double-click near the bottom of the bottom panel, away from its points, resets the top one.
  const { x } = await pointOf(page, 0, index)
  const bottom = await axis('yaxis3')
  const plot = (await plotOf(page).boundingBox())!
  await page.mouse.dblclick(plot.x + x, plot.y + bottom._offset + bottom._length - 4)
  await expect.poll(async () => (await axis('yaxis')).range).toEqual(full)
  // And stays reset as the chart is drawn again.
  await pickOption(page, 'Sample aggregation', 'max')
  await expect.poll(async () => (await axis('yaxis')).autorange).toBe(true)
})

test('leaves no bar to drag an axis by over a panel once a metric is added (GR1, GR5)', async ({
  page,
}) => {
  await page.goto(LINUX_TEST)
  await expect(tracesOf(page)).toHaveCount(1)
  await pickOption(page, 'Metrics', 'Cycles Elapsed')
  await page.keyboard.press('Escape')
  await expect(tracesOf(page)).toHaveCount(2)

  // Every element Plotly lets the pointer drag, but for each panel's own, that sits over a panel.
  const over = () =>
    plotOf(page).evaluate((element) => {
      const { xaxis, yaxis, yaxis3 } = (element as PlotDiv)._fullLayout
      const plot = element.getBoundingClientRect()
      const panels = [yaxis, yaxis3!].map((axis) => ({
        left: plot.x + xaxis._offset,
        right: plot.x + xaxis._offset + xaxis._length,
        top: plot.y + axis._offset,
        bottom: plot.y + axis._offset + axis._length,
      }))
      return [...element.querySelectorAll<SVGElement>('.draglayer .drag')]
        .filter((drag) => getComputedStyle(drag).pointerEvents !== 'none')
        .filter((drag) => !drag.classList.contains('nsewdrag'))
        .filter((drag) => {
          const box = drag.getBoundingClientRect()
          return panels.some(
            (panel) =>
              box.left < panel.right &&
              box.right > panel.left &&
              box.top < panel.bottom - 1 &&
              box.bottom > panel.top + 1,
          )
        })
        .map((drag) => drag.getAttribute('class'))
    })
  await expect.poll(over).toEqual([])
})
