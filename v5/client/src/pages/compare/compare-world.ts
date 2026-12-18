/**
 * The world the Compare page's tests run in: a mocked API holding a few suites, two machines, their
 * commits and runs, and the runs' samples and profiles, and the means to read what the page shows.
 */

import { screen, within } from '@testing-library/react'
import { HttpResponse } from 'msw'
import type { PlotData } from 'plotly.js'
import type { Schemas } from '../../api/client'
import type { SuiteSchema } from '../../api/suites'
import {
  statisticsOf,
  type Change,
  type ComparisonRow,
  type Difference,
  type Interval,
  type Status,
} from './comparison'
import {
  BARE_SUITE,
  SUITE,
  commit,
  cursorPage,
  machine,
  metric,
  run,
  sample,
  uuidOf,
} from '../../test/fixtures'
import { uuidPrefix } from '../../format'
import { errorResponse, mockApi } from '../../test/mock-api'
import {
  mockCommits,
  mockMachines,
  mockResolve,
  mockRuns,
  mockSuites,
  rowsOf,
  table,
} from '../../test/page'
import { server } from '../../test/server'
import { chartProps } from '../../test/chart-props'

/** A suite declaring libcxx's metric alike, and one of its own. */
const OTHER_SUITE: SuiteSchema = {
  ...BARE_SUITE,
  name: 'other',
  metrics: [SUITE.metrics[0], metric('compile_time', { display_name: 'Compile Time' })],
}

/** A suite declaring libcxx's metric with another unit, so that it cannot be compared with it. */
const MILLIS_SUITE: SuiteSchema = {
  ...BARE_SUITE,
  name: 'millis',
  metrics: [{ ...SUITE.metrics[0], unit: 'milliseconds', unit_abbrev: 'ms' }],
}

const MACHINES = ['m1', 'm2']

/** The runs of each machine at each commit, under `machine/commit`, by the hex of their UUIDs. */
const RUNS: Record<string, string[]> = {
  'm1/c1': ['1', '2'],
  'm1/c2': ['3'],
  'm2/c2': ['4'],
}

/** Each run's samples, by the hex of its UUID: each test's values of `execution_time`. */
const SAMPLES: Record<string, [test: string, value: number][]> = {
  '1': [
    ['a', 1],
    ['b', 2],
  ],
  '2': [['a', 3]],
  '3': [
    ['a', 4],
    ['c', 5],
  ],
  '4': [['a', 1]],
}

/** The suites of the world, unless it is given others. */
export const SUITES = [SUITE, OTHER_SUITE, MILLIS_SUITE]

/** Every suite's runs and samples are the same: their machines, commits and tests. */
export interface World {
  suites?: SuiteSchema[]
  runs?: Record<string, string[]>
  samples?: Record<string, [string, number][]>
  /** How `GET runs/{uuid}/samples` answers a run, by its UUID's hex, if not with its samples. */
  sampleAnswer?: (hex: string) => Response | undefined
  /** How `GET runs` answers a query, if not with the runs it names. */
  runsAnswer?: (query: URLSearchParams) => Response | undefined
  /** The tests each run has a profile of, by the hex of its UUID: by default, none. */
  profiles?: Record<string, string[]>
  /** How `GET runs/{uuid}/profiles` answers a run, by its UUID's hex, if not with its profiles. */
  profilesAnswer?: (hex: string) => Response | undefined
  /** The commits without an ordinal: the others have their number, `c2` the ordinal 2. */
  adHoc?: string[]
  /** The branches of commits that have one, by commit string: by default, none has. */
  branches?: Record<string, string>
  /** The `svn_revision` of commits that have one, libcxx's display field, by commit string. */
  revisions?: Record<string, string>
  /** The display names of the machines that have one, by name (AR23). */
  displayNames?: Record<string, string>
  /** The runs that declare their samples independent, by their UUIDs' hex: by default, none. */
  independent?: string[]
}

/** The hex a run's UUID is made of (see `uuidOf`). */
const hexOf = (uuid: string) => uuid[0]

/**
 * Mock the API for the Compare page: the suites, and the world described in each of them. Returns
 * the hex of each run whose samples were asked for, in order.
 */
export function mockWorld({
  suites = SUITES,
  runs = RUNS,
  samples = SAMPLES,
  sampleAnswer,
  runsAnswer,
  profiles = {},
  profilesAnswer,
  adHoc = [],
  branches = {},
  revisions = {},
  displayNames = {},
  independent = [],
}: World = {}) {
  const sampled: string[] = []
  mockSuites(suites)
  mockMachines(() => ({
    items: MACHINES.map((name) => machine(name, { display_name: displayNames[name] ?? null })),
  }))
  const commitOf = (value: string) =>
    commit(value, {
      ordinal: adHoc.includes(value) ? null : Number(value.slice(1)),
      branch: branches[value] ?? null,
      fields: { svn_revision: revisions[value] ?? null, commit_info: null },
    })
  mockResolve([...new Set(Object.keys(runs).map((key) => key.split('/')[1]))].map(commitOf))
  // The commits a machine has runs at, as a commit picker lists or looks them up (AR15).
  mockCommits((query) => {
    const machineName = query.get('machine')
    const held = Object.keys(runs)
      .filter((key) => machineName === null || key.startsWith(`${machineName}/`))
      .map((key) => key.split('/')[1])
    const only = query.get('commit')
    return cursorPage(
      [...new Set(held)]
        .filter((value) => only === null || value === only)
        .map(commitOf),
    )
  })
  mockRuns((query) => {
    const key = `${query.get('machine')}/${query.get('commit')}`
    const profiled = query.get('has_profiles') === 'true'
    return cursorPage(
      (runs[key] ?? []).flatMap((hex, i) =>
        profiled && profiles[hex] === undefined
          ? []
          : run(hex, {
              machine: query.get('machine')!,
              commit: query.get('commit')!,
              measured_at: `2026-08-2${i}T10:00:00Z`,
              independent_samples: independent.includes(hex),
            }),
      ),
    )
  })
  // These come after `mockCommits` and `mockRuns`, so they answer first, and fall back on them.
  // E3 answers `machine=` with a 404 when the machine does not exist.
  server.use(
    mockApi('get', '/api/projects/{project}/suites/{suite}/commits', ({ request }) => {
      const name = new URL(request.url).searchParams.get('machine')
      if (name !== null && !MACHINES.includes(name)) {
        return errorResponse(404, 'not_found', 'No such machine') as never
      }
    }),
    mockApi('get', '/api/projects/{project}/suites/{suite}/runs', ({ request }) => {
      const answer = runsAnswer?.(new URL(request.url).searchParams)
      if (answer !== undefined) return answer as never
    }),
    mockApi('get', '/api/projects/{project}/suites/{suite}/runs/{uuid}/profiles', ({ params }) => {
      const hex = hexOf(params.uuid)
      const answer = profilesAnswer?.(hex)
      if (answer !== undefined) return answer as never
      const tests = profiles[hex] ?? []
      return HttpResponse.json({ items: tests.map((test) => ({ test, uuid: uuidOf('f') })) })
    }),
  )
  server.use(
    mockApi('get', '/api/projects/{project}/suites/{suite}/runs/{uuid}/samples', ({ params }) => {
      const hex = hexOf(params.uuid)
      sampled.push(hex)
      const answer = sampleAnswer?.(hex)
      if (answer !== undefined) return answer as never
      const items: Schemas['Sample'][] = (samples[hex] ?? []).map(([test, value]) =>
        sample(test, { execution_time: value }),
      )
      return HttpResponse.json(cursorPage(items))
    }),
  )
  return sampled
}

/** The URL of a comparison of libcxx's m1 at c1 (runs 1 and 2) with m1 at c2 (run 3). */
export const COMPARED =
  '/compare?project_a=llvm&suite_a=libcxx&machine_a=m1&commit_a=c1&project_b=llvm&suite_b=libcxx&machine_b=m1&commit_b=c2' +
  '&metric=execution_time'

/**
 * The comparison of COMPARED: a doubles, but is inconclusive, with only 1 run on side B, b is on
 * side A only, c on side B only.
 */
export const ROWS = [
  'Geomean | 2 | 4 | 2 | +100.00% | 2.0000 | Regressed',
  'a | 2 | 4 | 2 | +100.00% | 2.0000 | Inconclusive',
  'b | 2 | N/A | N/A | N/A | N/A | N/A',
  'c | N/A | 5 | N/A | N/A | N/A | N/A',
]

/**
 * A comparison in which a changes by 0.5% and d by 50%, b and c being on one side only, all
 * inconclusive, with only 1 run on side B.
 */
export const CHANGES: World = {
  samples: {
    '1': [
      ['a', 100],
      ['b', 2],
      ['d', 2],
    ],
    '2': [
      ['a', 100],
      ['d', 2],
    ],
    '3': [
      ['a', 100.5],
      ['c', 5],
      ['d', 3],
    ],
  },
}

/**
 * A comparison in which both sides of COMPARED have 2 runs, side B's being 3 and 5 (CP2 "Status
 * classification"): `up` regresses, `down` improves, `flat` is unchanged, `wild` straddles the
 * margin, `one` has 1 run on side A, `neg` a negative run value, and `only` is on side A only.
 */
export const CLASSIFIED: World = {
  runs: { ...RUNS, 'm1/c2': ['3', '5'] },
  samples: {
    '1': [
      ['up', 100],
      ['down', 10],
      ['flat', 100],
      ['wild', 100],
      ['one', 10],
      ['neg', 2],
      ['only', 1],
    ],
    '2': [
      ['up', 102],
      ['down', 10.1],
      ['flat', 100.2],
      ['wild', 200],
      ['neg', -1],
    ],
    '3': [
      ['up', 150],
      ['down', 5],
      ['flat', 100.1],
      ['wild', 110],
      ['one', 10],
      ['neg', 1],
    ],
    '5': [
      ['up', 152],
      ['down', 5.05],
      ['flat', 100.3],
      ['wild', 300],
      ['one', 10.1],
      ['neg', 1],
    ],
  },
}

/**
 * A comparison in which both sides of COMPARED have 2 runs, as in CLASSIFIED, of tests with runs of
 * 0 (CP2 "Interval of the difference"): `appeared` regresses from 0, `gone` improves to 0, `zero`
 * stays 0, `spike` is 0 on side A and once 3 on side B, and `stray` has a single run of 0, on side
 * A, which is its value with the run aggregation `min`, and regresses.
 */
export const WITH_ZERO: World = {
  runs: CLASSIFIED.runs,
  samples: {
    '1': [
      ['appeared', 0],
      ['gone', 3],
      ['zero', 0],
      ['spike', 0],
      ['stray', 0],
    ],
    '2': [
      ['appeared', 0],
      ['gone', 3.1],
      ['zero', 0],
      ['spike', 0],
      ['stray', 4],
    ],
    '3': [
      ['appeared', 5],
      ['gone', 0],
      ['zero', 0],
      ['spike', 0],
      ['stray', 50],
    ],
    '5': [
      ['appeared', 5.2],
      ['gone', 0],
      ['zero', 0],
      ['spike', 3],
      ['stray', 50.5],
    ],
  },
}

/**
 * A comparison in which side A has one run, 1, and side B two, 3 and 5, of which 1 and 3 declare
 * their samples independent (CP2 "Replicates"): with only 3 selected on side B, the replicates are
 * samples, `up` regresses, `down` improves, `flat` is unchanged, `one` has 1 sample on side A, and
 * `neg` a negative one. With 5 too, they are the runs' values, and side A has only one.
 */
export const INDEPENDENT: World = {
  runs: { ...RUNS, 'm1/c1': ['1'], 'm1/c2': ['3', '5'] },
  independent: ['1', '3'],
  samples: {
    '1': [
      ['up', 100],
      ['up', 101],
      ['up', 99],
      ['down', 10],
      ['down', 10.1],
      ['down', 9.9],
      ['flat', 100],
      ['flat', 100.2],
      ['flat', 99.9],
      ['one', 10],
      ['neg', 2],
      ['neg', -1],
    ],
    '3': [
      ['up', 150],
      ['up', 151],
      ['up', 149],
      ['down', 5],
      ['down', 5.05],
      ['down', 4.95],
      ['flat', 100.1],
      ['flat', 100],
      ['flat', 99.95],
      ['one', 10],
      ['one', 10.1],
      ['neg', 1],
      ['neg', 1],
    ],
    '5': [
      ['up', 152],
      ['down', 5.1],
      ['flat', 100.2],
      ['one', 10.2],
      ['neg', 1],
    ],
  },
}

/** The samples of side A's runs in `EXACT`: each run measures the same. */
const EXACT_A: [string, number][] = [
  ['same', 4],
  ['up', 100],
  ['down', 100],
  ['appeared', 0],
  ['gone', 5],
  ['zero', 0],
]

/**
 * A comparison of libcxx's metric, made deterministic (CP2 "Exact comparison"), from 2 runs on side
 * A to 1 on side B: same stays at 4, up and down change by 1%, appeared goes from 0 to 5, gone from
 * 5 to 0, zero stays at 0, and only is on side B only.
 */
export const EXACT: World = {
  suites: [
    { ...SUITE, metrics: [{ ...SUITE.metrics[0], deterministic: true }] },
    OTHER_SUITE,
    MILLIS_SUITE,
  ],
  samples: {
    '1': EXACT_A,
    '2': EXACT_A,
    '3': [
      ['same', 4],
      ['up', 101],
      ['down', 99],
      ['appeared', 5],
      ['gone', 0],
      ['zero', 0],
      ['only', 1],
    ],
  },
}

/** A change whose 90% confidence interval runs from `low` to `high`, both logarithms of ratios. */
export function logInterval(low: number, high: number, pValue = 0.5): Interval {
  return { kind: 'interval', confidence: 90, estimate: (low + high) / 2, low, high, pValue }
}

/** A change whose 90% confidence interval of the ratio runs from `low` to `high`. */
export function interval(low: number, high: number, pValue = 0.5): Interval {
  return logInterval(Math.log(low), Math.log(high), pValue)
}

/**
 * A change whose 90% confidence interval of the difference from side A's mean, `baseline`, as a
 * replicate of 0 or below gives, runs from `low` to `high`.
 */
export function difference(low: number, high: number, baseline = 0, pValue = 0.5): Difference {
  const estimate = (low + high) / 2
  return { kind: 'difference', confidence: 90, estimate, low, high, pValue, baseline }
}

/** A change with only one run on side A. */
const ONE_RUN: Change = { kind: 'tooFew', sides: 'A' }

/** A compared row of `test`, valued `a` and `b`, with the ratio and Delta % they give. */
export function comparedRow(
  test: string,
  a: number | null,
  b: number | null,
  status: Status = 'inconclusive',
  change: Change = ONE_RUN,
) {
  const statistics = { ...statisticsOf([]), runs: 0 }
  const ratio = a !== null && b !== null && a !== 0 ? b / a : null
  const delta = a !== null && b !== null ? b - a : null
  return {
    test,
    a,
    b,
    delta,
    deltaPct: delta === null ? null : delta === 0 ? 0 : (delta / Math.abs(a!)) * 100,
    ratio,
    status,
    change,
    margin: 5,
    replicates: 'runs',
    statisticsA: statistics,
    statisticsB: statistics,
  } satisfies ComparisonRow
}

/** What the page last handed its chart (see test/chart.tsx). */
export const chart = () => chartProps(screen.getByRole('img', { name: /^Ratio of B to A/ }))

/** The bars of the chart, as their log2 ratios. */
export const barsOf = () => (chart().data[0] as PlotData).y as number[]

/** The rows of the comparison table, once it shows, without the cell of their checkbox. */
export async function comparison() {
  return rowsOf(await table('Comparison')).map((row) => row.replace(/^ \| /, ''))
}

/** The tests the comparison table lists, in order, without the geomean. */
export const listedTests = async () =>
  (await comparison()).slice(1).map((row) => row.split(' | ')[0])

/** The status of `test`'s row, if the table shows it. */
export const statusShown = async (test: string) =>
  (await comparison())
    .find((row) => row.startsWith(`${test} |`))
    ?.split(' | ')
    .at(-1)

/** The controls of `side`, whose fields are named without it: "Suite", "Machine", "Commit". */
export function sideOf(side: 'A' | 'B') {
  return screen.getByRole('region', { name: new RegExp(`^Side ${side} `) })
}

/** The checkbox of the run `hex` of `side`, whether or not it declares its samples independent. */
export function runBox(hex: string, side: 'A' | 'B') {
  const name = new RegExp(`^Run ${uuidPrefix(uuidOf(hex))}(, independent samples)?$`)
  return within(sideOf(side)).getByRole('checkbox', { name })
}

/** The checkbox showing `test`'s row (CP2 "Hidden tests"). */
export const showBox = (test: string) => screen.getByRole('checkbox', { name: `Show ${test}` })
