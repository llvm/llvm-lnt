/**
 * What the Compare page's chart draws (CP3): a bar per compared test, sorted by the value it plots,
 * on a log2 axis labelled with percentage changes, those off-scale beyond it, and the shadows'
 * lines (CP8), computed apart from the chart.
 */

import type { Dash, Layout, PlotData } from 'plotly.js'
import { markerOf, MAX_DISPLAYED_MARKERS, traceMode } from '../../chart-markers'
import { noDataAnnotations } from '../../components/plot-annotations'
import { compareStrings, escapeHtml, formatNumber } from '../../format'
import { changeSummary, formatDeltaPct, formatRatio } from './columns'
import { LABELS, type ComparisonRow, type Status, type Values } from './comparison'

/** A test to plot: a compared row of the main comparison, or of a shadow's (CP8). */
export type Plottable = Pick<Values, 'a' | 'b' | 'ratio' | 'deltaPct'> & { test: string }

/**
 * A compared row the chart can plot, with `y`, the value it plots (see `plottedValue`): infinite
 * for a row drawn off-scale.
 */
export type Bar<R extends Plottable = Plottable> = R & {
  y: number
  a: number
  b: number
  deltaPct: number
}

/**
 * The value the chart plots for a test whose sides' values are `a` and `b` (CP2 "Chart Y-axis"):
 * `log2(|b| / |a|)`, which is -Infinity when `b` is 0, Infinity when only `a` is, and 0 when both
 * are. Null when they have opposite signs, which it is undefined for: a zero has no sign.
 */
export function plottedValue(a: number, b: number): number | null {
  if (a * b < 0) return null
  if (a === 0) return b === 0 ? 0 : Infinity
  return Math.log2(Math.abs(b) / Math.abs(a))
}

/**
 * The bars of `rows`, the compared rows, sorted by the value they plot, ascending, ties by test
 * name. A row is left out when only one side has a value, when its values have opposite signs, or
 * with a zero baseline unless the comparison is `exact`, without which it has no status (CP2
 * "Chart Y-axis").
 */
export function chartBars<R extends Plottable>(rows: readonly R[], exact: boolean): Bar<R>[] {
  const bars: Bar<R>[] = []
  for (const row of rows) {
    const { a, b, deltaPct } = row
    if (a === null || b === null || deltaPct === null || (a === 0 && !exact)) continue
    const y = plottedValue(a, b)
    if (y !== null) bars.push({ ...row, y, a, b, deltaPct })
  }
  // Compared rather than subtracted when equal, since two infinities subtract to NaN.
  return bars.sort((x, y) => (x.y === y.y ? 0 : x.y - y.y) || compareStrings(x.test, y.test))
}

/**
 * Where the points of a series -- the bars, or a shadow's line -- sorted by the value they plot,
 * are drawn on an x-axis of `slots` slots, at least as many as the points: the slots the series
 * lacks are left empty at its 0% crossing, after its points below 0, so that both its ends line up
 * with those of the series that fill the axis (CP8). The plotted value decides rather than Delta %,
 * whose sign differs from the axis's when the baseline is negative.
 */
export function positionsOf(points: readonly Bar[], slots: number): number[] {
  const empty = slots - points.length
  const below = points.filter((point) => point.y < 0).length
  return points.map((_, i) => (i < below ? i : i + empty))
}

/**
 * The scale of the chart's y-axis (CP3): the range of the finite values it plots, and where it
 * draws the off-scale ones, beyond them, on each side that has some.
 */
export interface ChartScale {
  /** The range of the finite values plotted, from 0, and the largest of their sizes. */
  min: number
  max: number
  finite: number
  /** Whether some points are off-scale at the top, or at the bottom. */
  top: boolean
  bottom: boolean
  /**
   * From 0, on either side, where the finite scale ends, where the off-scale points are drawn, and
   * where their area ends: beyond the largest size of a finite value, or `FALLBACK` when there is
   * none, by the factors `EDGE`, `OFF_SCALE` and `END`.
   */
  edge: number
  offScale: number
  end: number
}

/** The largest size of a finite value the off-scale points are drawn beyond when none is: +100%. */
const FALLBACK = 1

/** How far, relative to it, the finite scale ends, the off-scale points are, and their area too. */
const [EDGE, OFF_SCALE, END] = [1.12, 1.32, 1.48]

/**
 * The scale of `bars` and of the shadows' points, `shadows`: every off-scale point at the same
 * distance from 0, so that zooming only clips them (CP3).
 */
export function chartScale(
  bars: readonly Bar[],
  shadows: readonly (readonly Bar[])[] = [],
): ChartScale {
  let [min, max, top, bottom] = [0, 0, false, false]
  for (const list of [bars, ...shadows]) {
    for (const { y } of list) {
      if (y === Infinity) top = true
      else if (y === -Infinity) bottom = true
      else if (y < min) min = y
      else if (y > max) max = y
    }
  }
  const finite = Math.max(-min, max)
  const unit = finite || FALLBACK
  const [edge, offScale, end] = [unit * EDGE, unit * OFF_SCALE, unit * END]
  return { min, max, finite, top, bottom, edge, offScale, end }
}

/** Where a point plotting `y` is drawn on a chart of `scale`: off-scale beyond the finite scale. */
export function heightOf(y: number, { offScale }: ChartScale): number {
  return Number.isFinite(y) ? y : Math.sign(y) * offScale
}

/**
 * The range the ticks of a chart of `scale` span when it is not zoomed: its finite values, from 0,
 * and on a side with off-scale points, its whole finite scale, as far from 0 as the largest size of
 * a finite value, so that the scale an off-scale bar crosses can be read.
 */
export function finiteRange({ min, max, finite, top, bottom }: ChartScale): [number, number] {
  return [bottom ? -finite : min, top ? finite : max]
}

/** The share of each bar's slot left empty between it and the next. */
export const BAR_GAP = 0.1

/**
 * The colours of the bars, by status (CP2): those of the table, `--lnt-success`, `--lnt-danger`
 * and `--lnt-warning` (see index.css), and grey otherwise. Plotly needs them as values rather than
 * CSS variables.
 */
const STATUS_COLORS: Record<Status, string> = {
  improved: '#15803d',
  regressed: '#b91c1c',
  unchanged: '#9ca3af',
  inconclusive: '#d97706',
  na: '#9ca3af',
}

/**
 * The colours of the shadows' lines (CP8), by their position among the shadows: apart from those
 * of the statuses, from the outline of a bar (CP5) and from each other, each with a contrast of at
 * least 3:1 against the page's background. Each shadow also has a dash pattern of its own, and a
 * marker while its points have them, since colours alone cannot keep five lines apart for every
 * reader.
 */
export const SHADOW_COLORS = ['#7c3aed', '#552200', '#0369a1', '#86198f', '#312e81'] as const

/**
 * The dash patterns of the shadows' lines (CP8), by their position among the shadows: `solid`, or
 * the lengths of their dashes and gaps, which Plotly and the shadows' chips both draw, so that a
 * chip's stroke is dashed as its line is.
 */
export const SHADOW_DASHES = ['solid', '6px,4px', '2px,3px', '7px,3px,2px,3px', '14px,5px'] as const

/** The colour, the marker and the dash pattern of the `index`th shadow. */
export function shadowLook(index: number) {
  return {
    color: SHADOW_COLORS[index % SHADOW_COLORS.length],
    marker: markerOf(index),
    dash: SHADOW_DASHES[index % SHADOW_DASHES.length],
  }
}

/**
 * A main bar's status, with its confidence interval or why it has none, or that it was compared
 * exactly, as a line of a tooltip.
 */
function statusLine({ status, change, replicates }: ComparisonRow): string {
  return escapeHtml(`Status: ${LABELS[status]}, ${changeSummary(change, replicates)}`)
}

/**
 * Where `bars` are drawn, at `positions` (see `positionsOf`), on a chart of `scale`, and their
 * tooltip, giving the test, followed by a line holding `label` if any, the Ratio, both sides'
 * values and Delta %, as the table shows them (CP3), then the lines `after` gives, if any, as
 * HTML. The test, the label and those lines are passed as data rather than written into the
 * template: Plotly reads them as HTML, and the template would read `%{` in them as its own.
 */
function plotted<R extends Plottable>(
  bars: readonly Bar<R>[],
  positions: readonly number[],
  scale: ChartScale,
  { label, after }: { label?: string; after?: (bar: Bar<R>) => string },
): Partial<PlotData> {
  const before = label === undefined ? '' : `<br>${escapeHtml(label)}`
  return {
    // A copy, since Plotly writes into what it draws (see chart.tsx).
    x: [...positions],
    y: bars.map((bar) => heightOf(bar.y, scale)),
    customdata: bars.map((bar) => [
      escapeHtml(bar.test),
      formatRatio(bar.ratio),
      formatNumber(bar.a),
      formatNumber(bar.b),
      formatDeltaPct(bar.deltaPct),
      before,
      after === undefined ? '' : `<br>${after(bar)}`,
    ]) as unknown as PlotData['customdata'],
    hovertemplate:
      '<b>%{customdata[0]}</b>%{customdata[5]}<br>Ratio: %{customdata[1]}<br>' +
      'A: %{customdata[2]}<br>B: %{customdata[3]}<br>Delta %: %{customdata[4]}' +
      '%{customdata[6]}<extra></extra>',
  }
}

/**
 * The bars, at `positions`, on a chart of `scale`, as one Plotly trace, coloured by status, those
 * off-scale hatched, so that they are told apart without their colour, and whose tooltips give the
 * status, with its confidence interval or why it has none, and a last line saying that clicking a
 * bar shows its details (CP3).
 */
export function barTrace(
  bars: readonly Bar<ComparisonRow>[],
  positions: readonly number[],
  scale: ChartScale,
): Partial<PlotData> {
  return {
    type: 'bar',
    name: 'comparison',
    ...plotted(bars, positions, scale, {
      after: (bar) => `${statusLine(bar)}<br><i>Click for details</i>`,
    }),
    marker: {
      color: bars.map((bar) => STATUS_COLORS[bar.status]),
      pattern: {
        shape: bars.map((bar) => (Number.isFinite(bar.y) ? '' : '/')),
        fillmode: 'overlay',
        fgcolor: '#ffffff',
        fgopacity: 0.8,
        size: 6,
        solidity: 0.35,
      },
    },
    // Plotly would otherwise make the bars as wide as the smallest distance between two, which is
    // several slots when empty slots separate every bar from the next.
    width: 1 - BAR_GAP,
  }
}

/**
 * The comparison of the `index`th shadow, which `label` names on a line of the tooltips after the
 * test's, as a thin line through its points, sorted by the values they plot, at `positions`, on a
 * chart of `scale`, its off-scale points at the bars' height, in its colour and dash pattern, with
 * its marker at each point while they have `markers` (CP8).
 */
export function shadowTrace(
  points: readonly Bar[],
  positions: readonly number[],
  scale: ChartScale,
  index: number,
  label: string,
  markers: boolean,
): Partial<PlotData> {
  const { color, marker, dash } = shadowLook(index)
  return {
    type: 'scatter',
    mode: traceMode(points.length, markers),
    name: `shadow ${index + 1}`,
    // A point of a line has no details, nor a status (CP8).
    ...plotted(points, positions, scale, { label }),
    // Plotly takes lengths as well as the names of its own patterns, which are all its types allow.
    line: { color, width: 1.5, dash: dash as Dash },
    marker: { color, size: 6, symbol: marker.symbol, maxdisplayed: MAX_DISPLAYED_MARKERS },
  }
}

/** The percentage changes the y-axis labels at any range, as positive values: gains, losses. */
const GAINS = [-1, 0, 1, 2, 3, 4, 5].flatMap((power) => [1, 2, 5].map((m) => m * 10 ** power))
const LOSSES = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 75, 90, 95, 99, 99.9, 99.99, 99.999]

/** At most how many ticks the y-axis has. */
const MAX_TICKS = 10

/** The percentage change of a position on the log2 axis, and the position of a change. */
const pctOf = (at: number) => (2 ** at - 1) * 100
const atOf = (pct: number) => Math.log2(1 + pct / 100)

/** `value`, without the rounding errors of the arithmetic that gave it. */
const tidy = (value: number) => Number(value.toPrecision(12))

/** A tick's label: the percentage change, signed, as `+5%`, `-0.5%`, `0%`. */
function labelOf(pct: number): string {
  if (pct === 0) return '0%'
  return `${pct > 0 ? '+' : '-'}${Number(Math.abs(pct).toPrecision(6))}%`
}

/** A "nice" step for about `count` ticks over `span`: 1, 2 or 5 times a power of 10. */
function niceStep(span: number, count: number): number {
  const rough = span / count
  const power = 10 ** Math.floor(Math.log10(rough))
  return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= rough) ?? 10 * power
}

/**
 * The ticks of the y-axis over `[min, max]` (CP3): "nice" percentage changes at their log2
 * positions, adapted to the range shown. They are drawn from the changes labelled at any range
 * (+/-1%, +/-5%, +/-50%, +100%...) and from evenly spaced ones across the range, so that a range
 * away from 0% is labelled too. They are kept apart by at least a tenth of the range, so that their
 * labels do not overlap, 0% winning over a neighbour too close to it.
 */
export function ratioTicks(min: number, max: number): { tickvals: number[]; ticktext: string[] } {
  const span = max - min || 0.01
  const pad = span * 0.02
  const gap = span / MAX_TICKS
  const [low, high] = [pctOf(min), pctOf(max)]
  const step = niceStep(Math.max(high - low, 1e-6), 5)
  const even: number[] = []
  for (let k = Math.ceil(low / step); k * step <= high; k++) {
    if (k * step > -100) even.push(tidy(k * step))
  }
  const pcts = new Set([0, ...GAINS, ...LOSSES.map((pct) => -pct), ...even])
  const candidates = [...pcts]
    .map((pct) => ({ at: atOf(pct), pct }))
    .filter(({ at }) => at >= min - pad && at <= max + pad)
    .sort((x, y) => x.at - y.at)
  const kept: typeof candidates = []
  for (const candidate of candidates) {
    const last = kept.at(-1)
    if (last === undefined || candidate.at - last.at >= gap) kept.push(candidate)
    else if (candidate.pct === 0) kept[kept.length - 1] = candidate
  }
  // Only a range too narrow for any change to fall in has none: its ends are labelled then.
  if (kept.length === 0) kept.push({ at: min, pct: low }, { at: max, pct: high })
  return { tickvals: kept.map((tick) => tick.at), ticktext: kept.map((tick) => labelOf(tick.pct)) }
}

/**
 * The ticks of the y-axis over `[low, high]`, the range shown, on a chart of `scale` (CP3): on a
 * side with off-scale points, only within the finite scale, up to the largest finite value, and
 * none in their area. With no finite value but 0, that leaves 0% alone.
 */
export function chartTicks(
  low: number,
  high: number,
  { finite, top, bottom }: ChartScale,
): { tickvals: number[]; ticktext: string[] } {
  const [lowest, highest] = [bottom ? -finite : -Infinity, top ? finite : Infinity]
  const [from, to] = [Math.max(low, lowest), Math.min(high, highest)]
  if (from > to) return { tickvals: [], ticktext: [] }
  // The ticks over a range may reach a little beyond it.
  const { tickvals, ticktext } = ratioTicks(from, to)
  const kept = (_: unknown, i: number) => tickvals[i] >= lowest && tickvals[i] <= highest
  return { tickvals: tickvals.filter(kept), ticktext: ticktext.filter(kept) }
}

/** The shading of the off-scale areas, the line where the finite scale ends, and their labels. */
const OFF_SCALE_FILL = '#f3f4f6'
const SCALE_END = '#6b7280'
const OFF_SCALE_LABEL = '#374151'

/**
 * The off-scale areas of a chart of `scale` (CP3), on each side that has off-scale points: a
 * dashed line where the finite scale ends, a shaded area beyond it, which holds the off-scale
 * points, and a label, `from 0` at the top and `to 0` at the bottom, over a background of its own,
 * since it may be drawn over the bars.
 */
function offScaleAreas(scale: ChartScale): Pick<Layout, 'shapes' | 'annotations'> {
  const sides = [
    { drawn: scale.top, sign: 1, text: 'from 0' },
    { drawn: scale.bottom, sign: -1, text: 'to 0' },
  ].filter((side) => side.drawn)
  const across = { xref: 'paper', x0: 0, x1: 1, yref: 'y' } as const
  return {
    shapes: sides.flatMap(({ sign }) => [
      {
        ...across,
        type: 'rect',
        y0: sign * scale.edge,
        y1: sign * scale.end,
        fillcolor: OFF_SCALE_FILL,
        line: { width: 0 },
        layer: 'below',
      },
      {
        ...across,
        type: 'line',
        y0: sign * scale.edge,
        y1: sign * scale.edge,
        line: { color: SCALE_END, width: 1, dash: 'dash' },
      },
    ]),
    annotations: sides.map(({ sign, text }) => ({
      text,
      showarrow: false,
      xref: 'paper',
      x: 0,
      xanchor: 'left',
      yref: 'y',
      // Between the off-scale points and the end of their area.
      y: (sign * (scale.offScale + scale.end)) / 2,
      yanchor: 'middle',
      font: { size: 11, color: OFF_SCALE_LABEL },
      bgcolor: 'rgba(255, 255, 255, 0.85)',
    })),
  }
}

interface LayoutOptions {
  ticks: { tickvals: number[]; ticktext: string[] }
  /** The scale of the y-axis, whose off-scale areas the layout draws. */
  scale: ChartScale
  /** What the comparison is: a new value resets what the user did to the chart (CP3 "Zoom"). */
  revision: string
  /** Whether to say that there is nothing to plot (CP3 "Empty state"). */
  empty: boolean
  /** How many slots the x-axis has (CP8). */
  slots: number
}

/**
 * The chart's layout: no labels on the x-axis, whose bars are tests, the y-axis labelled with
 * percentage changes at the positions of `ticks`, and the off-scale areas of `scale`. A zoom is
 * kept until `revision` changes, and the axes otherwise fit what is plotted, the off-scale areas
 * included, which Plotly fits its range to (CP3).
 */
export function compareLayout({
  ticks,
  scale,
  revision,
  empty,
  slots,
}: LayoutOptions): Partial<Layout> {
  const { shapes, annotations } = offScaleAreas(scale)
  return {
    margin: { t: 10, r: 20, b: 40, l: 70 },
    xaxis: {
      showticklabels: false,
      zeroline: false,
      title: { text: 'Tests, by change' },
      // Plotly pads the bars by half the smallest distance between two on either side, which is
      // several slots when empty slots separate every bar from the next: the slots bound the axis.
      autorangeoptions: { clipmin: -0.5, clipmax: slots - 0.5 },
    },
    yaxis: { ...ticks, tickmode: 'array', zeroline: true, automargin: true },
    showlegend: false,
    hovermode: 'closest',
    uirevision: revision,
    shapes,
    annotations: [...annotations, ...noDataAnnotations(empty)],
  }
}
