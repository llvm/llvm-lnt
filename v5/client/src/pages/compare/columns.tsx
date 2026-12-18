/**
 * The columns of the comparison table (CP2), each defined once for the table's cells, the order its
 * rows are sorted in, and what Copy as CSV writes.
 */

import type { ReactNode } from 'react'
import clsx from 'clsx'
import type { CellLook } from '../../components/data-table'
import { sortRows, type SortDirection, type SortKey } from '../../components/table-sort'
import { formatNumber, NA, plural } from '../../format'
import {
  hasInterval,
  LABELS,
  MIN_REPLICATES,
  pValueOf,
  STATUSES,
  type Change,
  type ComparisonRow,
  type Difference,
  type Interval,
  type NoInterval,
  type ReplicateKind,
  type SideStatistics,
  type Status,
  type Values,
} from './comparison'
import { toCsv, type CsvCell } from './csv'
import styles from './compare.module.css'

/** The geomean summary row (CP2), told apart from the tests' rows by the absence of a test. */
export type GeomeanRow = Values & { test: null }

export type Row = ComparisonRow | GeomeanRow

export interface CompareColumn {
  /** How `sort` names the column (CP7). */
  id: string
  header: string
  looks?: readonly CellLook[]
  cell(row: Row): ReactNode
  /** What a test's row is sorted by: null for N/A, which sorts last in both directions. */
  sortKey(row: ComparisonRow): SortKey
  /**
   * The columns Copy as CSV writes for it: one with its header, but for the CI. Each writes a
   * number at full precision, null for N/A.
   */
  csv: CsvColumn[]
}

/** A column Copy as CSV writes: its header, and what it writes of a row. */
interface CsvColumn {
  header: string
  value(row: Row): CsvCell
}

/** A side's value, or a difference between them, as AR6 shows a measured value. */
function formatValue(value: number | null): string {
  return value === null ? NA : formatNumber(value)
}

/**
 * Delta %, with its sign, to 2 decimal places. An infinite one, from a zero baseline or the bound
 * of a confidence interval, is `+∞%` or `-∞%`.
 */
export function formatDeltaPct(value: number | null): string {
  if (value === null) return NA
  const magnitude = Number.isFinite(value) ? Math.abs(value).toFixed(2) : '∞'
  return `${value > 0 ? '+' : value < 0 ? '-' : ''}${magnitude}%`
}

/** The percentage change of a logarithm of a ratio. */
const percentOf = (log: number) => Math.expm1(log) * 100

/**
 * A confidence interval's bounds, in brackets, each a percentage change as Delta % is shown:
 * `[-16.03%, +197.40%]`, as the CI column shows it (CP2 "Optional columns").
 */
function formatBounds({ low, high }: Interval): string {
  return `[${formatDeltaPct(percentOf(low))}, ${formatDeltaPct(percentOf(high))}]`
}

/** A difference, as AR6 shows a measured value, with its sign: `+1.95e-9`, `-0.5`, `0`. */
function formatSigned(value: number): string {
  return value > 0 ? `+${formatNumber(value)}` : formatNumber(value)
}

/**
 * A confidence interval, as its confidence level and its bounds, and what it comes from when the
 * `replicates` are samples: `90% CI is [-1.00%, +2.00%] from samples`, or for the interval of a
 * difference, in the metric's unit, `90% CI of the difference is [+0.48, +0.52]`.
 */
function intervalIs(interval: Interval | Difference, replicates: ReplicateKind): string {
  const from = replicates === 'samples' ? ' from samples' : ''
  if (interval.kind === 'interval') {
    return `${interval.confidence}% CI is ${formatBounds(interval)}${from}`
  }
  const bounds = `[${formatSigned(interval.low)}, ${formatSigned(interval.high)}]`
  return `${interval.confidence}% CI of the difference is ${bounds}${from}`
}

/** What a replicate is called, given what the `replicates` are. */
const replicateNoun = (replicates: ReplicateKind) => (replicates === 'samples' ? 'sample' : 'run')

/** Why a change has no confidence interval, in a few words: `only 1 run on side A`. */
function noIntervalReason(change: NoInterval, replicates: ReplicateKind): string {
  const sides = change.sides === 'both' ? 'each side' : `side ${change.sides}`
  return `only 1 ${replicateNoun(replicates)} on ${sides}`
}

/**
 * What a change is, in a few words, given what the `replicates` are: its confidence interval, why
 * it has none, or that it was compared exactly.
 */
export function changeSummary(change: Change, replicates: ReplicateKind): string {
  if (hasInterval(change)) return intervalIs(change, replicates)
  if (change.kind === 'exact') return 'compared exactly'
  return noIntervalReason(change, replicates)
}

/**
 * `needs`, what a CI or a p-value needs, followed by why the samples are not the replicates while
 * some selected run declares them independent, given what the `replicates` are.
 */
export function needing(needs: string, replicates: ReplicateKind): string {
  return replicates === 'runsSomeIndependent'
    ? `${needs}, since not every selected run declares its samples independent`
    : needs
}

/** A ratio, to 4 decimal places. */
export function formatRatio(value: number | null): string {
  return value === null ? NA : value.toFixed(4)
}

/** How many samples and runs a side's value of a test comes from (CP2 "Sample count tooltips"). */
function countsOf({ count, runs }: SideStatistics): string {
  return `${plural(count, 'sample')} across ${plural(runs, 'run')}`
}

/** The tooltip of side A's value: none for the geomean, or a side with no value. */
function titleA(row: Row): string | undefined {
  return row.test === null || row.a === null ? undefined : countsOf(row.statisticsA)
}

function titleB(row: Row): string | undefined {
  return row.test === null || row.b === null ? undefined : countsOf(row.statisticsB)
}

/** The tooltip of a value derived from both sides. */
function bothTitle(row: Row): string | undefined {
  if (row.test === null || row.a === null || row.b === null) return undefined
  return `A: ${countsOf(row.statisticsA)}, B: ${countsOf(row.statisticsB)}`
}

/** A column showing a number of the row, sorted by it. */
function numberColumn(
  id: string,
  header: string,
  value: (row: Row) => number | null,
  format: (value: number | null) => string,
  title: (row: Row) => string | undefined,
): CompareColumn {
  return {
    id,
    header,
    looks: ['numeric', 'nowrap'],
    cell: (row) => <span title={title(row)}>{format(value(row))}</span>,
    sortKey: value,
    csv: [{ header, value }],
  }
}

/** What a confidence interval does against the margin, by the status it gives. */
const AGAINST_MARGIN: Partial<Record<Status, string>> = {
  improved: 'over',
  regressed: 'over',
  unchanged: 'under',
  inconclusive: 'may or may not exceed',
}

/** A change from 0, which exceeds any margin (CP2 "Status classification"). */
const BEYOND_ANY_MARGIN = 'a change from 0 exceeds any margin'

/**
 * What the interval of a difference from a baseline of 0 says, by the status it gives: its margin's
 * band is 0 alone.
 */
const SAID_FROM_ZERO: Partial<Record<Status, string>> = {
  improved: BEYOND_ANY_MARGIN,
  regressed: BEYOND_ANY_MARGIN,
  unchanged: 'no change',
  inconclusive: 'may or may not be a change',
}

/**
 * What a test's status says of its change (CP2 "Status tooltip"), given what the `replicates` are:
 * its confidence interval and what it does against `margin`, a percentage, or why it has none.
 * Nothing for a test that cannot be compared.
 */
export function describeStatus(
  status: Status,
  change: Change,
  margin: number,
  replicates: ReplicateKind,
): string | undefined {
  if (status === 'na') return undefined
  if (change.kind === 'exact') return 'Compared exactly: the metric is deterministic'
  if (hasInterval(change)) {
    const says =
      change.kind === 'difference' && change.baseline === 0
        ? SAID_FROM_ZERO[status]
        : `${AGAINST_MARGIN[status]} the ${margin}% margin`
    return `${intervalIs(change, replicates)}: ${says}`
  }
  const reason = noIntervalReason(change, replicates)
  const replicate = replicateNoun(replicates)
  const needs = `a CI needs at least ${plural(MIN_REPLICATES, replicate)} on each side`
  return `${reason[0].toUpperCase()}${reason.slice(1)}: ${needing(needs, replicates)}`
}

/**
 * A row's status, in its colour: green for improved, red for regressed, amber for inconclusive,
 * grey otherwise, and `detail` on hover (CP2).
 */
function statusLabel(status: Status, detail?: string): ReactNode {
  return (
    <span className={clsx(styles.status, styles[status])} title={detail}>
      {LABELS[status]}
    </span>
  )
}

/** The columns every comparison table shows, whichever optional ones it does too. */
export const BASE_COLUMNS: CompareColumn[] = [
  {
    id: 'test',
    header: 'Test',
    cell: (row) => (row.test === null ? <strong>Geomean</strong> : row.test),
    sortKey: (row) => row.test,
    csv: [{ header: 'Test', value: (row) => row.test ?? 'Geomean' }],
  },
  numberColumn('value_a', 'Value A', (row) => row.a, formatValue, titleA),
  numberColumn('value_b', 'Value B', (row) => row.b, formatValue, titleB),
  numberColumn('delta', 'Delta', (row) => row.delta, formatValue, bothTitle),
  numberColumn('delta_pct', 'Delta %', (row) => row.deltaPct, formatDeltaPct, bothTitle),
  numberColumn('ratio', 'Ratio', (row) => row.ratio, formatRatio, bothTitle),
  {
    id: 'status',
    header: 'Status',
    looks: ['nowrap'],
    cell: (row) =>
      statusLabel(
        row.status,
        row.test === null
          ? undefined
          : describeStatus(row.status, row.change, row.margin, row.replicates),
      ),
    // N/A after every other status, in both directions, as a row without a value is.
    sortKey: (row) => (row.status === 'na' ? null : STATUSES.indexOf(row.status)),
    csv: [
      { header: 'Status', value: (row) => (row.status === 'na' ? null : LABELS[row.status]) },
    ],
  },
]

/** The optional statistics columns (CP2 "Optional columns"), as `columns` names them (CP7). */
export const OPTIONAL_KEYS = [
  'samples',
  'mean',
  'median',
  'min',
  'max',
  'stddev',
  'cv',
  'ci',
  'pvalue',
] as const

export type OptionalKey = (typeof OPTIONAL_KEYS)[number]

/** The optional columns but for the CI and P-value, which an exact comparison has neither of. */
const EXACT_KEYS = OPTIONAL_KEYS.filter((key) => key !== 'ci' && key !== 'pvalue')

/** The optional columns offered for an `exact` comparison or not (CP2 "Optional columns"). */
export function offeredKeys(exact: boolean): readonly OptionalKey[] {
  return exact ? EXACT_KEYS : OPTIONAL_KEYS
}

/**
 * What the Columns menu says the optional columns are computed over (CP2 "Optional columns"), for
 * an `exact` comparison or not, given what the `replicates` are.
 */
export function statisticsOver(exact: boolean, replicates: ReplicateKind): string {
  const samples = 'Samples to CV % are computed over all samples, without aggregation'
  if (exact) return `${samples}. A deterministic metric has no CI or P-value.`
  return replicates === 'samples'
    ? `${samples}; CI and P-value over the samples (every selected run declares them independent).`
    : `${samples}; CI and P-value over the runs' values.`
}

/** A statistic of each test, as a column, empty on the geomean row. */
function statisticColumn(
  id: string,
  header: string,
  value: (row: ComparisonRow) => number | null,
  format: (value: number) => string,
): CompareColumn {
  const valueOf = (row: Row) => (row.test === null ? null : value(row))
  return {
    id,
    header,
    looks: ['numeric', 'nowrap'],
    cell: (row) => {
      if (row.test === null) return null
      const statistic = value(row)
      return statistic === null ? NA : format(statistic)
    },
    sortKey: value,
    csv: [{ header, value: valueOf }],
  }
}

/**
 * A test's interval of the ratio, or null: on the geomean row, without an interval, or with that of
 * the difference, which is not a percentage change (CP2).
 */
function shownInterval(row: Row): Interval | null {
  return row.test === null || row.change.kind !== 'interval' ? null : row.change
}

/**
 * The CI column, at `confidence`, a percentage (CP2 "Optional columns"), which Copy as CSV writes
 * as three columns: the estimate and the bounds, each a percentage change.
 */
function intervalColumn(confidence: number): CompareColumn {
  const percent = (part: 'estimate' | 'low' | 'high') => (row: Row) => {
    const interval = shownInterval(row)
    return interval === null ? null : percentOf(interval[part])
  }
  return {
    id: 'ci',
    header: `${confidence}% CI`,
    looks: ['numeric', 'nowrap'],
    cell: (row) => {
      if (row.test === null) return null
      // The interval of a difference is no percentage change: on hover only.
      if (row.change.kind === 'difference') {
        return <span title={intervalIs(row.change, row.replicates)}>{NA}</span>
      }
      const interval = shownInterval(row)
      return interval === null ? NA : formatBounds(interval)
    },
    sortKey: (row) => shownInterval(row)?.estimate ?? null,
    csv: [
      { header: 'CI estimate %', value: percent('estimate') },
      { header: `${confidence}% CI low %`, value: percent('low') },
      { header: `${confidence}% CI high %`, value: percent('high') },
    ],
  }
}

/** An optional column: what the Columns menu calls it, and its columns, which `key` names. */
interface Optional {
  label: string
  /** The columns, at `confidence`, a percentage, for the CI's. */
  columns(key: string, confidence: number): CompareColumn[]
}

/** A statistic of each side's samples for a test, as the columns of `label` A and `label` B. */
function perSide(
  label: string,
  format: (value: number) => string,
  of: (side: SideStatistics) => number | null,
): Optional {
  return {
    label,
    columns: (key) => [
      statisticColumn(`${key}_a`, `${label} A`, (row) => of(row.statisticsA), format),
      statisticColumn(`${key}_b`, `${label} B`, (row) => of(row.statisticsB), format),
    ],
  }
}

const toFixed2 = (value: number) => value.toFixed(2)

/** The optional columns (CP2 "Optional columns"). */
const OPTIONAL: Record<OptionalKey, Optional> = {
  samples: perSide('Samples', String, (side) => side.count),
  mean: perSide('Mean', formatNumber, (side) => side.mean),
  median: perSide('Median', formatNumber, (side) => side.median),
  min: perSide('Min', formatNumber, (side) => side.min),
  max: perSide('Max', formatNumber, (side) => side.max),
  stddev: perSide('Std dev', formatNumber, (side) => side.stddev),
  cv: perSide('CV %', toFixed2, (side) => side.cv),
  ci: { label: 'CI', columns: (_, confidence) => [intervalColumn(confidence)] },
  pvalue: {
    label: 'P-value',
    columns: (key) => [
      statisticColumn(key, 'P-value', (row) => pValueOf(row.change), formatNumber),
    ],
  },
}

/** How the Columns menu names the optional column `key`. */
export function optionalLabel(key: OptionalKey): string {
  return OPTIONAL[key].label
}

/**
 * The table's columns with the optional ones `shown`, in the order of `OPTIONAL_KEYS`, between Ratio
 * and Status, the CI at `confidence`, a percentage, if it is shown.
 */
export function tableColumns(shown: readonly OptionalKey[], confidence: number): CompareColumn[] {
  const optional = OPTIONAL_KEYS.filter((key) => shown.includes(key)).flatMap((key) =>
    OPTIONAL[key].columns(key, confidence),
  )
  return [...BASE_COLUMNS.slice(0, -1), ...optional, ...BASE_COLUMNS.slice(-1)]
}

/** Every column of the table, whichever are shown, at any confidence: it only names headers. */
const ALL_COLUMNS = tableColumns(OPTIONAL_KEYS, 90)

/** Every column the table can sort by, as `sort` names them (CP7). */
export const SORTABLE = ALL_COLUMNS.map((column) => column.id)

/** `rows`, sorted by the column `id` in `direction` (see `sortRows`). */
export function sortComparison(
  rows: ComparisonRow[],
  id: string,
  direction: SortDirection,
): ComparisonRow[] {
  const column = ALL_COLUMNS.find((entry) => entry.id === id)
  return column === undefined ? rows : sortRows(rows, column.sortKey, direction)
}

/** The compared rows as CSV (CP2 "Copy as CSV"): the columns' headers, the geomean, the rows. */
export function comparisonCsv(
  columns: readonly CompareColumn[],
  geomean: Values,
  rows: readonly ComparisonRow[],
): string {
  const geomeanRow: GeomeanRow = { ...geomean, test: null }
  const written = columns.flatMap((column) => column.csv)
  return toCsv([
    written.map((column) => column.header),
    written.map((column) => column.value(geomeanRow)),
    ...rows.map((row) => written.map((column) => column.value(row))),
  ])
}
