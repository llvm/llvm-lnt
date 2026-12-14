/**
 * The comparison of the Compare page's two sides (CP2 "Computation Reference"), from their selected
 * runs' samples, each step computed again only when what it depends on changes (see
 * comparison.ts).
 */

import { useMemo } from 'react'
import type { Schemas } from '../../api/client'
import type { SampleState } from '../../api/runs'
import { useSameElements } from '../../same-elements'
import type { Metric } from '../../schema'
import {
  changes,
  compareRows,
  joinSides,
  MIN_REPLICATES,
  replicateKind,
  runValues,
  sampleReplicates,
  sideSamples,
  sideValues,
  type ComparedTest,
  type ComparisonRow,
  type ReplicateKind,
} from './comparison'
import { chosenRuns } from './loading'
import { comparedExactly } from './metrics'
import { confidenceOf, type Settings } from './settings'
import type { Side, Sides } from './use-side'

type Sample = Schemas['Sample']

const NO_ROWS: ComparisonRow[] = []

/**
 * The samples of each of the runs `chosen` names (by `runRefKey`), in its order, as `states` has
 * them, once they have all arrived. With no run chosen, there is nothing to compare, rather than
 * nothing compared.
 */
export function samplesOfRuns(
  chosen: readonly string[],
  states: ReadonlyMap<string, SampleState>,
): Sample[][] | undefined {
  if (chosen.length === 0) return undefined
  const samples = chosen.map((key) => states.get(key)?.samples)
  return samples.every((entry) => entry !== undefined) ? samples : undefined
}

/** The samples of each of the runs `side` has selected, in the order they were measured. */
function useRunSamplesOf(
  side: Side,
  states: ReadonlyMap<string, SampleState>,
): Sample[][] | undefined {
  const chosen = chosenRuns(side)
  return useMemo(() => samplesOfRuns(chosen, states), [chosen, states])
}

/**
 * Whether each run `side` has selected declares its samples independent, once they are listed:
 * none until then.
 */
function independenceOf({ runs, selected }: Side): boolean[] {
  return (runs.data ?? [])
    .filter((run) => selected?.has(run.uuid))
    .map((run) => run.independent_samples)
}

/**
 * The side's samples for each test, once its selected runs' samples have arrived and `metric` is
 * known, the side's value of each, with the aggregations `settings` holds, and its replicates of
 * each, of the `kind` given. The samples are the same for as long as the side's runs' are, so that
 * they are not combined again when only another side's change.
 */
function useSideComparison(
  side: Side,
  states: ReadonlyMap<string, SampleState>,
  metric: string | undefined,
  { sample_agg: sampleAgg, run_agg: runAgg }: Pick<Settings, 'sample_agg' | 'run_agg'>,
  kind: ReplicateKind,
) {
  const runSamples = useSameElements(useRunSamplesOf(side, states))
  const samples = useMemo(
    () => (runSamples && metric !== undefined ? sideSamples(runSamples, metric) : undefined),
    [runSamples, metric],
  )
  const perRun = useMemo(() => samples && runValues(samples, sampleAgg), [samples, sampleAgg])
  const values = useMemo(() => perRun && sideValues(perRun, runAgg), [perRun, runAgg])
  // Samples as replicates are pooled apart from the runs' values, so that changing the sample
  // aggregation does not compute the changes again when it plays no part in them.
  const fromSamples = kind === 'samples'
  const pooled = useMemo(
    () => (fromSamples && samples ? sampleReplicates(samples) : undefined),
    [fromSamples, samples],
  )
  return { samples, replicates: fromSamples ? pooled : perRun, values }
}

export interface Comparison {
  /** The tests of the comparison, once both sides' samples have arrived and a metric is chosen. */
  tests: ComparedTest[] | undefined
  /** Their rows, or none until then. */
  rows: ComparisonRow[]
  /**
   * Whether both sides' suites mark the metric deterministic, so that its tests are compared
   * exactly, without a margin, a confidence, intervals or p-values (CP2 "Exact comparison").
   */
  exact: boolean
  /**
   * What the replicates are, which the tests' changes come from (CP2 "Replicates"), for what has
   * no row: each row names its own.
   */
  replicates: ReplicateKind
  /**
   * Whether a test can have a p-value: the comparison is not exact, and either the replicates are
   * samples, or both sides have at least 2 selected runs. Otherwise the P-value filter does not
   * apply (CP1).
   */
  pValues: boolean
  /** Side A's value of each test, which the shadows are compared with too (CP8). */
  valuesA: ReadonlyMap<string, number> | undefined
  biggerIsBetter: boolean
}

/** The comparison of sides `a` and `b` for `metric`, with the page's `settings`. */
export function useComparison(
  { a, b, states }: Pick<Sides, 'a' | 'b' | 'states'>,
  metric: Metric | undefined,
  settings: Settings,
): Comparison {
  const replicates = replicateKind(independenceOf(a), independenceOf(b))
  const sideA = useSideComparison(a, states, metric?.name, settings, replicates)
  const sideB = useSideComparison(b, states, metric?.name, settings, replicates)
  const { samples: samplesA, replicates: replicatesA, values: valuesA } = sideA
  const { samples: samplesB, replicates: replicatesB, values: valuesB } = sideB
  const tests = useMemo(
    () => (samplesA && samplesB ? joinSides(samplesA, samplesB) : undefined),
    [samplesA, samplesB],
  )
  // The tests' changes, which changing the margin does not compute again (CP2).
  const confidence = confidenceOf(settings)
  const exact = comparedExactly(metric?.name, a.schema, b.schema)
  const changed = useMemo(
    () =>
      tests &&
      replicatesA &&
      replicatesB &&
      changes(tests, replicatesA, replicatesB, confidence, exact),
    [tests, replicatesA, replicatesB, confidence, exact],
  )
  const biggerIsBetter = metric?.bigger_is_better ?? false
  const { margin } = settings
  const rows = useMemo(
    () =>
      tests && valuesA && valuesB && changed
        ? compareRows(tests, valuesA, valuesB, changed, { biggerIsBetter, margin, replicates })
        : NO_ROWS,
    [tests, valuesA, valuesB, changed, biggerIsBetter, margin, replicates],
  )
  const enoughRuns = [a, b].every((side) => chosenRuns(side).length >= MIN_REPLICATES)
  const pValues = !exact && (replicates === 'samples' || enoughRuns)
  return { tests, rows, exact, replicates, pValues, valuesA, biggerIsBetter }
}
