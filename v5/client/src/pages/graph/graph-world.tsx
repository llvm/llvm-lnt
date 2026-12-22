/**
 * The world the Graph page's tests run in: a mocked API holding two suites, two machines, their
 * tests, commits and samples, and the means to read what the page shows and hands its chart.
 */

import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse } from 'msw'
import type { Layout, PlotData } from 'plotly.js'
import { expect } from 'vitest'
import type { Schemas } from '../../api/client'
import type { SuiteSchema } from '../../api/suites'
import { chartProps } from '../../test/chart-props'
import { BARE_SUITE, SUITE, commit, cursorPage, machine, metric } from '../../test/fixtures'
import { mockApi, mockSeries, ndjsonResponse } from '../../test/mock-api'
import { main, mockBranches, mockCommits, mockMachines, mockSuites } from '../../test/page'
import { toggleOptions } from '../../test/select'
import { server } from '../../test/server'

/** libcxx, with two numeric metrics and one that cannot be plotted. */
export const GRAPH_SUITE: SuiteSchema = {
  ...SUITE,
  metrics: [
    SUITE.metrics[0],
    metric('compile_time', { display_name: 'Compile Time' }),
    metric('hash', { type: 'text' }),
  ],
}

/** A suite with a metric, but none numeric. */
export const TEXT_SUITE: SuiteSchema = {
  ...BARE_SUITE,
  name: 'text_only',
  metrics: [metric('hash', { type: 'text' })],
}

/** A sample: its commit, its run (one per letter), and its value. */
export type Sample = [commit: string, run: string, value: number | string, measuredAt?: string]

export interface World {
  machines?: string[]
  /** The tests of each machine, for any metric. */
  tests?: Record<string, string[]>
  /** The commits without a branch each machine has runs at, by ordinal. */
  commits?: Record<string, number[]>
  /**
   * A branch, and the commits of it each machine has runs at, by ordinal: `r10` for ordinal 10, say
   * (see `branchCommitAt`).
   */
  branch?: { name: string; commits: Record<string, number[]> }
  /** What the list of branches waits for before it is answered. */
  branchesWait?: () => Promise<void>
  /** GRAPH_SUITE's default branch (D4), none if left out. */
  defaultBranch?: string
  /** The samples of each test on each machine, under `machine/test`. */
  samples?: Record<string, Sample[]>
  /** The samples of the metrics named, in place of `samples`, which are any other metric's. */
  samplesOf?: Record<string, Record<string, Sample[]>>
  /** What the list of suites waits for before it is answered. */
  suitesWait?: () => Promise<void>
  /** The suites besides GRAPH_SUITE and TEXT_SUITE, which hold the same machines and data. */
  suites?: SuiteSchema[]
  /** The tests of each machine in the suites named, in place of `tests`. */
  testsIn?: Record<string, Record<string, string[]>>
}

export const MACHINES = ['m1', 'm2']
export const TESTS = { m1: ['a', 'b', 'c'], m2: ['b', 'c', 'd'] }
export const COMMITS = { m1: [10, 20, 30], m2: [20, 30, 40] }
export const SAMPLES: Record<string, Sample[]> = {
  'm1/a': [
    ['c10', 'r1', 1],
    ['c20', 'r2', 2],
  ],
  'm1/b': [['c10', 'r1', 3]],
  'm2/b': [['c40', 'r3', 4]],
}

export const commitAt = (ordinal: number) =>
  commit(`c${ordinal}`, { ordinal, fields: { svn_revision: `r${ordinal}`, commit_info: null } })

/** The commit of `branch` at `ordinal`, named after it with an `r`: `r10` for ordinal 10, say. */
const branchCommitAt = (ordinal: number, branch: string) =>
  commit(`r${ordinal}`, {
    ordinal,
    branch,
    fields: { svn_revision: `b${ordinal}`, commit_info: null },
  })

/**
 * Whether `query` keeps the commits of `branch`, null for those without one: its `branch=` or
 * `has_branch=false`, if it has either (E3).
 */
function keeps(query: URLSearchParams, branch: string | null): boolean {
  if (query.has('branch')) return query.get('branch') === branch
  return query.get('has_branch') !== 'false' || branch === null
}

/** A line of `GET /series` for `metric`, the one metric the Graph page asks for at a time. */
export const pointOf = (
  machineName: string,
  test: string,
  [commit, run, value, measuredAt = '2026-08-25T14:22:41Z']: Sample,
  metric = 'execution_time',
) =>
  ({
    test,
    machine: machineName,
    metrics: { [metric]: value },
    commit,
    ordinal: Number(commit.slice(1)),
    run_uuid: run,
    submitted_at: '2026-08-25T14:22:41Z',
    measured_at: measuredAt,
    tag: null,
    branch: null,
  }) satisfies Schemas['DataPoint']

/** What the page asked of the API. */
export interface Recorded {
  /**
   * What `GET /series` was asked for, in order: in which suite, as `{project}/{suite}`, the query,
   * and the signal of each request.
   */
  series: { suite: string; query: URLSearchParams; signal: AbortSignal }[]
  /** The tests listed with `GET tests`, in order, as `{project}/{suite}/{machine}`. */
  tests: string[]
  /** The commits looked up with `GET commits?commit=`, in order, as `{machine}/{commit}`. */
  lookups: string[]
  /** The queries of `GET commits`, in order. */
  commits: URLSearchParams[]
  /** The queries of `GET branches`, in order. */
  branches: URLSearchParams[]
}

/**
 * Mock the API for the Graph page: GRAPH_SUITE and TEXT_SUITE, and the world described, in every
 * suite. `GET /series` answers the data of the tests named, at `commit` if given, in one chunk.
 */
export function mockWorld({
  machines = MACHINES,
  tests = TESTS,
  commits = COMMITS,
  branch,
  branchesWait,
  defaultBranch,
  samples = SAMPLES,
  samplesOf = {},
  suitesWait,
  suites = [],
  testsIn = {},
}: World = {}): Recorded {
  const graphSuite = { ...GRAPH_SUITE, default_branch: defaultBranch ?? null }
  mockSuites([graphSuite, TEXT_SUITE, ...suites], { wait: suitesWait })
  // Null if some machine has a commit without a branch, then the world's branch.
  const unbranched = Object.values(commits).some((ordinals) => ordinals.length > 0)
  const branches = mockBranches([...(unbranched ? [null] : []), ...(branch ? [branch.name] : [])], {
    wait: branchesWait,
  })
  const recorded: Recorded = { series: [], tests: [], lookups: [], commits: [], branches }
  mockMachines(() => ({ items: machines.map((name) => machine(name)) }))
  server.use(
    mockApi('get', '/api/projects/{project}/suites/{suite}/tests', ({ request, params }) => {
      const machineName = new URL(request.url).searchParams.get('machine')!
      recorded.tests.push(`${params.project}/${params.suite}/${machineName}`)
      const listed = testsIn[params.suite as string] ?? tests
      return HttpResponse.json(testPage(listed[machineName] ?? []))
    }),
  )
  mockCommits((query) => {
    recorded.commits.push(query)
    const machineName = query.get('machine')!
    const listed = [
      ...(keeps(query, null) ? (commits[machineName] ?? []).map(commitAt) : []),
      ...(branch && keeps(query, branch.name)
        ? (branch.commits[machineName] ?? []).map((at) => branchCommitAt(at, branch.name))
        : []),
    ]
    const only = query.get('commit')
    if (only !== null) recorded.lookups.push(`${query.get('machine')}/${only}`)
    return cursorPage(only === null ? listed : listed.filter((entry) => entry.value === only))
  })
  answerSeries(recorded, (query) => {
    const machineName = query.get('machine')!
    const commit = query.get('commit')
    const metric = query.get('metric')!
    const measured = samplesOf[metric] ?? samples
    // The world's branch's commits are named with an `r` (see `branchCommitAt`).
    const kept = (at: string) => keeps(query, at.startsWith('r') ? (branch?.name ?? null) : null)
    const points = query.getAll('test').flatMap((test) =>
      (measured[`${machineName}/${test}`] ?? [])
        .filter(([at]) => (commit === null || at === commit) && kept(at))
        .map((s) => pointOf(machineName, test, s, metric)),
    )
    return ndjsonResponse([points])
  })
  return recorded
}

/** Answer `GET /series` with `respond`, given the request's query, recording it in `recorded`. */
export function answerSeries(recorded: Recorded, respond: (query: URLSearchParams) => Response) {
  server.use(
    mockSeries(({ request, params }) => {
      const query = new URL(request.url).searchParams
      const suite = `${params.project}/${params.suite}`
      recorded.series.push({ suite, query, signal: request.signal })
      return respond(query)
    }),
  )
}

/** A page of `GET /tests` listing `names`. */
export function testPage(names: string[]) {
  return cursorPage(names.map((name) => ({ name })))
}

/** What the page last handed the chart to draw. */
export function chart() {
  return chartProps(main().getByRole('img'))
}

/** The traces the chart was last given, as `name: commit=value...`. */
export function traces() {
  return chart().data.map((trace) => {
    const { name, x, y } = trace as PlotData
    const points = (x as string[]).map((value, i) => `${value}=${(y as number[])[i]}`)
    return `${name}: ${points.join(' ')}`
  })
}

/** The names of the traces the chart was last given, in order. */
export function drawn() {
  return (chart().data as PlotData[]).map((trace) => trace.name)
}

export function layout(): Partial<Layout> {
  return chart().layout
}

export function testTable() {
  return within(main().getByRole('table', { name: 'Tests' }))
}

/** The tests the table lists, in order. */
export function listed() {
  return testTable()
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[2].textContent)
}

export const box = (test: string) => testTable().getByRole('checkbox', { name: test })

export async function addMachine(name: string) {
  const user = userEvent.setup()
  const input = await screen.findByRole('combobox', { name: 'Machines' })
  await waitFor(() => expect(input).toBeEnabled())
  await user.type(input, name)
  await user.click(await screen.findByRole('option', { name }))
}

/** Check the metric labelled `label` in the metric selector, or uncheck it if checked (GR1). */
export function toggleMetric(label: string) {
  return toggleOptions('Metrics', [label])
}

/** GRAPH_SUITE's execution time on both machines, on the commits without a branch (GR14). */
export const GRAPHED =
  '/graph?project=llvm&suite=libcxx&branch=&machine=m1&machine=m2&metric=execution_time'
