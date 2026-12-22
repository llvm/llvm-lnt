import { describe, expect, it } from 'vitest'
import { TRACE_COLORS, colorOfName, darkerShade, traceColor } from './chart-colors'

/** The relative luminance of a `#rrggbb` colour, as WCAG defines it. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

describe('TRACE_COLORS', () => {
  it('each stand out against the page by at least 3:1, as a graphic must', () => {
    // The page's background, --lnt-bg, is white.
    for (const color of TRACE_COLORS) {
      expect((1 + 0.05) / (luminance(color) + 0.05), color).toBeGreaterThanOrEqual(3)
    }
  })

  it('are all different, and taken again in order once all are used', () => {
    expect(new Set(TRACE_COLORS).size).toBe(TRACE_COLORS.length)
    expect(traceColor(TRACE_COLORS.length + 1)).toBe(TRACE_COLORS[1])
  })
})

describe('colorOfName', () => {
  it('gives a name the same colour every time, whatever else is drawn', () => {
    expect(colorOfName('BM_find/1024')).toBe(colorOfName('BM_find/1024'))
    expect(TRACE_COLORS).toContain(colorOfName('BM_find/1024'))
  })

  it('spreads names over every colour', () => {
    const names = Array.from({ length: 200 }, (_, i) => `BM_test/${i}`)
    expect(new Set(names.map(colorOfName)).size).toBe(TRACE_COLORS.length)
  })
})

describe('darkerShade', () => {
  it('halves each channel, keeping the hue', () => {
    expect(darkerShade('#1f77b4')).toBe('#103c5a')
    expect(darkerShade('#ffffff')).toBe('#808080')
    expect(darkerShade('#000000')).toBe('#000000')
  })

  it('tells every trace colour apart from its shade', () => {
    for (const color of TRACE_COLORS) expect(darkerShade(color)).not.toBe(color)
  })
})
