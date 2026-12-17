import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse } from 'msw'
import { act } from 'react'
import type { PlotData, PlotHoverEvent, PlotMouseEvent, PlotRelayoutEvent } from 'plotly.js'
import { describe, expect, it, vi } from 'vitest'
import { formatTimestamp, shortUuid } from '../../format'
import { cursorPage, sample, uuidOf } from '../../test/fixtures'
import { errorResponse, mockApi } from '../../test/mock-api'
import { gate, main, query, renderPage, search } from '../../test/page'
import { pickOption } from '../../test/select'
import { server } from '../../test/server'
import type { PlotGeometry } from '../../components/chart'
import { ValueStore } from '../../value-store'
import { chartBars } from './chart'
import { CompareChart } from './compare-chart'
import type { ComparisonRow } from './comparison'
import {
  barsOf,
  chart,
  CHANGES,
  CLASSIFIED,
  COMPARED,
  EXACT,
  comparedRow,
  comparison,
  mockWorld,
  runBox,
  showBox,
} from './compare-world'
import type { ShadowLine } from './shadows'

// The tests check what the page hands Plotly to draw (see test/chart.tsx).
vi.mock('../../components/chart', () => import('../../test/chart'))

/** A Plotly event on point `index` of the `trace`th trace: the bars, then the shadows' lines. */
const eventOn = (index: number, trace = 0, init: MouseEventInit = {}) =>
  ({
    points: [{ data: chart().data[trace], pointNumber: index }],
    event: new MouseEvent('click', init),
  }) as unknown as PlotMouseEvent & PlotHoverEvent

describe('the chart (CP3)', () => {
  it('plots a bar per compared test that can be, by ratio', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()

    // b and c have a value on one side only.
    expect(barsOf()).toEqual([Math.log2(1.005), Math.log2(1.5)])

    await userEvent.setup().click(showBox('d'))
    await waitFor(() => expect(barsOf()).toEqual([Math.log2(1.005)]))
  })

  it('plots only the tests the filters and the hide checkboxes keep', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&min_delta_pct=40&hide_inconclusive=true`)
    await comparison()

    // down and up: neg is inconclusive, and only has a value on side A alone.
    expect(barsOf()).toEqual([Math.log2(0.5), Math.log2(151 / 101)])
  })

  it('plots a test going to 0 off-scale, but not a zero baseline, whose status is N/A', async () => {
    // z drops to 0, and a has a zero baseline.
    mockWorld({
      samples: {
        '1': [
          ['a', 0],
          ['z', 2],
        ],
        '2': [
          ['a', 0],
          ['z', 2],
        ],
        '3': [
          ['a', 5],
          ['z', 0],
        ],
      },
    })
    renderPage(COMPARED)
    await comparison()

    const [down, ...others] = barsOf()
    expect(down).toBeLessThan(0)
    expect(others).toEqual([])
    const { annotations, yaxis } = chart().layout
    expect(annotations?.map((annotation) => annotation.text)).toEqual(['to 0'])
    // Nothing has a finite height but 0.
    expect(yaxis?.ticktext).toEqual(['0%'])
  })

  it('plots a zero baseline in an exact comparison, which gives it a status', async () => {
    mockWorld(EXACT)
    renderPage(COMPARED)
    await comparison()

    // gone, down, same, zero, up, then appeared.
    const bars = barsOf()
    expect(bars.slice(1, -1)).toEqual([Math.log2(0.99), 0, 0, Math.log2(1.01)])
    expect(bars[0]).toBeLessThan(0)
    expect(bars.at(-1)).toBe(-bars[0])
  })

  it('says when there is nothing to plot', async () => {
    mockWorld(CHANGES)
    renderPage(`${COMPARED}&hidden_test=a&hidden_test=d`)
    await comparison()

    expect(chart().layout.annotations?.[0].text).toBe('No data to plot')
    expect(screen.getByRole('img', { name: 'Ratio of B to A by test: no data to plot' }))
  })

  it('labels the y-axis with the percentage changes of the range zoomed to, until reset', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()
    const ticks = () => chart().layout.yaxis?.ticktext

    expect(ticks()).toContain('+50%')
    act(() =>
      chart().onRelayout?.({
        'yaxis.range[0]': Math.log2(0.98),
        'yaxis.range[1]': Math.log2(1.02),
      } as PlotRelayoutEvent),
    )
    expect(ticks()).toContain('+1%')
    expect(ticks()).not.toContain('+50%')

    act(() => chart().onRelayout?.({ 'yaxis.autorange': true } as PlotRelayoutEvent))
    expect(ticks()).toContain('+50%')
  })

  it('keeps a zoom across settings, until the comparison is replaced', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()
    const ticks = () => chart().layout.yaxis?.ticktext
    const zoom = () =>
      act(() =>
        chart().onRelayout?.({
          'yaxis.range[0]': Math.log2(0.98),
          'yaxis.range[1]': Math.log2(1.02),
        } as PlotRelayoutEvent),
      )

    zoom()
    const zoomed = ticks()
    const revision = chart().layout.uirevision
    await pickOption('Sample aggregation', 'max')
    search('Filter tests', 'a')
    await user.click(screen.getByRole('checkbox', { name: 'Hide unchanged' }))
    await pickOption('Confidence', '95%')
    await waitFor(() =>
      expect(query()).toMatchObject({
        hide_unchanged: ['true'],
        confidence: ['95'],
        test_filter: ['a'],
      }),
    )
    expect(ticks()).toEqual(zoomed)
    expect(chart().layout.uirevision).toBe(revision)

    // Swapped there and back: Plotly forgets the zoom as soon as the comparison is another.
    await user.click(screen.getByRole('button', { name: 'Swap sides' }))
    await user.click(screen.getByRole('button', { name: 'Swap sides' }))
    await waitFor(() => expect(ticks()).not.toEqual(zoomed))

    zoom()
    await user.click(runBox('2', 'A'))
    await waitFor(() => expect(ticks()).not.toEqual(zoomed))
  })

  it('plots only the tests the filter keeps', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()

    search('Filter tests', 'd')

    await waitFor(() => expect(barsOf()).toEqual([Math.log2(1.5)]))
  })

  it('highlights the row of the bar hovered, and outlines the bar of the row hovered', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()
    const row = (test: string) => screen.getByRole('cell', { name: test }).closest('tr')
    const event = (index: number) =>
      ({ points: [{ data: chart().data[0], pointNumber: index }] }) as unknown as PlotMouseEvent &
        PlotHoverEvent
    // Where the plot draws, as the chart reports it once drawn: a slot of 100 pixels per bar.
    const geometry: PlotGeometry = {
      area: { left: 0, top: 0, width: 200, height: 100 },
      x: (value) => 50 + 100 * value,
      y: (value) => 50 - 50 * value,
      yAxes: new Map(),
    }
    act(() => chart().onDraw?.(geometry))
    const outline = () => document.querySelector('svg rect')

    act(() => chart().onHover?.(event(1)))
    expect(row('d')).toHaveClass('hoveredRow')
    act(() => chart().onUnhover?.(event(1)))
    expect(row('d')).not.toHaveClass('hoveredRow')

    const data = chart().data
    fireEvent.mouseEnter(screen.getByRole('cell', { name: 'a' }).closest('tr')!)
    // a's bar, the first, as wide as the bar itself.
    expect(outline()).toHaveAttribute('x', '5')
    expect(outline()).toHaveAttribute('width', '90')
    // The bars themselves are left as they are.
    expect(chart().data).toBe(data)

    // b has no bar to outline.
    fireEvent.mouseEnter(screen.getByRole('cell', { name: 'b' }).closest('tr')!)
    expect(outline()).toBeNull()
    const d = screen.getByRole('cell', { name: 'd' }).closest('tr')!
    const box = screen.getByRole('table', { name: 'Comparison' }).parentElement!
    fireEvent.mouseEnter(d)
    fireEvent.mouseLeave(box)
    expect(outline()).toBeNull()
    // Nor once the pointer moves from a row to the header, or to the box's scrollbar, whose events
    // target the box itself.
    fireEvent.mouseEnter(d)
    expect(outline()).not.toBeNull()
    fireEvent.mouseOver(screen.getByRole('columnheader', { name: 'Test' }))
    expect(outline()).toBeNull()
    fireEvent.mouseEnter(d)
    expect(outline()).not.toBeNull()
    fireEvent.mouseOver(box)
    expect(outline()).toBeNull()
    // Nor once it moves to the geomean's row, which has no bar.
    fireEvent.mouseEnter(d)
    expect(outline()).not.toBeNull()
    fireEvent.mouseOver(screen.getByRole('cell', { name: 'Geomean' }))
    expect(outline()).toBeNull()
  })
})

describe('the details of a bar (CP3)', () => {
  /**
   * COMPARED, with several samples of a test in a run: a's bar comes first, at 1.5, d's second, at
   * 3, b and c being on one side only.
   */
  const WORLD = {
    samples: {
      '1': [
        ['a', 3],
        ['a', 1],
        ['b', 2],
        ['d', 1],
      ],
      '2': [
        ['a', 2],
        ['d', 1],
      ],
      '3': [
        ['a', 4],
        ['a', 2],
        ['c', 5],
        ['d', 3],
      ],
      '4': [['a', 1]],
    } as Record<string, [string, number][]>,
  }

  /** Where the plot draws: a slot of 100 pixels per bar, the plot's middle at 100. */
  const GEOMETRY: PlotGeometry = {
    area: { left: 0, top: 10, width: 200, height: 100 },
    x: (value) => 50 + 100 * value,
    y: (value) => 50 - 10 * value,
    yAxes: new Map(),
  }

  /** Click point `index` of the `trace`th trace, and say whether the click opened details. */
  function click(index: number, trace = 0, init?: MouseEventInit) {
    let opened: boolean | void = undefined
    act(() => {
      opened = chart().onClick?.(eventOn(index, trace, init))
    })
    return opened
  }

  /** Render `url`, once the comparison shows and the chart has been drawn. */
  async function shown(url = COMPARED) {
    renderPage(url)
    await comparison()
    act(() => chart().onDraw?.(GEOMETRY))
  }

  const dialog = () => screen.queryByRole('dialog')
  /** The side of its anchor that `opened` is on, from where it is moved to (see ChartDialog). */
  const sideOf = (opened: HTMLElement) =>
    opened.style.transform.startsWith('translate(12px') ? 'right' : 'left'
  const details = () => within(screen.getByRole('dialog'))
  /** The rows of the runs table of `side`, without its header, as the text of their cells. */
  const runsOf = (side: 'A' | 'B') =>
    within(details().getByRole('table', { name: `Side ${side} runs` }))
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent))

  it('opens beside the bar clicked, with its values, the runs and samples of both sides', async () => {
    const sampled = mockWorld(WORLD)
    await shown()
    const asked = sampled.length

    expect(click(0)).toBe(true)

    const opened = screen.getByRole('dialog', { name: 'a' })
    expect(opened).toHaveFocus()
    // Right of a's bar, which ends at 95, in the left half of the plot, from the top of the plot.
    expect(opened).toHaveStyle({ left: '95px', top: '10px' })
    expect(sideOf(opened)).toBe('right')
    const values = details()
      .getAllByRole('definition')
      .map((value) => value.textContent)
    expect(details().getAllByRole('term').map((label) => label.textContent)).toEqual([
      'Value A',
      'Value B',
      'Delta',
      'Delta %',
      'Ratio',
      'Status',
    ])
    expect(values).toEqual(['2', '3', '1', '+50.00%', '1.5000', 'Inconclusive'])
    // As the table's cells, with their tooltips.
    const valueA = details().getAllByRole('definition')[0]
    expect(within(valueA).getByText('2')).toHaveAttribute('title', '3 samples across 2 runs')
    // The runs the samples come from, in the order they were measured, each run's ascending.
    expect(runsOf('A')).toEqual([
      [formatTimestamp('2026-08-20T10:00:00Z'), shortUuid(uuidOf('1')), '1 · 3'],
      [formatTimestamp('2026-08-21T10:00:00Z'), shortUuid(uuidOf('2')), '2'],
    ])
    expect(runsOf('B')).toEqual([
      [formatTimestamp('2026-08-20T10:00:00Z'), shortUuid(uuidOf('3')), '2 · 4'],
    ])
    expect(details().getByRole('link', { name: shortUuid(uuidOf('3')) })).toHaveAttribute(
      'href',
      `/projects/llvm/suites/libcxx/runs/${uuidOf('3')}`,
    )
    // The samples were all fetched for the comparison already.
    expect(sampled).toHaveLength(asked)
  })

  it("lists only the runs a side's samples for the test come from", async () => {
    mockWorld(WORLD)
    await shown(`${COMPARED}&hidden_test=a`)

    click(0)

    expect(screen.getByRole('dialog', { name: 'd' })).toBeInTheDocument()
    expect(runsOf('A').map(([, run]) => run)).toEqual([
      shortUuid(uuidOf('1')),
      shortUuid(uuidOf('2')),
    ])
    expect(runsOf('B').map(([, , samples]) => samples)).toEqual(['3'])
  })

  it("links to the test's history on the Graph, in side B's context, at its commit", async () => {
    mockWorld(WORLD)
    await shown(
      `${COMPARED.replace('machine_b=m1&commit_b=c2', 'machine_b=m2&commit_b=c2')}` +
        '&sample_agg=max&run_agg=min',
    )

    click(0)

    // Once side B's commit is known to have an ordinal (see below).
    await waitFor(() =>
      expect(details().getByRole('link', { name: 'View on graph' })).toHaveAttribute(
        'href',
        '/graph?project=llvm&suite=libcxx&branch=&machine=m2&metric=execution_time&test=a' +
          '&run_agg=min&sample_agg=max' +
          '&highlight=c2',
      ),
    )
  })

  /** The link to the Graph page, and its state: where it leads, or why it leads nowhere. */
  const graphLink = () => {
    const link = details().getByRole('link', { name: 'View on graph' })
    return link.getAttribute('href') ?? `disabled: ${link.getAttribute('title')}`
  }
  /** The link, on the commits without a branch, which it names empty (GR14). */
  const GRAPH = '/graph?project=llvm&suite=libcxx&branch=&machine=m1&metric=execution_time&test=a'

  it("highlights side A's commit too on side B's machine, each once it has an ordinal", async () => {
    const looked = gate()
    mockWorld(WORLD)
    server.use(
      // Held, then answered by the world.
      mockApi('post', '/api/projects/{project}/suites/{suite}/commits/resolve', async () => {
        await looked.promise
        return undefined
      }),
    )
    await shown()

    click(0)

    expect(graphLink()).toBe("disabled: Side B's commit is still being looked up.")
    act(() => looked.open())
    // The aggregations at their default left out.
    await waitFor(() => expect(graphLink()).toBe(`${GRAPH}&highlight=c1&highlight=c2`))
  })

  it("leads to the branch of side B's commit, highlighting side A's only on the same one", async () => {
    mockWorld({ ...WORLD, branches: { c2: 'release/1.x' } })
    await shown()

    click(0)

    // Side A's commit has no branch: it is not on the x-axis of release/1.x.
    const onBranch = GRAPH.replace('branch=&', 'branch=release%2F1.x&')
    await waitFor(() => expect(graphLink()).toBe(`${onBranch}&highlight=c2`))
  })

  it("highlights side A's commit too when it is on the same branch as side B's", async () => {
    mockWorld({ ...WORLD, branches: { c1: 'release/1.x', c2: 'release/1.x' } })
    await shown()

    click(0)

    const onBranch = GRAPH.replace('branch=&', 'branch=release%2F1.x&')
    await waitFor(() => expect(graphLink()).toBe(`${onBranch}&highlight=c1&highlight=c2`))
  })

  it("highlights only side B's commit when side A's has no ordinal", async () => {
    mockWorld({ ...WORLD, adHoc: ['c1'] })
    await shown()

    click(0)

    await waitFor(() => expect(graphLink()).toBe(`${GRAPH}&highlight=c2`))
  })

  it("highlights only side B's commit when side A is in another suite", async () => {
    mockWorld(WORLD)
    await shown(COMPARED.replace('suite_a=libcxx', 'suite_a=other'))

    click(0)

    await waitFor(() => expect(graphLink()).toBe(`${GRAPH}&highlight=c2`))
  })

  it("leads nowhere when side B's commit has no ordinal, saying why", async () => {
    mockWorld({ ...WORLD, adHoc: ['c2'] })
    await shown()

    click(0)

    // Not on the Graph's x-axis (GR3).
    const why = "Side B's commit has no ordinal: it is not on the Graph's x-axis."
    await waitFor(() => expect(graphLink()).toBe(`disabled: ${why}`))
  })

  it('leads to the Graph without highlights once looking the commits up failed', async () => {
    mockWorld(WORLD)
    server.use(
      mockApi('post', '/api/projects/{project}/suites/{suite}/commits/resolve', () =>
        errorResponse(500, 'internal_error', 'The lookup broke.'),
      ),
    )
    await shown()

    click(0)

    // Without a branch, for the Graph's default (GR14).
    await waitFor(() => expect(graphLink()).toBe(GRAPH.replace('&branch=', '')))
  })

  it("links to the test's profiles when its row does, as soon as they are listed", async () => {
    const listed = gate()
    mockWorld({ ...WORLD, profiles: { '1': ['a'], '3': ['a'] } })
    server.use(
      mockApi('get', '/api/projects/{project}/suites/{suite}/runs/{uuid}/profiles', async () => {
        await listed.promise
      }),
    )
    await shown()

    click(0)
    expect(details().queryByRole('link', { name: 'Profile' })).not.toBeInTheDocument()
    act(() => listed.open())

    // The details stay open as the links arrive.
    const profile = await details().findByRole('link', { name: 'Profile' })
    const row = screen.getByRole('cell', { name: 'a' }).closest('tr')!
    expect(profile).toHaveAttribute(
      'href',
      within(row).getByRole('link', { name: 'Profile' }).getAttribute('href'),
    )
    expect(screen.getByRole('dialog', { name: 'a' })).toHaveFocus()

    // d has no profile.
    fireEvent.pointerDown(main().getByRole('heading', { name: 'Compare' }))
    click(1)
    expect(screen.getByRole('dialog', { name: 'd' })).toBeInTheDocument()
    expect(details().queryByRole('link', { name: 'Profile' })).not.toBeInTheDocument()
  })

  it('closes on Escape, its close button, a press outside it, and a zoom', async () => {
    mockWorld(WORLD)
    await shown()
    const user = userEvent.setup()

    // Closed from the keyboard or its button, they give the focus back to the chart.
    const area = main().getByRole('img').parentElement!
    click(0)
    await user.keyboard('{Escape}')
    expect(dialog()).not.toBeInTheDocument()
    expect(area).toHaveFocus()

    click(0)
    await user.click(details().getByRole('button', { name: 'Close' }))
    expect(dialog()).not.toBeInTheDocument()
    expect(area).toHaveFocus()

    click(0)
    // Moving the focus out does not close them, unlike a press.
    await user.tab()
    expect(dialog()).toBeInTheDocument()
    fireEvent.pointerDown(main().getByRole('heading', { name: 'Compare' }))
    expect(dialog()).not.toBeInTheDocument()

    click(0)
    act(() => chart().onRelayout?.({ 'yaxis.range[0]': 0, 'yaxis.range[1]': 1 } as PlotRelayoutEvent))
    expect(dialog()).not.toBeInTheDocument()
  })

  it('closes on a change to the compared rows, made without a press', async () => {
    mockWorld(WORLD)
    await shown()
    const user = userEvent.setup()

    click(0)
    search('Filter tests', 'a')
    await waitFor(() => expect(dialog()).not.toBeInTheDocument())
    await waitFor(() => expect(barsOf()).toHaveLength(1))
    search('Filter tests', '')
    await waitFor(() => expect(barsOf()).toHaveLength(2))

    // Hiding a test that has no bar changes the compared rows too, a's bar staying.
    click(0)
    showBox('b').focus()
    await user.keyboard(' ')
    await waitFor(() => expect(query().hidden_test).toEqual(['b']))
    expect(dialog()).not.toBeInTheDocument()

    click(0)
    showBox('a').focus()
    await user.keyboard(' ')
    await waitFor(() => expect(barsOf()).toHaveLength(1))
    expect(dialog()).not.toBeInTheDocument()
  })

  it('closes on a change of the margin or the confidence', async () => {
    mockWorld(WORLD)
    await shown()
    const user = userEvent.setup()

    click(0)
    screen.getByRole('textbox', { name: 'Margin' }).focus()
    await user.keyboard('0')
    await waitFor(() => expect(query().margin).toEqual(['50']))
    expect(dialog()).not.toBeInTheDocument()

    click(0)
    screen.getByRole('button', { name: /Confidence/ }).focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(query().confidence).toEqual(['95']))
    expect(dialog()).not.toBeInTheDocument()
  })

  it("stays open while a shadow's line arrives", async () => {
    const arrived = gate()
    mockWorld(WORLD)
    server.use(
      mockApi('get', '/api/projects/{project}/suites/{suite}/runs/{uuid}/samples', async ({ params }) => {
        if (params.uuid !== uuidOf('4')) return
        await arrived.promise
        return HttpResponse.json(cursorPage([sample('a', { execution_time: 1 })]))
      }),
    )
    await shown(`${COMPARED}&shadow=llvm/libcxx/m2/c2`)
    expect(chart().data).toHaveLength(1)

    click(0)
    act(() => arrived.open())

    await waitFor(() => expect(chart().data).toHaveLength(2))
    expect(screen.getByRole('dialog', { name: 'a' })).toHaveFocus()
    // A shadow's point has no details, and its click closes those open, as any press elsewhere.
    fireEvent.pointerDown(main().getByRole('img'))
    expect(click(0, 1)).toBe(false)
    expect(dialog()).not.toBeInTheDocument()
  })

  it('opens the details of another bar clicked instead', async () => {
    mockWorld(WORLD)
    await shown()
    click(0)

    // Plotly sees the press first, and reports the click after.
    fireEvent.pointerDown(main().getByRole('img'))
    click(1)

    const opened = screen.getByRole('dialog', { name: 'd' })
    expect(opened).toHaveFocus()
    // Left of d's bar, which starts at 105, in the right half of the plot.
    expect(opened).toHaveStyle({ left: '105px' })
    expect(sideOf(opened)).toBe('left')
  })

  it("starts from no further than the middle of the plot, beside a wide bar", async () => {
    mockWorld(WORLD)
    await shown(`${COMPARED}&hidden_test=d`)
    // a's bar alone, 180 pixels wide, centred left of the plot's middle, at 100.
    act(() => chart().onDraw?.({ ...GEOMETRY, x: (value) => 90 + 200 * value }))

    click(0)

    const opened = screen.getByRole('dialog', { name: 'a' })
    expect(opened).toHaveStyle({ left: '100px' })
    expect(sideOf(opened)).toBe('right')

    // Centred right of the middle, it opens on the left, from the middle again.
    act(() => chart().onDraw?.({ ...GEOMETRY, x: (value) => 110 + 200 * value }))
    expect(opened).toHaveStyle({ left: '100px' })
    expect(sideOf(opened)).toBe('left')
  })

  it("lists only the runs a side selects, though it keeps the others' samples", async () => {
    mockWorld(WORLD)
    await shown()

    await userEvent.setup().click(runBox('2', 'A'))
    await waitFor(() => expect(query().runs_a).toEqual([uuidOf('1')]))
    click(0)

    expect(runsOf('A').map(([, run]) => run)).toEqual([shortUuid(uuidOf('1'))])
  })

  it('opens nothing on a click of another button than the main one', async () => {
    mockWorld(WORLD)
    await shown()

    expect(click(0, 0, { button: 2 })).toBe(false)
    expect(click(0, 0, { button: 1 })).toBe(false)

    expect(dialog()).not.toBeInTheDocument()
  })
})

describe("the markers of the shadows' points (CP8)", () => {
  /** `count` compared rows, the first's ratio 1, each a little higher than the one before. */
  const rowsOf = (count: number) =>
    Array.from({ length: count }, (_, i) => comparedRow(`t${i}`, 1, 1 + i / 1000))

  /** The 201 tests of LONG in the plot, as its area is: just under a pixel per test. */
  const FULL: PlotGeometry = {
    area: { left: 0, top: 0, width: 200, height: 100 },
    x: (value) => (200 / 201) * value,
    y: (value) => value,
    yAxes: new Map(),
  }
  /** Zoomed in on tests 10 to 12. */
  const ZOOMED: PlotGeometry = { ...FULL, x: (value) => 100 * (value - 10) }

  /** One test more than are marked in view (MARKED_POSITIONS). */
  const LONG = chartBars(rowsOf(201), false)
  /** A line of LONG, and one of a single point, which keeps its marker. */
  const SHADOWS: ShadowLine[] = [
    { label: 'long', points: LONG },
    { label: 'single', points: LONG.slice(0, 1) },
  ]

  /** Render the chart of `rows` and SHADOWS, returning how to render it again with other rows. */
  function renderChart(rows: ComparisonRow[], revision = 'r') {
    const props = {
      exact: false,
      shadows: SHADOWS,
      emphasis: new ValueStore<string | null>(null),
      hovered: new ValueStore<string | null>(null),
      details: () => null,
    }
    const { rerender } = render(<CompareChart {...props} rows={rows} revision={revision} />)
    return (next: { rows?: ComparisonRow[]; revision?: string }) =>
      rerender(
        <CompareChart
          {...props}
          rows={next.rows ?? rows}
          revision={next.revision ?? revision}
        />,
      )
  }

  const draw = (geometry: PlotGeometry) => act(() => chart().onDraw?.(geometry))
  /** How each shadow's line is drawn. */
  const modes = () => (chart().data.slice(1) as PlotData[]).map((trace) => trace.mode)

  it('draws lines alone while more than 200 tests are in view, but a single point keeps its marker', () => {
    renderChart(rowsOf(201))
    expect(modes()).toEqual(['lines', 'lines+markers'])
    draw(FULL)
    expect(modes()).toEqual(['lines', 'lines+markers'])

    draw(ZOOMED)
    expect(modes()).toEqual(['lines+markers', 'lines+markers'])
    draw(FULL)
    expect(modes()).toEqual(['lines', 'lines+markers'])
  })

  it('counts the tests of the longest line, though fewer are compared', () => {
    renderChart(rowsOf(2))
    draw(FULL)
    expect(modes()).toEqual(['lines', 'lines+markers'])
  })

  it('keeps counting on the zoom drawn when other tests are compared', () => {
    const update = renderChart(rowsOf(201))
    draw(ZOOMED)

    // A zoom kept moves nothing, so that the chart reports no draw.
    update({ rows: rowsOf(300) })
    expect(modes()).toEqual(['lines+markers', 'lines+markers'])
  })

  it('draws no markers while the last test is at the edge of the plot, though rounded beyond', () => {
    renderChart(rowsOf(150))
    // Not zoomed, with no markers, Plotly ends the axis at the last point of the longer line,
    // placing it to a hundredth of a pixel: here, at 200.01, past the plot's edge at 200.
    draw({ ...FULL, x: (value) => Math.round(value * 100.005) / 100 })
    expect(modes()).toEqual(['lines', 'lines+markers'])
  })

  it('counts the tests in view as drawn for this comparison, not for one replaced', () => {
    const replace = renderChart(rowsOf(201))
    draw(ZOOMED)
    expect(modes()).toEqual(['lines+markers', 'lines+markers'])

    // Replacing the comparison resets the zoom: every test is in view until the chart is drawn.
    replace({ revision: 'another' })
    expect(modes()).toEqual(['lines', 'lines+markers'])
    draw(ZOOMED)
    expect(modes()).toEqual(['lines+markers', 'lines+markers'])
  })
})

describe('the slots of the x-axis (CP8)', () => {
  /** Two tests faster on side B, two slower: the bars. */
  const ROWS = [
    comparedRow('down2', 2, 1),
    comparedRow('down1', 4, 3),
    comparedRow('up1', 3, 4),
    comparedRow('up2', 1, 2),
  ]
  /** A line of the bars' tests and two more, and one of two tests, on either side of 0%. */
  const LONG = chartBars([...ROWS, comparedRow('down3', 8, 1), comparedRow('up3', 1, 8)], false)
  const SHORT = chartBars([comparedRow('down1', 2, 1), comparedRow('up1', 1, 2)], false)

  /** Where the plot draws: a slot of 100 pixels, the plot's middle at 300. */
  const GEOMETRY: PlotGeometry = {
    area: { left: 0, top: 0, width: 600, height: 100 },
    x: (value) => 50 + 100 * value,
    y: (value) => 50 - 10 * value,
    yAxes: new Map(),
  }

  /** Render the chart of ROWS and `shadows`, returning its stores and how to change the shadows. */
  function renderChart(shadows: ShadowLine[]) {
    const emphasis = new ValueStore<string | null>(null)
    const hovered = new ValueStore<string | null>(null)
    const props = { rows: ROWS, revision: 'r', emphasis, hovered, details: () => 'details' }
    const { rerender } = render(<CompareChart {...props} exact={false} shadows={shadows} />)
    act(() => chart().onDraw?.(GEOMETRY))
    const update = (next: ShadowLine[]) =>
      rerender(<CompareChart {...props} exact={false} shadows={next} />)
    return { emphasis, hovered, update }
  }

  const xOf = (trace: number) => (chart().data[trace] as PlotData).x

  it('leaves the slots the bars lack empty between their changes below and above 0%', () => {
    renderChart([
      { label: 'long', points: LONG },
      { label: 'none', points: [] },
      { label: 'loading', points: undefined },
    ])
    expect(xOf(0)).toEqual([0, 1, 4, 5])
    expect(xOf(1)).toEqual([0, 1, 2, 3, 4, 5])
    expect(chart().data).toHaveLength(2)
    expect(chart().layout.xaxis?.autorangeoptions).toEqual({ clipmin: -0.5, clipmax: 5.5 })
  })

  it("leaves those of a shorter line empty, and none of the bars' for lines plotting none", () => {
    renderChart([
      { label: 'short', points: SHORT },
      { label: 'none', points: [] },
      { label: 'loading', points: undefined },
    ])
    expect(xOf(0)).toEqual([0, 1, 2, 3])
    expect(xOf(1)).toEqual([0, 3])
  })

  it('hovers, outlines and opens the details of a bar after the empty slots at its position', () => {
    const { hovered, emphasis } = renderChart([{ label: 'long', points: LONG }])

    act(() => chart().onHover?.(eventOn(2)))
    expect(hovered.get()).toBe('up1')

    act(() => emphasis.set('up1'))
    // At position 4: from 405 to 495.
    expect(document.querySelector('svg rect')).toHaveAttribute('x', '405')
    expect(document.querySelector('svg rect')).toHaveAttribute('width', '90')

    act(() => void chart().onClick?.(eventOn(2)))
    const opened = screen.getByRole('dialog', { name: 'up1' })
    // Left of the bar, which starts at 405, in the right half of the plot.
    expect(opened).toHaveStyle({ left: '405px' })
  })

  it('moves the details open with their bar when a longer line arrives', () => {
    const { update } = renderChart([{ label: 'loading', points: undefined }])
    act(() => void chart().onClick?.(eventOn(2)))
    const opened = screen.getByRole('dialog', { name: 'up1' })
    // At position 2, left of the middle: from its right edge, at 295.
    expect(opened).toHaveStyle({ left: '295px' })

    update([{ label: 'long', points: LONG }])
    expect(opened).toHaveStyle({ left: '405px' })
  })
})

describe('the off-scale bars (CP3)', () => {
  /**
   * A test gone to 0, one halved, one unchanged, and one from 0, in that order on the chart, in an
   * exact comparison, without which the last would not be drawn.
   */
  const ROWS = [
    comparedRow('new', 0, 5, 'regressed', { kind: 'exact' }),
    comparedRow('same', 3, 3, 'unchanged', { kind: 'exact' }),
    comparedRow('down', 2, 1),
    comparedRow('gone', 5, 0),
  ]

  /** Where the plot draws: a slot of 100 pixels, 0% at 50 pixels from the top. */
  const GEOMETRY: PlotGeometry = {
    area: { left: 0, top: 0, width: 400, height: 100 },
    x: (value) => 50 + 100 * value,
    y: (value) => 50 - 10 * value,
    yAxes: new Map(),
  }

  function renderChart(shadows: ShadowLine[] = [], rows = ROWS) {
    const emphasis = new ValueStore<string | null>(null)
    const hovered = new ValueStore<string | null>(null)
    const props = { rows, revision: 'r', emphasis, hovered, details: () => 'details' }
    render(<CompareChart {...props} exact shadows={shadows} />)
    act(() => chart().onDraw?.(GEOMETRY))
    return { emphasis }
  }

  const yOf = (trace: number) => (chart().data[trace] as PlotData).y as number[]

  it("draws them, and a shadow's, at a height beyond every finite one, ticks only within", () => {
    // The shadow's largest change, to a quarter, is larger than the bars'.
    const line = chartBars([comparedRow('down', 4, 1), comparedRow('same', 0, 3)], true)
    renderChart([{ label: 'shadow', points: line }])

    const [gone, down, same, up] = yOf(0)
    expect([down, same]).toEqual([-1, 0])
    expect(gone).toBeLessThan(-2)
    expect(up).toBe(-gone)
    expect(yOf(1)).toEqual([-2, up])
    expect(chart().layout.annotations?.map((annotation) => annotation.text)).toEqual([
      'from 0',
      'to 0',
    ])
    const ticks = chart().layout.yaxis?.tickvals as number[]
    expect(Math.max(...ticks.map(Math.abs))).toBeLessThanOrEqual(2)
  })

  it('labels the scale a bar from 0 crosses, though every finite change is a loss', () => {
    renderChart([], [comparedRow('down', 2, 1), comparedRow('new', 0, 5, 'regressed')])

    const ticks = chart().layout.yaxis?.ticktext as string[]
    expect(ticks).toContain('-50%')
    expect(ticks).toContain('+100%')
    expect(Math.max(...(chart().layout.yaxis?.tickvals as number[]))).toBeLessThanOrEqual(1)
  })

  it('outlines an off-scale bar to its height, and a bar of height 0 as a flat box (CP5)', () => {
    const { emphasis } = renderChart()
    const outline = () => document.querySelector('svg rect')
    const [height] = yOf(0).map((y) => -y)

    // gone, first: from 0% down to the off-scale height.
    act(() => emphasis.set('gone'))
    expect(outline()).toHaveAttribute('x', '5')
    expect(outline()).toHaveAttribute('y', '50')
    expect(Number(outline()?.getAttribute('height'))).toBeCloseTo(10 * height)

    // same, third, has no height of its own.
    act(() => emphasis.set('same'))
    expect(outline()).toHaveAttribute('x', '205')
    expect(outline()).toHaveAttribute('y', '49')
    expect(outline()).toHaveAttribute('height', '2')
  })

  it('opens the details of an off-scale bar clicked', () => {
    renderChart()
    act(() => void chart().onClick?.(eventOn(3)))
    expect(screen.getByRole('dialog', { name: 'new' })).toHaveTextContent('details')
  })
})
