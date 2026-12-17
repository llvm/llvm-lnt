import { useCallback, useMemo, useState, type ReactNode } from 'react'
import type { PlotMouseEvent, PlotRelayoutEvent } from 'plotly.js'
import { useMarkers } from '../../chart-markers'
import { Chart, type PlotGeometry } from '../../components/chart'
import { ChartDialog } from '../../components/chart-dialog'
import dialog from '../../components/chart-dialog.module.css'
import { useStoreValue, type ValueStore } from '../../value-store'
import {
  BAR_GAP,
  barTrace,
  chartBars,
  chartScale,
  chartTicks,
  compareLayout,
  finiteRange,
  heightOf,
  positionsOf,
  shadowTrace,
  type Bar,
} from './chart'
import type { ComparisonRow } from './comparison'
import type { ShadowLine } from './shadows'
import styles from './compare.module.css'

interface Props {
  /** The compared rows (CP2), which the chart plots those of that it can, in any order. */
  rows: ComparisonRow[]
  /** Whether the comparison is exact, so that a zero baseline has a status (CP2). */
  exact: boolean
  /** The shadows' lines, each a shadow's points, sorted by the values they plot (CP8). */
  shadows: readonly ShadowLine[]
  /** What the comparison is: a change resets the zoom (CP3 "Zoom"). */
  revision: string
  /** The test whose row is hovered in the table, whose bar the chart outlines (CP5). */
  emphasis: ValueStore<string | null>
  /** Where the chart says which test's bar is hovered, for the table to highlight its row. */
  hovered: ValueStore<string | null>
  /** What the details of the test of `row`, whose bar was clicked, show (CP3). */
  details(row: ComparisonRow): ReactNode
}

/** The y-axis range a relayout zoomed to, null for a reset, undefined for neither. */
function zoomOf(event: PlotRelayoutEvent): [number, number] | null | undefined {
  if (event['yaxis.autorange']) return null
  const low = event['yaxis.range[0]']
  const high = event['yaxis.range[1]']
  return typeof low === 'number' && typeof high === 'number' ? [low, high] : undefined
}

/** The height, in pixels, of the outline of a bar too short to outline otherwise. */
const MIN_OUTLINE = 2

/**
 * The outline of a bar reaching `height`, drawn at position `at` of the x-axis, over the plot
 * (CP5): drawn apart from the chart, so that outlining another bar, as the pointer moves down the
 * table, does not draw the chart again. A bar of height 0, or nearly, is outlined as a flat box
 * around 0, which a box of its own height would not show.
 */
function Outline({ geometry, height, at }: { geometry: PlotGeometry; height: number; at: number }) {
  const { area } = geometry
  const half = (1 - BAR_GAP) / 2
  const left = geometry.x(at - half) - area.left
  const right = geometry.x(at + half) - area.left
  const [end, base] = [geometry.y(height), geometry.y(0)]
  const grow = Math.max(0, MIN_OUTLINE - Math.abs(base - end)) / 2
  const top = Math.min(end, base) - grow
  const bottom = Math.max(end, base) + grow
  return (
    <svg
      className={styles.overlay}
      style={{ left: area.left, top: area.top, width: area.width, height: area.height }}
      aria-hidden="true"
    >
      <rect
        x={left}
        y={top - area.top}
        width={right - left}
        height={bottom - top}
        fill="none"
        stroke="#111827"
        strokeWidth={2}
      />
    </svg>
  )
}

/**
 * The comparison's chart (CP3): a bar per compared test, by the value it plots, on a log2 axis
 * labelled with the percentage changes, those off-scale beyond it, and the lines of the shadows
 * pinned (CP8).
 * Its ticks follow a zoom of the y-axis.
 * Hovering a bar highlights its test's row, and hovering a row outlines its bar (CP5). Clicking a
 * bar shows its test's details (CP3).
 */
export function CompareChart({
  rows,
  exact,
  shadows,
  revision,
  emphasis,
  hovered,
  details,
}: Props) {
  const bars = useMemo(() => chartBars(rows, exact), [rows, exact])

  // How many slots the x-axis has: as many as the bars or the longest line has tests, those with
  // fewer leaving some empty (CP8).
  const slots = Math.max(bars.length, ...shadows.map((line) => line.points?.length ?? 0))
  // Where the bars are drawn on the x-axis, to place a bar's outline and details over it.
  const positions = useMemo(() => positionsOf(bars, slots), [bars, slots])
  // Where the plot draws, and whether the shadows' points have markers, while few enough slots are
  // in view (CP8).
  const { geometry, markers, onDraw } = useMarkers(slots, revision)
  // The y-axis's finite range, and where the off-scale points, the bars' and shadows', are drawn.
  const scale = useMemo(
    () =>
      chartScale(
        bars,
        shadows.map((line) => line.points ?? []),
      ),
    [bars, shadows],
  )

  // The traces, and the bars the first draws: Plotly reports an event with the trace it drew, which
  // may be one drawn before the latest render, while it is drawing again.
  const trace = useMemo(() => barTrace(bars, positions, scale), [bars, positions, scale])
  const lines = useMemo(
    () =>
      shadows.flatMap(({ points, label }, i) =>
        points?.length
          ? [shadowTrace(points, positionsOf(points, slots), scale, i, `Shadow: ${label}`, markers)]
          : [],
      ),
    [shadows, slots, scale, markers],
  )
  const drawn = useMemo(
    () => ({ data: [trace, ...lines], barsOf: new WeakMap<object, Bar[]>([[trace, bars]]) }),
    [trace, lines, bars],
  )

  // The y-axis range zoomed to, forgotten once the comparison is replaced, as Plotly forgets it.
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  const [zoomedOn, setZoomedOn] = useState(revision)
  if (zoomedOn !== revision) {
    setZoomedOn(revision)
    setZoom(null)
  }
  // The ticks are computed over the finite scale when not zoomed: none are drawn beyond it.
  const [low, high] = (zoomedOn === revision ? zoom : null) ?? finiteRange(scale)
  const empty = bars.length === 0 && lines.length === 0
  const layout = useMemo(
    () => compareLayout({ ticks: chartTicks(low, high, scale), scale, revision, empty, slots }),
    [low, high, scale, revision, empty, slots],
  )

  const indexOf = useMemo(() => new Map(bars.map((bar, i) => [bar.test, i])), [bars])
  const emphasized = useStoreValue(emphasis, (test) =>
    test === null ? undefined : indexOf.get(test),
  )

  // The bar of an event on the chart, if it is on one rather than on a shadow's point.
  const barAt = (event: PlotMouseEvent) => {
    const point = event.points[0]
    return point && drawn.barsOf.get(point.data)?.[point.pointNumber]
  }
  const onHover = (event: PlotMouseEvent) => {
    // A point of a shadow highlights no row, and leaves none highlighted from a bar before it.
    hovered.set(barAt(event)?.test ?? null)
  }

  // The test whose details are open, which any change to the compared rows closes (CP3).
  const [open, setOpen] = useState<string | null>(null)
  const [openOn, setOpenOn] = useState(rows)
  if (openOn !== rows) {
    setOpenOn(rows)
    setOpen(null)
  }
  const close = useCallback(() => setOpen(null), [])
  // A zoom or a pan closes the details too.
  const onRelayout = (event: PlotRelayoutEvent) => {
    const range = zoomOf(event)
    if (range !== undefined) setZoom(range)
    close()
  }
  // Whether the click opened details, which take the place of the hover label.
  const onClick = (event: PlotMouseEvent) => {
    const bar = barAt(event)
    // Plotly reports a click of any button: only the main one opens details.
    if (bar === undefined || event.event.button !== 0) return false
    setOpen(bar.test)
    return true
  }
  const openIndex = open === null ? undefined : indexOf.get(open)
  let opened = null
  if (geometry !== null && open !== null && openIndex !== undefined) {
    const openAt = positions[openIndex]
    const { area } = geometry
    // Beside the bar, on the side of the plot with the more room, from the bar's edge, so as not
    // to cover it, but from no further than the middle of the plot, where a wide bar's edge may
    // leave too little room. From the top of the plot, rather than centred on the bar's end, since
    // the details are taller than the chart: they cover what is below it, rather than the
    // controls and the shadows' chips above it.
    const middle = area.left + area.width / 2
    const half = (1 - BAR_GAP) / 2
    const right = geometry.x(openAt) < middle
    const x = right
      ? Math.min(geometry.x(openAt + half), middle)
      : Math.max(geometry.x(openAt - half), middle)
    opened = (
      <ChartDialog
        key={open}
        label={open}
        title={open}
        at={{ x, y: area.top, side: right ? 'right' : 'left', align: 'start' }}
        onClose={close}
      >
        {details(bars[openIndex])}
      </ChartDialog>
    )
  }

  return (
    <div className={dialog.host} tabIndex={-1}>
      <Chart
        label={empty ? 'Ratio of B to A by test: no data to plot' : 'Ratio of B to A by test'}
        className={styles.chart}
        data={drawn.data}
        layout={layout}
        onHover={onHover}
        onUnhover={() => hovered.set(null)}
        onClick={onClick}
        onRelayout={onRelayout}
        onDraw={onDraw}
      />
      {geometry !== null && emphasized !== undefined && (
        <Outline
          geometry={geometry}
          height={heightOf(bars[emphasized].y, scale)}
          at={positions[emphasized]}
        />
      )}
      {opened}
    </div>
  )
}
