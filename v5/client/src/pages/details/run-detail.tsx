import { useDeferredValue, useEffect, useMemo } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { VisuallyHidden } from 'react-aria-components'
import { authedApi, errorMessage, unwrap, type Schemas } from '../../api/client'
import { useMachineLabels } from '../../api/machines'
import { fetchSamplePage, runKey, runProfilesQuery, useRun } from '../../api/runs'
import { fullName, refOf, type Suite, type SuiteRef } from '../../api/suites'
import { useCursorPages, type CursorPages } from '../../api/use-cursor-pages'
import { ButtonLink } from '../../components/button-link'
import { CommitLink } from '../../components/commit-link'
import { ControlsPanel } from '../../components/controls-panel'
import { DataTable, type Column } from '../../components/data-table'
import { ErrorMessage, Loaded, Loading } from '../../components/feedback'
import { InfoBox, InfoRow } from '../../components/info-box'
import { SearchInput } from '../../components/search-input'
import { Select } from '../../components/select'
import { useTextFilter } from '../../components/use-text-filter'
import { WithSchema } from '../../components/with-schema'
import { compareStrings, formatTimestamp, plural, uuidPrefix, yesNo } from '../../format'
import { comparePath, machinePath, profilesPath } from '../../paths'
import {
  defaultMetric,
  formatMetricValue,
  isNumeric,
  labelOf,
  metricOptions,
  type Metric,
} from '../../schema'
import { stringParam, trimmedStringParam, useUrlState } from '../../url-state'
import { DetailActionRow } from './action-row'
import { CompareWithPrevious } from './compare-with-previous'
import { SuiteTrail } from './suite-trail'
import styles from './details.module.css'
import { useSuiteParams } from '../../suite-params'

type Run = Schemas['RunDetail']
type Sample = Schemas['Sample']

const PARAMS = {
  /** The metric whose values the samples table shows; none in the URL means the default one. */
  metric: stringParam(),
  test_filter: trimmedStringParam(),
}

/** The Run Detail page (DT2). */
export default function RunDetail() {
  const suite = useSuiteParams()
  const { uuid = '' } = useParams()
  return (
    <section>
      <SuiteTrail suite={suite} tab="runs" />
      <h1>Run: {uuid}</h1>
      <WithSchema suite={suite}>
        {/* Keyed, so that nothing of a run's page, an open prompt say, stays on another's. */}
        {(schema) => (
          <RunContent key={`${fullName(suite)}/${uuid}`} schema={schema} uuid={uuid} />
        )}
      </WithSchema>
    </section>
  )
}

/** Every sample of the run `uuid` (E6), fetched page after page. */
function useSamples(suite: SuiteRef, uuid: string) {
  return useCursorPages({
    queryKey: [...runKey(suite, uuid), 'samples'],
    fetchPage: (cursor, signal) => fetchSamplePage(suite, uuid, cursor, signal),
    // A run's samples never change (E6).
    staleTime: Infinity,
  })
}

function RunContent({ schema, uuid }: { schema: Suite; uuid: string }) {
  const suite = refOf(schema)
  const run = useRun(suite, uuid)
  // Fetched alongside the run rather than once it has loaded, since they take the longest. The
  // page shows them once the run has loaded, so that one that does not exist shows only that.
  const samples = useSamples(suite, uuid)
  const profiles = useQuery(runProfilesQuery(suite, uuid))
  const labelOfMachine = useMachineLabels(suite)
  const [settings, update] = useUrlState(PARAMS)

  const named = schema.metrics.find((entry) => entry.name === settings.metric)
  const fallback = defaultMetric(schema)
  const metric = named ?? fallback
  // A metric the suite does not have is dropped (AR2 "State"), and the default one is left out of
  // the URL like any setting at its default, as soon as they are read, since the schema lists them.
  const unusable = settings.metric !== '' && (named === undefined || named === fallback)
  useEffect(() => {
    if (unusable) update({ metric: '' })
  }, [unusable, update])

  return (
    <Loaded data={run.data} error={run.error} onRetry={() => void run.refetch()}>
      {(data) => (
        <>
          <RunInfo schema={schema} run={data} machineLabel={labelOfMachine(data.machine)} />
          <Actions
            schema={schema}
            run={data}
            machineLabel={labelOfMachine(data.machine)}
            metric={metric}
          />
          <Samples
            schema={schema}
            run={data}
            samples={samples}
            profiles={profiles}
            metric={metric}
            onMetric={(name) => update({ metric: name === fallback?.name ? '' : name })}
            filterText={settings.test_filter}
            onFilter={(text) => update({ test_filter: text })}
          />
        </>
      )}
    </Loaded>
  )
}

/** The run, its machine, its commit, when it was measured and submitted, and its parameters (DT2). */
function RunInfo({ schema, run, machineLabel }: { schema: Suite; run: Run; machineLabel: string }) {
  const suite = refOf(schema)
  const parameters = Object.entries(run.run_parameters).sort(([a], [b]) => compareStrings(a, b))
  return (
    <InfoBox label="Run">
      <InfoRow label="UUID" mono>
        {run.uuid}
      </InfoRow>
      <InfoRow label="Machine">
        <Link to={machinePath(suite, run.machine)}>{machineLabel}</Link>
      </InfoRow>
      <InfoRow label="Commit">
        <CommitLink schema={schema} value={run.commit} />
      </InfoRow>
      <InfoRow label="Measured">{formatTimestamp(run.measured_at)}</InfoRow>
      <InfoRow label="Submitted">{formatTimestamp(run.submitted_at)}</InfoRow>
      <InfoRow label="Independent samples">{yesNo(run.independent_samples)}</InfoRow>
      {parameters.map(([key, value]) => (
        <InfoRow key={key} label={key} scroll>
          {typeof value === 'string' ? value : JSON.stringify(value)}
        </InfoRow>
      ))}
    </InfoBox>
  )
}

interface ActionsProps {
  schema: Suite
  run: Run
  /** The label of the run's machine (AR23). */
  machineLabel: string
  /** The metric selected on the page, which the comparisons compare. */
  metric: Metric | undefined
}

/** Compare with..., Compare with previous commit, and Delete run, with its confirmation (DT2). */
function Actions({ schema, run, machineLabel, metric }: ActionsProps) {
  const suite = refOf(schema)
  const alone = { suite, machine: run.machine, commit: run.commit, runs: [run.uuid] }
  return (
    <DetailActionRow
      deletion={{
        suite,
        label: 'Delete run',
        scope: 'manage',
        expected: uuidPrefix(run.uuid),
        message: (
          <p>
            Delete this run of <strong>{machineLabel}</strong>, with its samples and profiles? This
            cannot be undone.
          </p>
        ),
        onDelete: () =>
          unwrap(
            authedApi.DELETE('/api/projects/{project}/suites/{suite}/runs/{uuid}', {
              params: { path: { ...suite, uuid: run.uuid } },
            }),
          ),
        leaveTo: machinePath(suite, run.machine),
      }}
    >
      <ButtonLink to={comparePath(alone, undefined, { metric: metric?.name })}>
        Compare with...
      </ButtonLink>
      <CompareWithPrevious
        schema={schema}
        run={run}
        machineLabel={machineLabel}
        metric={metric?.name}
      >
        Compare with previous commit
      </CompareWithPrevious>
    </DetailActionRow>
  )
}

/** A row of the samples table: one sample, and a key telling it from the test's others. */
interface Row {
  key: string
  sample: Sample
}

const rowKey = (row: Row) => row.key
const testOf = (row: Row) => row.sample.test

interface SamplesProps {
  schema: Suite
  run: Run
  samples: CursorPages<Sample>
  /** The tests of the run that have a profile. */
  profiles: UseQueryResult<Schemas['RunProfile'][]>
  /** The metric shown, or none when the suite has no metrics. */
  metric: Metric | undefined
  onMetric(name: string): void
  /** The test filter's text, as the URL keeps it. */
  filterText: string
  onFilter(text: string): void
}

/**
 * The run's samples, sorted by test, one row per sample, so that a test's repetitions are rows of
 * their own, with the selected metric's value and a link to the test's profile, if it has one.
 * They are shown as they arrive, page after page, and filtered by test name locally (DT2).
 */
function Samples(props: SamplesProps) {
  const { schema, run, samples, profiles, metric, onMetric } = props
  const suite = refOf(schema)
  // Sorted, filtered and rendered once React has had the time, so that pages arriving, and a new
  // metric, do not hold up typing in the filter either.
  const items = useDeferredValue(samples.items)
  const rows = useMemo(() => sortedRows(items), [items])
  const filter = useTextFilter(rows, testOf, props.filterText, props.onFilter)
  const columns = useDeferredValue(
    useMemo(
      () => sampleColumns(suite, run, metric, profiles.data),
      [suite, run, metric, profiles.data],
    ),
  )

  // The rows shown are not all of those fetched yet: until they are, an empty table or a final count
  // would say something about the run that is not so.
  const behind = items !== samples.items

  let content
  if (samples.error && !samples.hasPages) {
    content = <ErrorMessage error={samples.error} onRetry={samples.retry} />
  } else if (samples.isPending || (behind && rows.length === 0)) {
    content = <Loading />
  } else {
    let summary
    if (behind || (!samples.isComplete && !samples.error)) {
      summary = `Loading samples... ${rows.length} so far.`
    } else {
      summary = filter.active
        ? `${filter.rows.length} of ${plural(rows.length, 'sample')} matching`
        : plural(rows.length, 'sample')
      if (samples.error) summary += ' (incomplete: loading the rest failed)'
    }
    content = (
      <>
        {samples.error && <ErrorMessage error={samples.error} onRetry={samples.retry} />}
        <p className={styles.summary} role="status">
          {summary}
        </p>
        <DataTable
          label="Samples"
          columns={columns}
          rows={filter.rows}
          rowKey={rowKey}
          empty={filter.active ? 'No tests match the filter.' : 'This run has no samples.'}
        />
      </>
    )
  }

  return (
    <>
      <h2 className={styles.heading}>Samples</h2>
      <ControlsPanel>
        {metric !== undefined && (
          <Select
            label="Metric"
            options={metricOptions(schema)}
            value={metric.name}
            onChange={onMetric}
          />
        )}
        <SearchInput search={filter.input} label="Filter tests" placeholder="Filter tests..." />
      </ControlsPanel>
      {profiles.error && (
        <ErrorMessage
          error={new Error(`The profiles could not be listed: ${errorMessage(profiles.error)}`)}
          onRetry={() => void profiles.refetch()}
        />
      )}
      {content}
    </>
  )
}

/** `samples`, sorted by test name, each keyed by its test and its rank among the test's samples. */
function sortedRows(samples: Sample[]): Row[] {
  const seen = new Map<string, number>()
  const rows = samples.map((sample) => {
    const rank = seen.get(sample.test) ?? 0
    seen.set(sample.test, rank + 1)
    return { key: `${rank}:${sample.test}`, sample }
  })
  // Stable, so that a test's samples stay in the order the API gave them.
  return rows.sort((a, b) => compareStrings(a.sample.test, b.sample.test))
}

function sampleColumns(
  suite: SuiteRef,
  run: Run,
  metric: Metric | undefined,
  profiles: Schemas['RunProfile'][] | undefined,
): Column<Row>[] {
  const columns: Column<Row>[] = [{ id: 'test', header: 'Test', cell: testOf }]
  if (metric !== undefined) {
    columns.push({
      id: 'value',
      header: labelOf(metric),
      looks: isNumeric(metric) ? ['numeric', 'nowrap'] : [],
      cell: (row) => formatMetricValue(row.sample.metrics[metric.name], metric),
    })
  }
  const profiled = new Set(profiles?.map((profile) => profile.test))
  if (profiled.size > 0) {
    const runSide = { suite, machine: run.machine, commit: run.commit, run: run.uuid }
    columns.push({
      id: 'profile',
      header: <VisuallyHidden>Profile</VisuallyHidden>,
      looks: ['nowrap'],
      cell: (row) =>
        profiled.has(row.sample.test) && (
          <Link to={profilesPath({ ...runSide, test: row.sample.test })}>Profile</Link>
        ),
    })
  }
  return columns
}
