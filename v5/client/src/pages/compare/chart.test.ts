import { describe, expect, it } from 'vitest'
import { MAX_DISPLAYED_MARKERS } from '../../chart-markers'
import { hoverText } from '../../test/hover-text'
import {
  barTrace,
  chartBars,
  chartScale,
  chartTicks,
  compareLayout,
  finiteRange,
  heightOf,
  plottedValue,
  positionsOf,
  ratioTicks,
  SHADOW_COLORS,
  shadowLook,
  shadowTrace,
} from './chart'
import { comparedRow, interval } from './compare-world'
import { MAX_SHADOWS } from './shadow-specs'

describe('plottedValue', () => {
  it('is the log2 of the ratio of the sizes of the values, of the same sign', () => {
    expect(plottedValue(2, 4)).toBe(1)
    expect(plottedValue(-2, -1)).toBe(-1)
  })

  it('is infinite with a side of 0, whatever the sign of the other, and 0 for 0 to 0', () => {
    expect(plottedValue(5, 0)).toBe(-Infinity)
    expect(plottedValue(-5, 0)).toBe(-Infinity)
    expect(plottedValue(-5, -0)).toBe(-Infinity)
    expect(plottedValue(0, 5)).toBe(Infinity)
    expect(plottedValue(0, -5)).toBe(Infinity)
    expect(plottedValue(-0, 5)).toBe(Infinity)
    expect(plottedValue(0, 0)).toBe(0)
  })

  it('is undefined for values of opposite signs', () => {
    expect(plottedValue(-1, 1)).toBeNull()
    expect(plottedValue(1, -1)).toBeNull()
  })
})

describe('chartBars', () => {
  it('keeps the rows with a positive ratio, by ratio, ties by name', () => {
    const bars = chartBars(
      [
        comparedRow('d', 1, 3),
        comparedRow('b', 2, 1),
        comparedRow('c', 1, 2),
        comparedRow('a', 2, 4),
        comparedRow('one-sided', 1, null),
        comparedRow('opposite', -1, 1),
      ],
      false,
    )
    expect(bars.map((bar) => bar.test)).toEqual(['b', 'a', 'c', 'd'])
  })

  it('keeps the rows going to 0, first, whatever their status', () => {
    const bars = chartBars(
      [
        comparedRow('up', 1, 2),
        comparedRow('down', 2, 1),
        comparedRow('to 0', 5, 0),
        comparedRow('neg to 0', -5, 0),
        comparedRow('same', 3, 3),
      ],
      false,
    )
    expect(bars.map((bar) => [bar.test, bar.y])).toEqual([
      ['neg to 0', -Infinity],
      ['to 0', -Infinity],
      ['down', -1],
      ['same', 0],
      ['up', 1],
    ])
    expect(bars.map((bar) => bar.ratio)).toEqual([-0, 0, 0.5, 1, 2])
  })

  it('keeps those with a zero baseline, last, only in an exact comparison, giving a status', () => {
    const rows = [
      comparedRow('up', 1, 2),
      comparedRow('from 0', 0, 5),
      comparedRow('both 0', 0, 0),
      comparedRow('from 0 to neg', 0, -5),
    ]
    expect(chartBars(rows, false).map((bar) => bar.test)).toEqual(['up'])
    const bars = chartBars(rows, true)
    expect(bars.map((bar) => [bar.test, bar.y])).toEqual([
      ['both 0', 0],
      ['up', 1],
      ['from 0', Infinity],
      ['from 0 to neg', Infinity],
    ])
    // The Ratio the table shows, which a zero baseline does not have.
    expect(bars.map((bar) => bar.ratio)).toEqual([null, 2, null, null])
  })
})

describe('positionsOf', () => {
  /** The bars of tests at `ratios`, sorted by them. */
  const pointsAt = (...ratios: number[]) =>
    chartBars(ratios.map((ratio, i) => comparedRow(`t${i}`, 1, ratio)), false)

  it('leaves the slots a series lacks empty at its 0% crossing', () => {
    expect(positionsOf(pointsAt(0.5, 0.9, 1.1, 2), 6)).toEqual([0, 1, 4, 5])
  })

  it('leaves them empty before the ratios of exactly 1', () => {
    expect(positionsOf(pointsAt(0.5, 1, 1, 2), 6)).toEqual([0, 3, 4, 5])
    expect(positionsOf(pointsAt(1, 1), 3)).toEqual([1, 2])
  })

  it('leaves them empty at the end of a series whose ratios are all on one side of 1', () => {
    expect(positionsOf(pointsAt(0.5, 0.8, 0.9), 5)).toEqual([0, 1, 2])
    expect(positionsOf(pointsAt(1.1, 1.2, 2), 5)).toEqual([2, 3, 4])
  })

  it('leaves none empty in a series filling the axis', () => {
    expect(positionsOf(pointsAt(0.5, 1, 2), 3)).toEqual([0, 1, 2])
    expect(positionsOf([], 0)).toEqual([])
    expect(positionsOf([], 4)).toEqual([])
  })

  it('counts a ratio of 0 below 1, and a zero baseline above, 0 to 0 as 1', () => {
    const points = chartBars(
      [
        comparedRow('to 0', 5, 0),
        comparedRow('both 0', 0, 0),
        comparedRow('from 0', 0, 5),
      ],
      true,
    )
    expect(positionsOf(points, 5)).toEqual([0, 3, 4])
  })

  it('goes by the ratio, even where Delta % has another sign, with a negative baseline', () => {
    // -1 to -2: Delta % is -100%, but the ratio, 2, is above 1.
    const points = chartBars([comparedRow('neg', -1, -2), comparedRow('down', 2, 1)], false)
    expect(points.map((point) => point.deltaPct)).toEqual([-50, -100])
    expect(positionsOf(points, 4)).toEqual([0, 3])
  })
})

describe('ratioTicks', () => {
  it('labels a narrow range with fine percentage changes, 0% included', () => {
    const { tickvals, ticktext } = ratioTicks(Math.log2(0.97), Math.log2(1.03))
    expect(ticktext).toEqual(['-2%', '-1%', '0%', '+1%', '+2%'])
    expect(tickvals[2]).toBe(0)
    expect(tickvals[3]).toBeCloseTo(Math.log2(1.01))
  })

  it('labels a wide range with coarse ones, at most ten of them', () => {
    const { ticktext } = ratioTicks(Math.log2(0.1), Math.log2(10))
    expect(ticktext).toContain('0%')
    expect(ticktext).toContain('+100%')
    expect(ticktext).not.toContain('+1%')
    expect(ticktext.length).toBeLessThanOrEqual(10)
  })

  it('labels 0% alone when the range is 0% alone', () => {
    expect(ratioTicks(0, 0)).toEqual({ tickvals: [0], ticktext: ['0%'] })
  })

  it('labels a range away from 0% within it', () => {
    for (const [from, to] of [
      [2, 5],
      [21, 49],
      [100, 200],
    ]) {
      const [min, max] = [Math.log2(1 + from / 100), Math.log2(1 + to / 100)]
      const { tickvals, ticktext } = ratioTicks(min, max)
      expect(tickvals.length).toBeGreaterThanOrEqual(2)
      expect(tickvals.every((at) => at >= min - 0.02 * (max - min))).toBe(true)
      expect(ticktext).not.toContain('0%')
    }
  })

  it('labels extreme ratios too', () => {
    expect(ratioTicks(Math.log2(1e-4), 0).ticktext).toContain('-99.99%')
    expect(ratioTicks(0, Math.log2(2000)).ticktext.at(-1)).toMatch(/^\+\d+%$/)
  })
})

/** The bars of tests whose sides' values are each of `values`, in an exact comparison. */
const barsAt = (...values: [number, number][]) =>
  chartBars(values.map(([a, b], i) => comparedRow(`t${i}`, a, b)), true)

describe('chartScale', () => {
  it('spans the bars from 0', () => {
    expect(chartScale(barsAt([1, 2], [1, 1.5]))).toMatchObject({
      min: 0,
      max: 1,
      top: false,
      bottom: false,
    })
    expect(chartScale(barsAt([2, 1]))).toMatchObject({ min: -1, max: 0 })
  })

  it("spans every shadow's points too", () => {
    expect(chartScale(barsAt([1, 2]), [barsAt([1, 4]), barsAt([2, 1])])).toMatchObject({
      min: -1,
      max: 2,
    })
  })

  it('draws the off-scale points beyond the largest finite value, bars and shadows alike', () => {
    const scale = chartScale(barsAt([1, 2], [1, 0]), [barsAt([4, 1], [0, 1])])
    expect(scale).toMatchObject({ min: -2, max: 1, top: true, bottom: true })
    // Beyond 2, on either side, the area holding the points beyond where the finite scale ends.
    expect(2).toBeLessThan(scale.edge)
    expect(scale.edge).toBeLessThan(scale.offScale)
    expect(scale.offScale).toBeLessThan(scale.end)
    expect(heightOf(Infinity, scale)).toBe(scale.offScale)
    expect(heightOf(-Infinity, scale)).toBe(-scale.offScale)
    expect(heightOf(-1.5, scale)).toBe(-1.5)
    // Only on the sides that have some.
    expect(chartScale(barsAt([1, 0]))).toMatchObject({ top: false, bottom: true })
  })

  it('draws them at a fixed height when no finite value is other than 0', () => {
    const scale = chartScale(barsAt([0, 1], [1, 1]))
    expect(scale).toMatchObject({ min: 0, max: 0, top: true, bottom: false })
    expect(scale.offScale).toBeGreaterThan(0)
    expect(chartScale([]).offScale).toBe(scale.offScale)
  })
})

describe('chartTicks', () => {
  const scaleOf = (...values: [number, number][]) => chartScale(barsAt(...values))

  it('labels the range shown, as ratioTicks does, without off-scale points', () => {
    const scale = scaleOf([1, 2], [2, 1])
    expect(chartTicks(-1, 1, scale)).toEqual(ratioTicks(-1, 1))
    expect(chartTicks(-3, 3, scale)).toEqual(ratioTicks(-3, 3))
  })

  it('labels nothing beyond the largest finite value on a side with off-scale points', () => {
    const scale = scaleOf([1, 1.5], [1, 0])
    const { tickvals, ticktext } = chartTicks(-scale.end, Math.log2(1.5), scale)
    expect(tickvals.length).toBeGreaterThan(1)
    expect(Math.min(...tickvals)).toBeGreaterThanOrEqual(-Math.log2(1.5))
    expect(ticktext).toContain('0%')
    // A zoom within the off-scale area labels nothing.
    expect(chartTicks(-scale.end, -scale.edge, scale)).toEqual({ tickvals: [], ticktext: [] })
  })

  it('spans the whole finite scale on a side with off-scale points, when not zoomed', () => {
    // Every finite change is a loss, but a test from 0 crosses the scale of gains.
    const scale = scaleOf([2, 1], [4, 3], [0, 1])
    expect(finiteRange(scale)).toEqual([-1, 1])
    expect(chartTicks(...finiteRange(scale), scale).ticktext).toContain('+50%')
    // And only its finite values otherwise.
    expect(finiteRange(scaleOf([2, 1], [4, 3]))).toEqual([-1, 0])
    expect(finiteRange(scaleOf([2, 1], [1, 0]))).toEqual([-1, 0])
  })

  it('labels 0% alone without a finite value other than 0', () => {
    const scale = scaleOf([0, 1], [1, 0], [2, 2])
    expect(chartTicks(-scale.end, scale.end, scale)).toEqual({ tickvals: [0], ticktext: ['0%'] })
    expect(chartTicks(scale.min, scale.max, scale)).toEqual({ tickvals: [0], ticktext: ['0%'] })
  })
})

describe('barTrace', () => {
  const bars = chartBars(
    [
      comparedRow('<b>', 2, 1, 'improved', interval(0.4, 0.6)),
      comparedRow('slow', 1, 2, 'regressed', interval(1.8, 2.2)),
      comparedRow('same', 1, 1.001),
      comparedRow('flat', 1, 1.0001, 'unchanged', interval(0.99, 1.02, 1)),
    ],
    false,
  )
  const scale = chartScale(bars)

  it('draws a bar per test at its log2 ratio, coloured by status', () => {
    const trace = barTrace(bars, [0, 1, 2, 3], scale)
    expect(trace.x).toEqual([0, 1, 2, 3])
    expect(trace.y).toEqual([-1, Math.log2(1.0001), Math.log2(1.001), 1])
    expect((trace.marker as { color: string[] }).color).toEqual([
      '#15803d',
      '#9ca3af',
      '#d97706',
      '#b91c1c',
    ])
  })

  it('draws the bars a slot wide, even apart, with empty slots between them (CP8)', () => {
    expect(barTrace(bars, [0, 4, 5, 6], scale)).toMatchObject({ x: [0, 4, 5, 6], width: 0.9 })
  })

  it('gives each bar its test, ratio, values, Delta % and status, the test escaped', () => {
    expect((barTrace(bars, [0, 1, 2, 3], scale).customdata as unknown as string[][])[0]).toEqual([
      '&lt;b&gt;',
      '0.5000',
      '2',
      '1',
      '-50.00%',
      '',
      '<br>Status: Improved, 90% CI is [-60.00%, -40.00%]<br><i>Click for details</i>',
    ])
  })

  it("gives a bar's status, with its interval or why it has none, then its details (CP3)", () => {
    expect(hoverText(barTrace(bars, [0, 1, 2, 3], scale), 1)).toBe(
      '<b>flat</b><br>Ratio: 1.0001<br>A: 1<br>B: 1<br>Delta %: +0.01%<br>' +
        'Status: Unchanged, 90% CI is [-1.00%, +2.00%]<br>' +
        '<i>Click for details</i><extra></extra>',
    )
    expect(hoverText(barTrace(bars, [0, 1, 2, 3], scale), 2)).toMatch(
      /<br>Status: Inconclusive, only 1 run on side A<br><i>Click for details<\/i>/,
    )
  })

  it('says when the interval comes from samples, or how few of them there are (CP3)', () => {
    const fromSamples = bars.map((bar) => ({ ...bar, replicates: 'samples' as const }))
    expect(hoverText(barTrace(fromSamples, [0, 1, 2, 3], scale), 1)).toMatch(
      /<br>Status: Unchanged, 90% CI is \[-1\.00%, \+2\.00%\] from samples<br>/,
    )
    expect(hoverText(barTrace(fromSamples, [0, 1, 2, 3], scale), 2)).toMatch(
      /<br>Status: Inconclusive, only 1 sample on side A<br>/,
    )
  })

  it("says that a deterministic metric's bar was compared exactly (CP3)", () => {
    const exact = chartBars([comparedRow('size', 100, 101, 'regressed', { kind: 'exact' })], false)
    expect(hoverText(barTrace(exact, [0], chartScale(exact)), 0)).toMatch(
      /<br>Status: Regressed, compared exactly<br><i>Click for details<\/i>/,
    )
  })

  it('draws the off-scale bars at their height, hatched, in their status colour (CP3)', () => {
    const offScale = chartBars(
      [
        comparedRow('gone', 64, 0, 'improved', { kind: 'exact' }),
        comparedRow('down', 2, 1, 'improved', { kind: 'exact' }),
        comparedRow('new', 0, 32, 'regressed', { kind: 'exact' }),
      ],
      true,
    )
    const scale = chartScale(offScale)
    const trace = barTrace(offScale, [0, 1, 2], scale)
    expect(trace.y).toEqual([-scale.offScale, -1, scale.offScale])
    const marker = trace.marker as { color: string[]; pattern: { shape: string[] } }
    expect(marker.color).toEqual(['#15803d', '#15803d', '#b91c1c'])
    expect(marker.pattern.shape).toEqual(['/', '', '/'])
  })

  it('gives an off-scale bar its Ratio and Delta % as the table does', () => {
    const offScale = chartBars(
      [
        comparedRow('gone', 5, 0),
        comparedRow('new', 0, 5, 'regressed', { kind: 'exact' }),
        comparedRow('neg', -5, 0),
      ],
      true,
    )
    const trace = barTrace(offScale, [0, 1, 2], chartScale(offScale))
    expect(hoverText(trace, 0)).toMatch(/^<b>gone<\/b><br>Ratio: 0\.0000<br>A: 5<br>B: 0<br>/)
    expect(hoverText(trace, 0)).toMatch(/<br>Delta %: -100\.00%<br>Status: Inconclusive, /)
    // From -5 to 0, Delta % is +100%.
    expect(hoverText(trace, 1)).toMatch(/^<b>neg<\/b><br>Ratio: 0\.0000<br>.*Delta %: \+100\.00%/)
    expect(hoverText(trace, 2)).toBe(
      '<b>new</b><br>Ratio: N/A<br>A: 0<br>B: 5<br>Delta %: +∞%<br>' +
        'Status: Regressed, compared exactly<br><i>Click for details</i><extra></extra>',
    )
  })
})

describe('shadowTrace', () => {
  const points = chartBars([comparedRow('a', 1, 2), comparedRow('b', 2, 1)], false)
  const scale = chartScale(points)

  it('draws a line through the points, with the tooltip of a bar naming the shadow', () => {
    const trace = shadowTrace(points, [0, 1], scale, 0, 'Shadow: s › m › c', true)
    expect(trace).toMatchObject({ type: 'scatter', mode: 'lines+markers', x: [0, 1], y: [-1, 1] })
    expect(trace.marker).toMatchObject({ maxdisplayed: MAX_DISPLAYED_MARKERS })
    expect(hoverText(trace, 0)).toBe(
      '<b>b</b><br>Shadow: s › m › c<br>Ratio: 0.5000<br>A: 2<br>B: 1<br>Delta %: -50.00%' +
        '<extra></extra>',
    )
    // A point of a shadow has no details, and says nothing of a status or a change (CP8).
    expect(hoverText(trace, 0)).not.toMatch(/Click|Status|CI/)
  })

  it('escapes the label, and keeps it out of the template', () => {
    const trace = shadowTrace(points, [0, 1], scale, 0, 'Shadow: s › <m&> › %{x}', true)
    expect((trace.customdata as unknown as string[][])[1][5]).toBe(
      '<br>Shadow: s › &lt;m&amp;&gt; › %{x}',
    )
    expect(trace.hovertemplate).not.toContain('%{x}')
  })

  it('gives each of the shadows a colour, a marker and a dash of its own, apart from the statuses', () => {
    const looks = SHADOW_COLORS.map((_, i) => {
      const { marker, line } = shadowTrace(points, [0, 1], scale, i, '', true)
      expect(line?.color).toBe((marker as { color: string }).color)
      return { ...(marker as { color: string; symbol: string }), dash: line?.dash }
    })
    expect(new Set(looks.map((look) => look.color)).size).toBe(MAX_SHADOWS)
    expect(new Set(looks.map((look) => look.symbol)).size).toBe(MAX_SHADOWS)
    expect(new Set(looks.map((look) => look.dash)).size).toBe(MAX_SHADOWS)
    expect(looks.map((look) => look.dash)).toEqual(looks.map((_, i) => shadowLook(i).dash))
    const everyStatus = [
      comparedRow('i', 2, 1, 'improved', interval(0.4, 0.6)),
      comparedRow('r', 1, 2, 'regressed', interval(1.8, 2.2)),
      comparedRow('u', 1, 1, 'unchanged', interval(0.99, 1.01)),
      comparedRow('n', 1, 1),
    ]
    const trace = barTrace(chartBars(everyStatus, false), [0, 1, 2, 3], scale)
    const statuses = (trace.marker as { color: string[] }).color
    expect(looks.some((look) => statuses.includes(look.color))).toBe(false)
  })

  it("draws its off-scale points at the bars' height, with its markers, unhatched", () => {
    const offScale = chartBars(
      [
        comparedRow('gone', 5, 0),
        comparedRow('up', 1, 2),
        comparedRow('new', 0, 1),
      ],
      true,
    )
    const bars = chartBars([comparedRow('up', 1, 4)], true)
    const shared = chartScale(bars, [offScale])
    const trace = shadowTrace(offScale, [0, 1, 2], shared, 0, '', true)
    expect(trace.y).toEqual([-shared.offScale, 1, shared.offScale])
    expect(trace.marker).not.toHaveProperty('pattern')
    expect(hoverText(trace, 2)).toMatch(/Ratio: N\/A<br>A: 0<br>B: 1<br>Delta %: \+∞%/)
  })
})

describe('compareLayout', () => {
  const ticks = ratioTicks(-1, 1)
  const scale = chartScale([])

  it('says when there is nothing to plot', () => {
    const layout = compareLayout({ ticks, scale, revision: 'r', empty: true, slots: 0 })
    expect(layout.annotations?.map((annotation) => annotation.text)).toEqual(['No data to plot'])
    expect(layout.uirevision).toBe('r')
  })

  it('fits the x-axis to its slots, whatever the distance between the bars (CP8)', () => {
    const layout = compareLayout({ ticks, scale, revision: 'r', empty: false, slots: 5 })
    expect(layout.xaxis?.autorangeoptions).toEqual({ clipmin: -0.5, clipmax: 4.5 })
  })

  it('draws no off-scale area without off-scale points', () => {
    const layout = compareLayout({ ticks, scale, revision: 'r', empty: false, slots: 5 })
    expect(layout.shapes).toEqual([])
    expect(layout.annotations).toEqual([])
  })

  it('marks the end of the scale on each side with off-scale points, labelling beyond', () => {
    const both = chartScale(barsAt([1, 0], [0, 1]))
    const layout = compareLayout({ ticks, scale: both, revision: 'r', empty: false, slots: 2 })
    expect(layout.shapes).toEqual([
      expect.objectContaining({ type: 'rect', y0: both.edge, y1: both.end, layer: 'below' }),
      expect.objectContaining({ type: 'line', y0: both.edge, y1: both.edge }),
      expect.objectContaining({ type: 'rect', y0: -both.edge, y1: -both.end, layer: 'below' }),
      expect.objectContaining({ type: 'line', y0: -both.edge, y1: -both.edge }),
    ])
    expect(layout.shapes?.[1].line).toMatchObject({ dash: 'dash' })
    const labels = layout.annotations ?? []
    expect(labels.map((label) => label.text)).toEqual(['from 0', 'to 0'])
    // In the area, beyond the off-scale bars, over a background of their own.
    expect(labels[0].y).toBeGreaterThan(both.offScale)
    expect(labels[0].y).toBeLessThan(both.end)
    expect(labels[1].y).toBeLessThan(-both.offScale)
    expect(labels.every((label) => label.bgcolor !== undefined)).toBe(true)

    const top = chartScale(barsAt([0, 1]))
    const onlyTop = compareLayout({ ticks, scale: top, revision: 'r', empty: false, slots: 1 })
    expect(onlyTop.shapes).toHaveLength(2)
    expect(onlyTop.annotations?.map((label) => label.text)).toEqual(['from 0'])
  })
})
