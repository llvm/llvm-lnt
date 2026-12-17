/** Reading the Plotly charts of the web UI (see client/src/components/chart.tsx). */

import type { Locator, Page } from '@playwright/test'

/**
 * The parts of a Plotly plot that place its points on the page, and the ranges of its axes. They
 * are Plotly internals, but the only way to find where a given point is drawn: the SVG holds each
 * trace as one path, without its points, and a hover label only shows once the pointer is within a
 * few pixels of one.
 */
export interface PlotDiv extends HTMLElement {
  _fullLayout: {
    xaxis: PlotAxis
    yaxis: PlotAxis
  } & Record<string, PlotAxis | undefined>
  _fullData: { name: string; x: (number | string)[]; y: number[]; yaxis: string }[]
}

interface PlotAxis {
  /** Where a value of the axis is drawn, from the start of the axis. */
  d2p(value: number | string): number
  /** Where the axis starts, in the plot, and how long it is. */
  _offset: number
  _length: number
  range: number[]
  autorange: boolean
}

/**
 * Where point `index` of a trace of the chart in `scope` -- the `trace`th, or the one named
 * `trace` -- is drawn, relative to the plot rather than to the page, so that acting there through
 * the plot's locator finds the point wherever the plot is, as content above it loads. Or at `share`
 * of its value, such as half way up a bar from 0.
 */
export function pointOf(scope: Page | Locator, trace: number | string, index: number, share = 1) {
  return plotOf(scope).evaluate(
    (element, [trace, index, share]) => {
      const { _fullLayout: layout, _fullData: drawn } = element as PlotDiv
      const data = typeof trace === 'number' ? drawn[trace] : drawn.find((d) => d.name === trace)
      if (data === undefined) throw new Error(`No trace ${trace}`)
      // A y-axis of its own, such as one of the Graph's panels, as `yaxis3` names `y3`.
      const yaxis = layout[`yaxis${data.yaxis.slice(1)}`] ?? layout.yaxis
      return {
        x: layout.xaxis._offset + layout.xaxis.d2p(data.x[index]),
        y: yaxis._offset + yaxis.d2p(data.y[index] * share),
      }
    },
    [trace, index, share] as const,
  )
}

/** The plot of the chart in `scope`, once Plotly has drawn it. */
export function plotOf(scope: Page | Locator): Locator {
  return scope.locator('.js-plotly-plot')
}

/** The lines the chart in `scope` draws, one per trace. */
export function tracesOf(scope: Page | Locator): Locator {
  return scope.locator('.scatterlayer .trace')
}

/**
 * Zoom the x-axis of the chart on `page` in around `position` of its plot (as `pointOf` gives it),
 * by dragging across 120 pixels -- or its y-axis there, by dragging down rather than across.
 */
export async function zoomAround(
  page: Page,
  { x, y }: { x: number; y: number },
  axis: 'x' | 'y' = 'x',
) {
  // The mouse acts where the page shows the plot, which must be on screen.
  await plotOf(page).scrollIntoViewIfNeeded()
  const plot = (await plotOf(page).boundingBox())!
  const [dx, dy] = axis === 'x' ? [60, 0] : [0, 60]
  await page.mouse.move(plot.x + x - dx, plot.y + y - dy)
  await page.mouse.down()
  await page.mouse.move(plot.x + x + dx, plot.y + y + dy, { steps: 5 })
  await page.mouse.up()
}
