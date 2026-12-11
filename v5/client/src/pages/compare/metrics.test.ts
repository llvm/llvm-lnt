import { describe, expect, it } from 'vitest'
import type { Suite, SuiteSchema } from '../../api/suites'
import { BARE_SUITE, metric } from '../../test/fixtures'
import { comparedExactly, offeredMetrics } from './metrics'

const suite = (name: string, metrics: SuiteSchema['metrics']): Suite => ({
  ...BARE_SUITE,
  name,
  metrics,
})

const names = (a?: Suite, b?: Suite) => offeredMetrics(a, b).map((entry) => entry.name)

describe('offeredMetrics', () => {
  it('offers nothing without a suite', () => {
    expect(names()).toEqual([])
  })

  it('offers the numeric metrics of the one suite given, whichever side it is on', () => {
    const only = suite('one', [
      metric('time'),
      metric('size', { type: 'integer' }),
      metric('note', { type: 'text' }),
      metric('when', { type: 'datetime' }),
    ])
    expect(names(only)).toEqual(['time', 'size'])
    expect(names(undefined, only)).toEqual(['time', 'size'])
  })

  it('offers those both suites declare alike, labelled as the first labels them', () => {
    const a = suite('a', [
      metric('time', { unit: 'seconds', display_name: 'Time' }),
      metric('size', { type: 'integer' }),
      metric('score', { bigger_is_better: true }),
      metric('memory', { unit: 'bytes' }),
      metric('alone'),
    ])
    const b = suite('b', [
      metric('time', { unit: 'seconds', display_name: 'Duration' }),
      metric('size', { type: 'real' }),
      metric('score'),
      metric('memory', { unit: 'kilobytes' }),
      metric('extra'),
    ])
    expect(offeredMetrics(a, b)).toEqual([a.metrics[0], a.metrics[1]])
    expect(offeredMetrics(b, a)).toEqual([b.metrics[0], b.metrics[1]])
  })

  it('offers a metric whether or not both suites mark it deterministic', () => {
    const a = suite('a', [metric('size', { deterministic: true }), metric('time')])
    const b = suite('b', [metric('size'), metric('time')])
    expect(names(a, b)).toEqual(['size', 'time'])
  })

  it('offers no metric the second suite declares as non-numeric', () => {
    const a = suite('a', [metric('value')])
    const b = suite('b', [metric('value', { type: 'text' })])
    expect(names(a, b)).toEqual([])
  })

  it('matches an unset unit only with an unset one', () => {
    const a = suite('a', [metric('time')])
    const b = suite('b', [metric('time', { unit: 'seconds' })])
    expect(names(a, b)).toEqual([])
  })
})

describe('comparedExactly', () => {
  const exact = suite('exact', [metric('size', { deterministic: true }), metric('time')])
  const varying = suite('varying', [metric('size'), metric('time')])

  it('compares exactly a metric that both suites mark deterministic', () => {
    expect(comparedExactly('size', exact, exact)).toBe(true)
    expect(comparedExactly('time', exact, exact)).toBe(false)
    expect(comparedExactly(undefined, exact, exact)).toBe(false)
    expect(comparedExactly('size', exact, undefined)).toBe(false)
  })

  it('compares from intervals a metric that only one side marks deterministic', () => {
    expect(comparedExactly('size', exact, varying)).toBe(false)
    expect(comparedExactly('size', varying, exact)).toBe(false)
  })
})
