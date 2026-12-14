import type { ReactNode } from 'react'
import type { Suite } from '../../api/suites'
import { Badge } from '../../components/badge'
import { ErrorMessage, Loading } from '../../components/feedback'
import { SelectAllBox, SelectBox } from '../../components/select-box'
import { SideControls, SideFields } from '../../components/side-fields'
import { runsListFailed } from '../../components/side-selection'
import { UuidLink } from '../../components/uuid-link'
import { formatTimestamp, uuidPrefix } from '../../format'
import { runPath } from '../../paths'
import { SideCommitCard } from './repository-links'
import { CLEARED_WITH } from './settings'
import type { Side } from './use-side'
import styles from './compare.module.css'

interface Props {
  side: Side
  /** The side's heading: "Side A (Baseline)" or "Side B (New)". */
  title: string
  suites: Suite[]
  /** What the heading offers to do with the side, if anything, such as pinning it (CP8). */
  action?: ReactNode
}

/**
 * A side's controls (CP1): its suite, machine and commit, each choice clearing what depends on it,
 * with a ⓘ giving the commit's card, and the runs of the machine at the commit, every one selected
 * to begin with.
 */
export function SidePanel({ side, title, suites, action }: Props) {
  const { settings, schema, machines, update: onChange } = side
  const { machine, commit } = settings

  return (
    <SideControls title={title} action={action}>
      <SideFields
        suites={suites}
        schema={schema}
        machines={machines}
        machine={machine}
        commit={commit}
        commitAside={<SideCommitCard side={side} />}
        onSuite={(suite) => onChange({ suite, ...CLEARED_WITH.suite })}
        onMachine={(picked) =>
          // Another machine keeps the commit if it has runs at it, as the commit picker checks.
          onChange(
            picked === null
              ? { machine: '', ...CLEARED_WITH.machine }
              : { machine: picked, runs: [] },
          )
        }
        onCommit={(value) => onChange({ commit: value ?? '', ...CLEARED_WITH.commit })}
      />
      <RunList side={side} />
    </SideControls>
  )
}

/** What the badge of the runs that declare their samples independent says (CP1). */
const INDEPENDENT = 'independent samples'

/** That badge, saying on hover what `who` declares, and what it changes. */
function IndependentBadge({ who }: { who: string }) {
  const help =
    `${who} its samples independent: each was measured as independently as a new run would ` +
    'be. When every selected run of both sides does, the confidence intervals come from the ' +
    "samples rather than from the runs' values."
  return <Badge help={help}>{INDEPENDENT}</Badge>
}

/** The label of a checkbox, as assistive technology reads it with its badge, if `marked` (CP1). */
const withBadge = (label: string, marked: boolean) =>
  marked ? `${label}, ${INDEPENDENT}` : label

/**
 * The runs of the side's machine at its commit, in a box of their own that scrolls once they are
 * many, each selected with its checkbox, a range of them with Shift, or all at once from the
 * header. Those that declare their samples independent are marked: on the header, once, when
 * every run does, and otherwise each of them (CP1).
 */
function RunList({ side }: { side: Side }) {
  const { settings, runs, selection } = side
  if (!side.named) return <p className={styles.note}>Select a commit first.</p>
  if (runsListFailed(runs, side.machines, settings.machine)) {
    return (
      <ErrorMessage
        context="The runs could not be listed"
        error={runs.error}
        onRetry={() => void runs.refetch()}
      />
    )
  }
  if (runs.data === undefined) return <Loading label="Loading runs..." />
  if (runs.data.length === 0) return <p className={styles.note}>No runs.</p>
  const uuids = runs.data.map((run) => run.uuid)
  const allIndependent = runs.data.every((run) => run.independent_samples)
  return (
    <fieldset className={styles.runs}>
      <legend className={styles.runsLegend}>
        <SelectAllBox
          rows={selection}
          shown={uuids}
          label={withBadge('Select all runs', allIndependent)}
        />
        Runs
        {allIndependent && <IndependentBadge who="Every run of this commit declares" />}
      </legend>
      <div className={styles.runList}>
        {runs.data.map((run) => {
          const marked = run.independent_samples && !allIndependent
          return (
            <div key={run.uuid} className={styles.run}>
              <SelectBox
                rows={selection}
                rowKey={run.uuid}
                label={withBadge(`Run ${uuidPrefix(run.uuid)}`, marked)}
              />
              <span className={styles.runTime}>{formatTimestamp(run.measured_at)}</span>
              <UuidLink
                uuid={run.uuid}
                to={runPath(settings.suite, run.uuid)}
                label="UUID"
                className={styles.runUuid}
              />
              {marked && <IndependentBadge who="This run declares" />}
            </div>
          )
        })}
      </div>
    </fieldset>
  )
}
