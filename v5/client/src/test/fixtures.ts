/**
 * Builders of the API's objects for tests, with defaults, so that a test only spells out what it is
 * about.
 */

import type { Schemas } from '../api/client'
import { suiteRef, type ProjectName, type Suite, type SuiteSchema } from '../api/suites'
import type { Commit, Metric } from '../schema'

/** The repository of a suite that sets none of its keys (D4). */
export const NO_REPOSITORY: SuiteSchema['repository'] = {
  label: null,
  commit_url: null,
  range_url: null,
}

/** The project the suites of tests are in, unless they say otherwise. */
export const PROJECT: ProjectName = { name: 'llvm', display_name: null }

/** `schema`, as a suite of `project`. */
export function inProject(schema: SuiteSchema, project: ProjectName = PROJECT): Suite {
  return { ...schema, project }
}

/**
 * A suite like libcxx: a display field, labelled and unlabelled fields, a non-text one, listed and
 * unlisted ones, and a repository.
 */
export const SUITE: Suite = {
  project: PROJECT,
  name: 'libcxx',
  display_name: null,
  default_branch: null,
  metrics: [
    {
      name: 'execution_time',
      type: 'real',
      display_name: 'Execution Time',
      unit: 'seconds',
      unit_abbrev: 's',
      bigger_is_better: false,
      dashboard: true,
      deterministic: false,
    },
  ],
  machine_fields: [
    { name: 'hardware', type: 'text', display_name: 'Hardware', searchable: true, listed: true },
    { name: 'os', type: 'text', display_name: null, searchable: true, listed: false },
    { name: 'core_count', type: 'integer', display_name: 'Cores', searchable: false, listed: true },
  ],
  commit_fields: [
    {
      name: 'svn_revision',
      type: 'text',
      display_name: null,
      searchable: true,
      display: true,
      listed: false,
    },
    {
      name: 'commit_info',
      type: 'text',
      display_name: null,
      searchable: false,
      display: false,
      listed: true,
    },
  ],
  repository: {
    label: 'GitHub',
    commit_url: 'https://github.com/llvm/llvm-project/commit/{commit}',
    range_url: 'https://github.com/llvm/llvm-project/compare/{from}...{to}',
  },
}

/** A suite with no fields at all, and so no display field, and no repository. */
export const BARE_SUITE: Suite = {
  project: PROJECT,
  name: 'nts',
  display_name: null,
  default_branch: null,
  metrics: [],
  machine_fields: [],
  commit_fields: [],
  repository: NO_REPOSITORY,
}

/** The identity of `SUITE`. */
export const REF = suiteRef(PROJECT.name, SUITE.name)

/** The identity of `BARE_SUITE`. */
export const BARE_REF = suiteRef(PROJECT.name, BARE_SUITE.name)

/** A metric (D4), `real`, without a label or a unit, and not on the Dashboard unless given. */
export function metric(name: string, overrides: Partial<Metric> = {}): Metric {
  return {
    name,
    type: 'real',
    display_name: null,
    unit: null,
    unit_abbrev: null,
    bigger_is_better: false,
    dashboard: false,
    deterministic: false,
    ...overrides,
  }
}

export function machine(
  name: string,
  overrides: Partial<Schemas['Machine']> = {},
): Schemas['Machine'] {
  return {
    name,
    display_name: null,
    tracked: true,
    delete_after_inactive_days: null,
    fields: { hardware: null, os: null, core_count: null },
    last_run_at: null,
    ...overrides,
  }
}

export function commit(value: string, overrides: Partial<Commit> = {}): Commit {
  return {
    value,
    ordinal: null,
    tag: null,
    branch: null,
    delete_after_inactive_days: null,
    fields: { svn_revision: null, commit_info: null },
    ...overrides,
  }
}

/** A UUID made of `hex` repeated, so that its shortened form is easy to spell. */
export function uuidOf(hex: string): string {
  const h = hex.repeat(32).slice(0, 32)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/** A run whose UUID is `hex` repeated (see `uuidOf`). */
export function run(hex: string, overrides: Partial<Schemas['Run']> = {}): Schemas['Run'] {
  return {
    uuid: uuidOf(hex),
    machine: 'linux-x86_64',
    commit: 'abc123',
    submitted_at: '2026-08-25T14:22:41Z',
    measured_at: '2026-08-25T14:02:17Z',
    independent_samples: false,
    ...overrides,
  }
}

/** A run's detail (E4), with its `run_parameters`, none unless given. */
export function runDetail(
  hex: string,
  overrides: Partial<Schemas['RunDetail']> = {},
): Schemas['RunDetail'] {
  return { ...run(hex), run_parameters: {}, ...overrides }
}

/** A sample of `test` (E6), with a value for each of `metrics`, and none by default. */
export function sample(
  test: string,
  metrics: Schemas['Sample']['metrics'] = {},
): Schemas['Sample'] {
  return { test, metrics }
}

/** A regression in a list (E8), whose UUID is `hex` repeated (see `uuidOf`). */
export function regression(
  hex: string,
  overrides: Partial<Schemas['Regression']> = {},
): Schemas['Regression'] {
  return {
    uuid: uuidOf(hex),
    title: 'find_if slowdown',
    bug: null,
    state: 'detected',
    commit: null,
    created_at: '2026-08-31T15:03:36Z',
    machine_count: 0,
    test_count: 0,
    ...overrides,
  }
}

/** A regression's detail (E8): `regression(hex)`'s, with its notes and indicators. */
export function regressionDetail(
  hex: string,
  overrides: Partial<Schemas['RegressionDetail']> = {},
): Schemas['RegressionDetail'] {
  const { uuid, title, bug, state, commit, created_at } = regression(hex)
  return { uuid, title, bug, state, commit, created_at, notes: null, indicators: [], ...overrides }
}

/** I2's cursor envelope. */
export function cursorPage<Item>(items: Item[], next: string | null = null) {
  return { items, cursor: { next, previous: null } }
}

/** A trend item (E9) of `machine` at the commit `commit-{ordinal}`, with no tag unless given. */
export function trendPoint(
  machine: string,
  ordinal: number,
  value: number,
  overrides: Partial<Schemas['TrendPoint']> = {},
): Schemas['TrendPoint'] {
  return {
    machine,
    commit: `commit-${ordinal}`,
    ordinal,
    measured_at: '2026-08-25T14:22:41Z',
    tag: null,
    branch: null,
    value,
    ...overrides,
  }
}
