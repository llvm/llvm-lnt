import { describe, expect, it } from 'vitest'
import type { Measurement } from '../../api/series'
import { combineRuns, identitiesOf, pointsOf, runValues, type Point } from './points'

const POSITIONS = new Map([
  ['c1', 0],
  ['c2', 1],
  ['c3', 2],
])

const MEASURED = '2026-08-25T14:22:41Z'

const m = (commit: string, run: string, value: number, measured = MEASURED): Measurement => ({
  commit,
  run,
  measured,
  value,
})

describe('pointsOf (GR1)', () => {
  it("combines each run's samples, then the runs at each commit", () => {
    const measurements = [
      // Run r1 at c1: median 2, mean 3. Run r2: 10.
      m('c1', 'r1', 1),
      m('c1', 'r1', 2),
      m('c1', 'r1', 6),
      m('c1', 'r2', 10),
    ]

    expect(pointsOf(measurements, POSITIONS, 'median', 'min')).toEqual([
      { commit: 'c1', position: 0, value: 2, runs: 2 },
    ])
    expect(pointsOf(measurements, POSITIONS, 'mean', 'max')).toEqual([
      { commit: 'c1', position: 0, value: 10, runs: 2 },
    ])
    expect(pointsOf(measurements, POSITIONS, 'mean', 'median')[0].value).toBe(6.5)
  })

  it('orders the points along the x-axis, whatever order the measurements came in', () => {
    const points = pointsOf([m('c3', 'a', 3), m('c1', 'b', 1)], POSITIONS, 'median', 'median')
    expect(points.map((point) => point.commit)).toEqual(['c1', 'c3'])
  })

  it('leaves out the commits that are not on the x-axis (GR3)', () => {
    const measurements = [m('c2', 'a', 2), m('unordered', 'b', 1)]
    const points = pointsOf(measurements, POSITIONS, 'median', 'median')
    expect(points.map((point) => point.commit)).toEqual(['c2'])
  })
})

describe('runValues (GR1)', () => {
  it("combines each run's samples, keeping when the run was measured", () => {
    const later = '2026-08-26T00:00:00Z'
    const measurements = [m('c1', 'r1', 1), m('c1', 'r2', 10, later), m('c1', 'r1', 5)]

    const runs = runValues(measurements, 'max')

    expect(runs).toEqual([
      { run: 'r1', measured: MEASURED, value: 5 },
      { run: 'r2', measured: later, value: 10 },
    ])
    expect(combineRuns(runs, 'mean')).toBe(7.5)
  })
})

describe('identitiesOf', () => {
  const pointsAt = (...commits: string[]): Point[] =>
    commits.map((commit, position) => ({ commit, position, value: 1, runs: 1 }))

  it('flips the shade at each change of value, back included', () => {
    const values = new Map([
      ['c1', 'aa'],
      ['c2', 'aa'],
      ['c3', 'bb'],
      ['c4', 'aa'],
    ])

    expect(identitiesOf(pointsAt('c1', 'c2', 'c3', 'c4'), values)).toEqual([
      { value: 'aa', shaded: false, changed: false },
      { value: 'aa', shaded: false, changed: false },
      { value: 'bb', shaded: true, changed: true },
      { value: 'aa', shaded: false, changed: true },
    ])
  })

  it('keeps the shade across a point without a value, and compares past it', () => {
    const values = new Map([
      ['c2', 'aa'],
      ['c4', 'aa'],
      ['c5', 'bb'],
      ['c7', 'bb'],
    ])

    expect(identitiesOf(pointsAt('c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'), values)).toEqual([
      { value: undefined, shaded: false, changed: false },
      { value: 'aa', shaded: false, changed: false },
      { value: undefined, shaded: false, changed: false },
      { value: 'aa', shaded: false, changed: false },
      { value: 'bb', shaded: true, changed: true },
      { value: undefined, shaded: true, changed: false },
      { value: 'bb', shaded: true, changed: false },
    ])
  })
})
