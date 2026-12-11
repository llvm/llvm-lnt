import { Fragment, useMemo } from 'react'
import { linkedAggregation } from '../../aggregation'
import { useResolvedCommit } from '../../api/commits'
import { runRefKey, type SampleState } from '../../api/runs'
import { ButtonLink } from '../../components/button-link'
import dialog from '../../components/chart-dialog.module.css'
import { RunSamplesTable } from '../../components/run-samples-table'
import { graphPath } from '../../paths'
import type { Metric } from '../../schema'
import { statusColumn, VALUE_COLUMNS } from './columns'
import { testRuns, type ComparisonRow, type ReplicateKind } from './comparison'
import type { Settings } from './settings'
import type { Side } from './use-side'

/**
 * The runs that `side`'s samples for `test` come from, with those samples (CP2), from the samples
 * of its selected runs, which `states` holds: the page has them all once it shows a comparison.
 */
function useTestRuns(
  side: Side,
  states: ReadonlyMap<string, SampleState>,
  metric: string,
  test: string,
) {
  const { suite } = side.settings
  const { data: runs } = side.runs
  const { selected } = side
  return useMemo(() => {
    const sampled = (runs ?? []).flatMap((run) => {
      const samples = selected?.has(run.uuid)
        ? states.get(runRefKey({ suite, uuid: run.uuid }))?.samples
        : undefined
      return samples === undefined ? [] : [{ ...run, samples }]
    })
    return testRuns(sampled, metric, test)
  }, [runs, selected, states, suite, metric, test])
}

/**
 * "View on graph" (CP3): the Graph of `test` in side B's context, on the branch of side B's commit,
 * with that commit highlighted, and side A's too when it has the same suite, machine and branch,
 * each once known to have an ordinal, without which a commit is not on the Graph's x-axis (GR3,
 * GR16). It leads nowhere while side B's commit is looked up, or once it has none. A failed lookup
 * leaves its commit out rather than block it, and side B's leaves out the branch too, for the
 * Graph's default (GR14).
 */
function useGraphLink(
  a: Side,
  b: Side,
  metric: Metric,
  test: string,
  settings: Pick<Settings, 'sample_agg' | 'run_agg'>,
): { to: string | null; why?: string } {
  const { suite, machine, commit } = b.settings
  const besideB = a.settings.suite === suite && a.settings.machine === machine
  const resolvedB = useResolvedCommit(suite, commit)
  const resolvedA = useResolvedCommit(suite, a.settings.commit, besideB).data
  const commitB = resolvedB.data
  if (resolvedB.isPending) return { to: null, why: "Side B's commit is still being looked up." }
  if (commitB?.ordinal === null) {
    return { to: null, why: "Side B's commit has no ordinal: it is not on the Graph's x-axis." }
  }
  const alongB = besideB && resolvedA != null && resolvedA.branch === commitB?.branch
  const highlight = [
    ...(alongB && resolvedA.ordinal !== null ? [a.settings.commit] : []),
    ...(commitB != null ? [commit] : []),
  ]
  const to = graphPath({
    suite,
    branch: commitB?.branch,
    machines: [machine],
    metric: metric.name,
    test,
    sampleAgg: linkedAggregation(settings.sample_agg),
    runAgg: linkedAggregation(settings.run_agg),
    highlight,
  })
  return { to }
}

interface Props {
  /** The row of the test whose bar was clicked. */
  row: ComparisonRow
  /** What the comparison's replicates are, which the status's tooltip names (CP2 "Replicates"). */
  replicates: ReplicateKind
  a: Side
  b: Side
  /** The samples of the sides' runs, by `runRefKey`. */
  states: ReadonlyMap<string, SampleState>
  metric: Metric
  settings: Pick<Settings, 'sample_agg' | 'run_agg'>
  /** The test's Profiles page, if its row links to one (CP2). */
  profile: string | undefined
}

/**
 * What the details of a test whose bar was clicked on the chart show (CP3): its values, as the table
 * shows them, each side's runs with their samples, and links to the test's history on the Graph
 * page, in side B's context, and to its profiles.
 */
export function BarDetails({ row, replicates, a, b, states, metric, settings, profile }: Props) {
  const { test } = row
  // The columns of the table the details show a test's values with: all but the test's own.
  const columns = [
    ...VALUE_COLUMNS.filter((column) => column.id !== 'test'),
    statusColumn(replicates),
  ]
  const runsA = useTestRuns(a, states, metric.name, test)
  const runsB = useTestRuns(b, states, metric.name, test)
  const graph = useGraphLink(a, b, metric, test, settings)

  return (
    <>
      <dl className={dialog.info}>
        {columns.map((column) => (
          <Fragment key={column.id}>
            <dt>{column.header}</dt>
            <dd>{column.cell(row)}</dd>
          </Fragment>
        ))}
      </dl>
      {[
        { letter: 'A', side: a, runs: runsA },
        { letter: 'B', side: b, runs: runsB },
      ].map(({ letter, side, runs }) => (
        <div key={letter}>
          <h3 className={dialog.heading}>Side {letter}</h3>
          <RunSamplesTable
            label={`Side ${letter} runs`}
            suite={side.settings.suite}
            metric={metric}
            runs={runs}
          />
        </div>
      ))}
      <div className={dialog.actions}>
        <ButtonLink to={graph.to} title={graph.why}>
          View on graph
        </ButtonLink>
        {profile !== undefined && <ButtonLink to={profile}>Profile</ButtonLink>}
      </div>
    </>
  )
}
