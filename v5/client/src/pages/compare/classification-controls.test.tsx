import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { mockApi } from '../../test/mock-api'
import { server } from '../../test/server'
import { currentUrl, gate, query, renderPage } from '../../test/page'
import { pickOption } from '../../test/select'
import { SEARCH_DELAY_MS } from '../../components/suggestions'
import { SUITE, metric, uuidOf } from '../../test/fixtures'
import { statisticsOver } from './columns'
import {
  CHANGES,
  CLASSIFIED,
  COMPARED,
  EXACT,
  WITH_ZERO,
  INDEPENDENT,
  comparison,
  listedTests,
  mockWorld,
  runBox,
  showBox,
  statusShown,
  type World,
} from './compare-world'

// The page renders its chart, which Plotly cannot draw in jsdom (see test/chart.tsx).
vi.mock('../../components/chart', () => import('../../test/chart'))

/** The summary bar's text, a category per item. */
const summary = () =>
  within(screen.getByRole('list', { name: 'Summary' }))
    .getAllByRole('listitem')
    .map((item) => item.textContent)

/** Each status in `rows`, the comparison's, by test, the geomean's included. */
const statusesOf = (rows: string[]) =>
  Object.fromEntries(rows.map((row) => [row.split(' | ')[0], row.split(' | ').at(-1)]))

/** The tooltip of `test`'s status. */
const statusTitle = (test: string) =>
  within(screen.getByRole('row', { name: new RegExp(`^Show ${test} `) }))
    .getByText(/^(Improved|Regressed|Unchanged|Inconclusive)$/)
    .getAttribute('title')

describe('the classification (CP1, CP2)', () => {
  it("classifies each test from the confidence interval of its runs' values", async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)

    expect(await comparison()).toEqual([
      'Geomean | 20.59 | 23.22 | 2.627 | +12.76% | 1.1276 | Regressed',
      'neg | 0.5 | 1 | 0.5 | +100.00% | 2.0000 | Inconclusive',
      'up | 101 | 151 | 50 | +49.50% | 1.4950 | Regressed',
      'wild | 150 | 205 | 55 | +36.67% | 1.3667 | Inconclusive',
      'one | 10 | 10.05 | 0.05 | +0.50% | 1.0050 | Inconclusive',
      'flat | 100.1 | 100.2 | 0.1 | +0.10% | 1.0010 | Unchanged',
      'down | 10.05 | 5.025 | -5.025 | -50.00% | 0.5000 | Improved',
      'only | 1 | N/A | N/A | N/A | N/A | N/A',
    ])
  })

  it("classifies the geomean's Ratio against the margin", async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&margin=20`)

    // +12.76%, within 20%, though up and down are well beyond it.
    expect((await comparison())[0]).toBe(
      'Geomean | 20.59 | 23.22 | 2.627 | +12.76% | 1.1276 | Unchanged',
    )
  })

  it('classifies a change by whether bigger is better', async () => {
    const biggerIsBetter = { ...SUITE.metrics[0], bigger_is_better: true }
    mockWorld({ ...CLASSIFIED, suites: [{ ...SUITE, metrics: [biggerIsBetter] }] })
    renderPage(COMPARED)

    expect(await statusShown('up')).toBe('Improved')
    expect(await statusShown('down')).toBe('Regressed')
    expect(await statusShown('flat')).toBe('Unchanged')
  })

  it('swaps improved and regressed with the sides', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    expect(await statusShown('up')).toBe('Regressed')

    await userEvent.setup().click(screen.getByRole('button', { name: 'Swap sides' }))

    await waitFor(async () => expect(await statusShown('up')).toBe('Improved'))
    expect(await statusShown('down')).toBe('Regressed')
    expect(await statusShown('flat')).toBe('Unchanged')
    expect(statusTitle('up')).toBe('90% CI is [-35.64%, -30.49%]: over the 5% margin')
  })

  it('says on hover what the status says of the change, or why it has no interval', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    await comparison()

    expect(statusTitle('up')).toBe('90% CI is [+43.86%, +55.38%]: over the 5% margin')
    expect(statusTitle('flat')).toMatch(/^90% CI is \[.*\]: under the 5% margin$/)
    expect(statusTitle('wild')).toMatch(/^90% CI is \[.*\]: may or may not exceed the 5% margin$/)
    expect(statusTitle('one')).toBe(
      'Only 1 run on side A: a CI needs at least 2 runs on each side',
    )
    // From its runs' values themselves, one of which is negative, around side A's mean of 0.5.
    expect(statusTitle('neg')).toBe(
      '90% CI of the difference is [-8.971, +9.971]: may or may not exceed the 5% margin',
    )
    // Neither the geomean's nor an N/A one says anything.
    expect(screen.getAllByText(/^(Regressed|N\/A)$/, { selector: '[title]' })).toHaveLength(1)
  })

  it('classifies a test with runs of 0 from the interval of its difference', async () => {
    mockWorld(WITH_ZERO)
    renderPage(`${COMPARED}&run_agg=min&margin=500`)

    expect(statusesOf((await comparison()).slice(1))).toEqual({
      appeared: 'Regressed',
      gone: 'Improved',
      zero: 'Unchanged',
      spike: 'Inconclusive',
      stray: 'Regressed',
    })
    // With 1 degree of freedom, t at 90% is 6.3138.
    expect(statusTitle('appeared')).toBe(
      '90% CI of the difference is [+4.469, +5.731]: a change from 0 exceeds any margin',
    )
    // Against the margin from side A's mean, 3.05: down to ÷6, -83.33%, which -100% is beyond.
    expect(statusTitle('gone')).toBe(
      '90% CI of the difference is [-3.366, -2.734]: over the 500% margin',
    )
    expect(statusTitle('zero')).toBe('90% CI of the difference is [0, 0]: no change')
    // 0 to 0 as shown, but not every run of side B is 0.
    expect(statusTitle('spike')).toBe(
      '90% CI of the difference is [-7.971, +10.97]: may or may not be a change',
    )
    // A value of 0, from a side whose runs are not all 0, against the margin from their mean, 2.
    expect(statusTitle('stray')).toMatch(
      /^90% CI of the difference is \[\+[\d.]+, \+[\d.]+\]: over the 500% margin$/,
    )
  })

  it('classifies every test as inconclusive with a single run on a side', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)

    expect(await statusShown('d')).toBe('Inconclusive')
    expect(statusTitle('d')).toBe('Only 1 run on side B: a CI needs at least 2 runs on each side')
  })

  it('reclassifies the tests as the margin is typed, once typing pauses', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()
    const margin = screen.getByRole('textbox', { name: 'Margin' })
    expect(margin).toHaveValue('5')

    await user.clear(margin)
    await user.type(margin, '60')
    // Not yet: neither 6 on the way, nor 60.
    expect(query().margin).toBeUndefined()
    await waitFor(() => expect(query().margin).toEqual(['60']))
    await waitFor(async () => expect(await statusShown('up')).toBe('Unchanged'))
    expect(await statusShown('down')).toBe('Improved')
  })

  it('keeps the last valid margin while the text is not one, an empty one included', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&margin=0`)
    await comparison()
    const user = userEvent.setup()
    const margin = screen.getByRole('textbox', { name: 'Margin' })

    for (const text of ['-1', 'abc', '']) {
      await user.clear(margin)
      if (text !== '') await user.type(margin, text)
      expect(margin).toHaveAttribute('aria-invalid', 'true')
    }
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS + 100))
    expect(query().margin).toEqual(['0'])
    // With a margin of 0, only an exact equality is unchanged.
    expect(await statusShown('flat')).toBe('Inconclusive')
  })

  it('reclassifies the tests at the confidence picked', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&margin=40`)
    expect(await statusShown('up')).toBe('Regressed')
    // Explained on hover over its label, and to assistive technology.
    expect(screen.getByText('Confidence')).toHaveAttribute(
      'title',
      expect.stringMatching(/^The confidence level/),
    )
    expect(screen.getByRole('button', { name: /Confidence/ })).toHaveAccessibleDescription(
      /^The confidence level of the interval/,
    )

    await pickOption('Confidence', '99%')

    await waitFor(() => expect(query().confidence).toEqual(['99']))
    await waitFor(async () => expect(await statusShown('up')).toBe('Inconclusive'))
    expect(statusTitle('up')).toMatch(/^99% CI is \[.*\]: may or may not exceed the 40% margin$/)
  })

  it('falls back on the default margin and confidence for values it does not accept', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&margin=-1&confidence=85`)
    await comparison()

    await waitFor(() => expect(query().margin).toBeUndefined())
    expect(query().confidence).toBeUndefined()
    expect(screen.getByRole('textbox', { name: 'Margin' })).toHaveValue('5')
    expect(statusTitle('up')).toMatch(/^90% CI is \[.*\]: over the 5% margin$/)
  })

  it("loads a link with the old noise settings, ignoring them and leaving them as they are", async () => {
    mockWorld(CLASSIFIED)
    const old = '&noise_pct=50&noise_pval=0.01&noise_floor=1000&hide_noise=true'
    renderPage(`${COMPARED}${old}`)

    expect(await listedTests()).toEqual(['neg', 'up', 'wild', 'one', 'flat', 'down', 'only'])
    expect(await statusShown('flat')).toBe('Unchanged')
    expect(currentUrl()).toContain(old)
  })
})

describe('the replicates (CP2 "Replicates")', () => {
  /** INDEPENDENT with only run 3 selected on side B: a run on each side, both independent. */
  const ONE_EACH = `${COMPARED}&runs_b=${uuidOf('3')}`

  it('takes the interval of the difference from the samples too, when a side has only zeros', async () => {
    const samples = INDEPENDENT.samples!
    mockWorld({
      ...INDEPENDENT,
      samples: {
        ...samples,
        '1': [...samples['1'], ['appeared', 0], ['appeared', 0], ['appeared', 0]],
        '3': [...samples['3'], ['appeared', 5], ['appeared', 5.2], ['appeared', 4.8]],
      },
    })
    renderPage(ONE_EACH)

    expect(await statusShown('appeared')).toBe('Regressed')
    expect(statusTitle('appeared')).toMatch(
      /^90% CI of the difference is \[\+[\d.]+, \+[\d.]+\] from samples: a change from 0 exceeds any margin$/,
    )
  })

  it('classifies from the samples, with a run on each side, when every one declares them', async () => {
    mockWorld(INDEPENDENT)
    renderPage(ONE_EACH)

    // The values still come from the sample aggregation, the median by default.
    expect((await comparison()).find((row) => row.startsWith('up '))).toBe(
      'up | 100 | 150 | 50 | +50.00% | 1.5000 | Regressed',
    )
    expect(await statusShown('down')).toBe('Improved')
    expect(await statusShown('flat')).toBe('Unchanged')
    expect(statusTitle('up')).toMatch(/^90% CI is \[.*\] from samples: over the 5% margin$/)
    expect(statusTitle('one')).toBe(
      'Only 1 sample on side A: a CI needs at least 2 samples on each side',
    )
    expect(statusTitle('neg')).toBe(
      '90% CI of the difference is [-8.971, +9.971] from samples: may or may not exceed the 5% margin',
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Columns' }))
    expect(
      within(screen.getByRole('menu')).getByRole('group', {
        name: statisticsOver(false, 'samples'),
      }),
    ).toBeInTheDocument()
  })

  it('takes no part of the sample aggregation in an interval from the samples', async () => {
    mockWorld(INDEPENDENT)
    renderPage(ONE_EACH)
    const rowOf = async (test: string) =>
      (await comparison()).find((row) => row.startsWith(`${test} `))
    expect(await rowOf('up')).toBe('up | 100 | 150 | 50 | +50.00% | 1.5000 | Regressed')
    const titles = ['up', 'down', 'flat'].map(statusTitle)

    await pickOption('Sample aggregation', 'min')

    await waitFor(async () =>
      expect(await rowOf('up')).toBe('up | 99 | 149 | 50 | +50.51% | 1.5051 | Regressed'),
    )
    expect(await statusShown('down')).toBe('Improved')
    expect(await statusShown('flat')).toBe('Unchanged')
    expect(['up', 'down', 'flat'].map(statusTitle)).toEqual(titles)
  })

  it("compares the runs' values while not every selected run declares them, saying so", async () => {
    mockWorld(INDEPENDENT)
    renderPage(COMPARED)

    expect(await statusShown('up')).toBe('Inconclusive')
    expect(statusTitle('up')).toBe(
      'Only 1 run on side A: a CI needs at least 2 runs on each side, since not every selected ' +
        'run declares its samples independent',
    )
  })

  it('enables P-value at most with a run on each side, until a run does not declare them', async () => {
    mockWorld(INDEPENDENT)
    renderPage(`${ONE_EACH}&max_pvalue=0.05`)

    // one and neg have no p-value, and flat's is above 0.05.
    expect(await listedTests()).toEqual(['up', 'down'])
    await userEvent.setup().click(runBox('5', 'B'))

    await waitFor(async () => expect(await listedTests()).toHaveLength(5))
    await userEvent.setup().click(screen.getByRole('button', { name: /^Filters/ }))
    const filter = screen.getByRole('checkbox', { name: 'P-value at most' })
    expect(filter).toBeDisabled()
    expect(filter).toHaveAccessibleDescription(
      /^Disabled: .* on each side, since not every selected run declares its samples independent\./,
    )
  })

  it("disables P-value at most until both sides list a selected run, whatever one side's declare", async () => {
    const held = gate()
    mockWorld(INDEPENDENT)
    // Side B's runs are listed only once released, while side A's, all independent, already are.
    server.use(
      mockApi('get', '/api/projects/{project}/suites/{suite}/runs', async ({ request }) => {
        if (new URL(request.url).searchParams.get('commit') === 'c2') await held.promise
      }),
    )
    renderPage(`${ONE_EACH}&max_pvalue=0.05`)
    const user = userEvent.setup()
    const filter = async () => {
      await user.click(screen.getByRole('button', { name: /^Filters/ }))
      return screen.getByRole('checkbox', { name: 'P-value at most' })
    }
    const reason = /^Disabled: a p-value needs at least 2 selected runs on each side\. Leaves/

    await waitFor(() => expect(runBox('1', 'A')).toBeChecked())
    expect(await filter()).toHaveAccessibleDescription(reason)
    await user.keyboard('{Escape}')

    held.open()
    expect(await listedTests()).toEqual(['up', 'down'])
    // With no run selected on side B, nothing is known of its runs either.
    await user.click(runBox('3', 'B'))
    expect(await filter()).toHaveAccessibleDescription(reason)
  })
})

describe('Hide unchanged and Hide inconclusive (CP1)', () => {
  it('hides those rows from the table, but neither from the summary bar nor the count', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: 'Hide unchanged' }))
    await waitFor(() => expect(query().hide_unchanged).toEqual(['true']))
    await waitFor(async () => expect(await listedTests()).not.toContain('flat'))
    await user.click(screen.getByRole('checkbox', { name: 'Hide inconclusive' }))
    await waitFor(() => expect(query().hide_inconclusive).toEqual(['true']))

    await waitFor(async () => expect(await listedTests()).toEqual(['up', 'down', 'only']))
    expect(screen.getByText('3 of 3 tests shown')).toBeInTheDocument()
    expect(summary()).toEqual([
      'Improved 1 (16.7%)',
      'Regressed 1 (16.7%)',
      'Unchanged 1 (16.7%)',
      'Inconclusive 3 (50%)',
      'Only in A 1',
      'Only in B 0',
    ])
  })
})

describe('the filters (CP1)', () => {
  const open = () => userEvent.setup().click(screen.getByRole('button', { name: /^Filters/ }))

  it('narrow the rows, the count and the summary bar, passing the tests that cannot be compared', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&min_delta_pct=40`)

    // Neither flat nor one changes by 40%: only those that can be compared are filtered.
    expect(await listedTests()).toEqual(['neg', 'up', 'down', 'only'])
    expect(screen.getByText('4 of 4 matching tests shown · 7 tests in total')).toBeInTheDocument()
    expect(summary()).toEqual([
      'Improved 1 (33.3%)',
      'Regressed 1 (33.3%)',
      'Unchanged 0 (0%)',
      'Inconclusive 1 (33.3%)',
      'Only in A 1',
      'Only in B 0',
    ])
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveTextContent('Filters (1)')
  })

  it('leave out the tests without a p-value from P-value at most', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&max_pvalue=1`)

    // neg has the p-value of its difference.
    expect(await listedTests()).toEqual(['neg', 'up', 'wild', 'flat', 'down', 'only'])
  })

  it('disable P-value at most while a side has fewer than 2 selected runs, keeping it', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&max_pvalue=0.05&runs_b=${uuidOf('3')}`)
    // Not applied: it would leave out every test that can be compared.
    expect(await listedTests()).toHaveLength(7)
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveTextContent(/^Filters ▾$/)
    await open()
    const filter = screen.getByRole('checkbox', { name: 'P-value at most' })
    const threshold = screen.getByRole('textbox', { name: 'P-value at most threshold' })
    for (const control of [filter, threshold]) {
      expect(control).toBeDisabled()
      expect(control).toHaveAccessibleDescription(
        /^Disabled: a p-value needs at least 2 selected runs on each side\./,
      )
    }
    expect(filter).toBeChecked()
    expect(threshold).toHaveValue('0.05')
    await userEvent.setup().keyboard('{Escape}')

    await userEvent.setup().click(runBox('5', 'B'))

    // With 2 runs on each side, it applies again: one, neg and only have no p-value.
    await waitFor(async () => expect(await listedTests()).toEqual(['up', 'down', 'only']))
    expect(query().max_pvalue).toEqual(['0.05'])
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveTextContent('Filters (1)')
  })

  it('apply Absolute at least to the larger absolute value, the threshold included', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&min_abs=151`)

    expect(await listedTests()).toEqual(['up', 'wild', 'only'])
  })

  it('leave the hidden tests as they are, and the header and a double-click alone', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&min_delta_pct=40&hide_inconclusive=true`)
    expect(await listedTests()).toEqual(['up', 'down', 'only'])
    const user = userEvent.setup()

    await user.click(screen.getByRole('checkbox', { name: 'Show all tests shown' }))
    await waitFor(() => expect(query().hidden_test).toEqual(['down', 'only', 'up']))
    await user.dblClick(screen.getByRole('cell', { name: 'up' }))
    await waitFor(() => expect(query().hidden_test).toEqual(['down', 'only']))
    expect(showBox('up')).toBeChecked()
  })

  it('enable a filter with its value, and apply a value typed once typing pauses', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()
    const close = () => user.keyboard('{Escape}')

    await open()
    await user.click(screen.getByRole('checkbox', { name: '|Delta %| at least' }))
    await waitFor(() => expect(query().min_delta_pct).toEqual(['1']))
    await close()
    await waitFor(async () => expect(await listedTests()).not.toContain('flat'))

    await open()
    const threshold = screen.getByRole('textbox', { name: '|Delta %| at least threshold' })
    await user.clear(threshold)
    await user.type(threshold, '45')
    // Once typing pauses.
    await waitFor(() => expect(query().min_delta_pct).toEqual(['45']))
    await close()
    await waitFor(async () => expect(await listedTests()).toEqual(['neg', 'up', 'down', 'only']))

    await open()
    await user.click(screen.getByRole('checkbox', { name: '|Delta %| at least' }))
    await waitFor(() => expect(query().min_delta_pct).toBeUndefined())
    await close()
    await waitFor(async () => expect(await listedTests()).toHaveLength(7))
  })

  it('apply a value typed as the panel closes, before typing pauses', async () => {
    mockWorld(CHANGES)
    renderPage(`${COMPARED}&min_delta_pct=1`)
    await comparison()
    const user = userEvent.setup()
    await open()

    const threshold = screen.getByRole('textbox', { name: '|Delta %| at least threshold' })
    await user.clear(threshold)
    await user.type(threshold, '60')
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument()
    expect(query().min_delta_pct).toEqual(['60'])
    // And the panel opens again on the value applied.
    await open()
    expect(screen.getByRole('textbox', { name: '|Delta %| at least threshold' })).toHaveValue('60')
  })

  it('apply only the value typed once typing pauses, and none once disabled meanwhile', async () => {
    mockWorld(CHANGES)
    renderPage(`${COMPARED}&min_delta_pct=1`)
    await comparison()
    const user = userEvent.setup()
    await open()
    const threshold = screen.getByRole('textbox', { name: '|Delta %| at least threshold' })

    await user.clear(threshold)
    await user.type(threshold, '60')
    // Not yet: neither 6 on the way, nor 60.
    expect(query().min_delta_pct).toEqual(['1'])
    await user.click(screen.getByRole('checkbox', { name: '|Delta %| at least' }))
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS + 100))
    expect(query().min_delta_pct).toBeUndefined()

    // Enabled again, with the value typed.
    await user.click(screen.getByRole('checkbox', { name: '|Delta %| at least' }))
    expect(query().min_delta_pct).toEqual(['60'])
  })

  it("disable a filter's value while the filter is disabled", async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()
    await open()
    const threshold = screen.getByRole('textbox', { name: '|Delta %| at least threshold' })
    const filter = screen.getByRole('checkbox', { name: '|Delta %| at least' })

    for (const name of ['|Delta %| at least', 'P-value at most', 'Absolute at least'])
      expect(screen.getByRole('textbox', { name: `${name} threshold` })).toBeDisabled()
    await user.click(filter)
    expect(threshold).toBeEnabled()
    expect(query().min_delta_pct).toEqual(['1'])

    // Disabled with text that is not a value: nothing is applied, and the text stays as it is.
    await user.clear(threshold)
    await user.type(threshold, 'abc')
    await user.click(filter)
    expect(query().min_delta_pct).toBeUndefined()
    expect(threshold).toBeDisabled()
    expect(threshold).toHaveValue('abc')
    expect(threshold).toHaveAttribute('aria-invalid', 'true')

    // Enabled again, with the last valid value.
    await user.click(filter)
    expect(threshold).toBeEnabled()
    expect(query().min_delta_pct).toEqual(['1'])
  })

  it("keep a disabled filter's value as the panel closes", async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()
    const user = userEvent.setup()
    const threshold = () => screen.getByRole('textbox', { name: '|Delta %| at least threshold' })
    const filter = () => screen.getByRole('checkbox', { name: '|Delta %| at least' })

    // Disabled before typing pauses, so that only closing the panel can keep 60.
    await open()
    await user.click(filter())
    await user.clear(threshold())
    await user.type(threshold(), '60')
    await user.click(filter())
    await user.keyboard('{Escape}')
    expect(query().min_delta_pct).toBeUndefined()

    await open()
    expect(threshold()).toBeDisabled()
    expect(threshold()).toHaveValue('60')
    await user.click(filter())
    expect(query().min_delta_pct).toEqual(['60'])
  })

  it('explain themselves, as the margin does, on hover and to assistive technology', async () => {
    mockWorld(CLASSIFIED)
    renderPage(COMPARED)
    await comparison()
    const explains = (label: string, control: HTMLElement, help: RegExp) => {
      expect(screen.getByText(label)).toHaveAttribute('title', expect.stringMatching(help))
      expect(control).toHaveAccessibleDescription(help)
    }

    const margin = screen.getByRole('textbox', { name: 'Margin' })
    explains('Margin', margin, /as a ratio: with 5%, beyond ×1\.05 or ÷1\.05/)
    await open()
    const filter = (name: string) => screen.getByRole('checkbox', { name })
    explains('|Delta %| at least', filter('|Delta %| at least'), /absolute Delta % is below this/)
    explains(
      'P-value at most',
      filter('P-value at most'),
      /or of the samples when every selected run declares them independent, is above this/,
    )
    explains('Absolute at least', filter('Absolute at least'), /both below this in absolute value/)
  })

  it('start collapsed', async () => {
    mockWorld(CHANGES)
    renderPage(COMPARED)
    await comparison()

    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    expect(screen.queryByRole('checkbox', { name: '|Delta %| at least' })).not.toBeInTheDocument()
  })

  it('keep applying the last valid value while the text is not one', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&max_pvalue=0.05`)
    await comparison()
    const user = userEvent.setup()
    await open()

    const threshold = screen.getByRole('textbox', { name: 'P-value at most threshold' })
    await user.clear(threshold)
    await user.type(threshold, '2')

    expect(threshold).toHaveAttribute('aria-invalid', 'true')
    await new Promise((resolve) => setTimeout(resolve, SEARCH_DELAY_MS + 100))
    expect(query().max_pvalue).toEqual(['0.05'])
  })

  it('leave a filter disabled when the URL gives it a value it does not accept', async () => {
    mockWorld(CLASSIFIED)
    renderPage(`${COMPARED}&max_pvalue=2&min_abs=abc&min_delta_pct=-1`)
    await comparison()

    await waitFor(() => expect(query().max_pvalue).toBeUndefined())
    expect(query().min_abs).toBeUndefined()
    expect(query().min_delta_pct).toBeUndefined()
    await open()
    const threshold = screen.getByRole('textbox', { name: 'P-value at most threshold' })
    expect(threshold).toBeDisabled()
    expect(threshold).toHaveValue('0.05')
    expect(screen.getByRole('checkbox', { name: 'P-value at most' })).toBeEnabled()
  })
})

describe('a deterministic metric (CP1, CP2 "Exact comparison")', () => {
  it('classifies each test from the sign of its Delta, zero baselines included', async () => {
    mockWorld(EXACT)
    renderPage(`${COMPARED}&margin=50`)

    const rows = await comparison()
    expect(statusesOf(rows)).toEqual({
      // Over same, up and down: 4 × 101 × 99 is below 4 × 100 × 100.
      Geomean: 'Improved',
      same: 'Unchanged',
      up: 'Regressed',
      down: 'Improved',
      appeared: 'Regressed',
      gone: 'Improved',
      zero: 'Unchanged',
      only: 'N/A',
    })
    expect(rows.find((row) => row.startsWith('appeared |'))).toBe(
      'appeared | 0 | 5 | 5 | +∞% | N/A | Regressed',
    )
    expect(statusTitle('up')).toBe('Compared exactly: the metric is deterministic')
    expect(statusTitle('appeared')).toBe('Compared exactly: the metric is deterministic')
    expect(summary()).toEqual([
      'Improved 2 (33.3%)',
      'Regressed 2 (33.3%)',
      'Unchanged 2 (33.3%)',
      'Inconclusive 0 (0%)',
      'Only in A 0',
      'Only in B 1',
    ])
  })

  it('disables what does not apply, saying why, and keeps it, in the URL too', async () => {
    mockWorld(EXACT)
    const settings = '&margin=10&confidence=95&hide_inconclusive=true&max_pvalue=0.05'
    renderPage(`${COMPARED}${settings}`)
    await comparison()

    const disabled = (control: HTMLElement, reason: RegExp) => {
      expect(control).toBeDisabled()
      expect(control).toHaveAccessibleDescription(reason)
    }
    disabled(screen.getByRole('textbox', { name: 'Margin' }), /^Disabled: .* without a margin\./)
    disabled(
      screen.getByRole('button', { name: / Confidence$/ }),
      /^Disabled: .* without confidence intervals\./,
    )
    const hide = screen.getByRole('checkbox', { name: 'Hide inconclusive' })
    disabled(hide, /^Disabled: no test of a deterministic metric is inconclusive\.$/)
    expect(hide).toBeChecked()
    expect(screen.getByRole('textbox', { name: 'Margin' })).toHaveValue('10')
    // The P-value filter does not apply, and is not counted.
    expect(screen.getByRole('button', { name: /^Filters/ })).toHaveTextContent(/^Filters ▾$/)
    await userEvent.setup().click(screen.getByRole('button', { name: /^Filters/ }))
    const filter = screen.getByRole('checkbox', { name: 'P-value at most' })
    disabled(filter, /^Disabled: .* without p-values\./)
    expect(filter).toBeChecked()
    expect(query()).toMatchObject({
      margin: ['10'],
      confidence: ['95'],
      hide_inconclusive: ['true'],
      max_pvalue: ['0.05'],
    })
  })

  it('says why the margin is disabled on hover, over text that is not a number too', async () => {
    const codeSize = metric('code_size', { display_name: 'Code Size', deterministic: true })
    mockWorld({ ...CLASSIFIED, suites: [{ ...SUITE, metrics: [...SUITE.metrics, codeSize] }] })
    renderPage(COMPARED)
    await comparison()
    const margin = screen.getByRole('textbox', { name: 'Margin' })
    await userEvent.setup().type(margin, 'abc')
    expect(margin).toHaveAttribute('title', 'A number at least 0.')

    await pickOption('Metric', 'Code Size')
    await waitFor(() => expect(margin).toBeDisabled())
    expect(margin).toHaveAttribute('title', expect.stringMatching(/^Disabled: .* without a margin\./))
  })

  it('counts a zero baseline as an infinite |Delta %|, unless nothing changed', async () => {
    mockWorld(EXACT)
    renderPage(`${COMPARED}&min_delta_pct=50`)

    expect((await listedTests()).sort()).toEqual(['appeared', 'gone', 'only'])
  })

  it("uses the CI when only one side's suite marks the metric deterministic", async () => {
    // `other` declares libcxx's metric, but not as deterministic.
    mockWorld(EXACT)
    renderPage(COMPARED.replace('suite_b=libcxx', 'suite_b=other'))

    const rows = await comparison()
    const statuses = new Set(rows.slice(1).map((row) => row.split(' | ').at(-1)))
    // With 1 run on side B, no test has an interval.
    expect([...statuses].sort()).toEqual(['Inconclusive', 'N/A'])
    expect(statusTitle('up')).toMatch(/^Only 1 run on side B/)
    expect(screen.getByRole('textbox', { name: 'Margin' })).toBeEnabled()
    expect(screen.getByRole('button', { name: / Confidence$/ })).toBeEnabled()
    expect(screen.getByRole('checkbox', { name: 'Hide inconclusive' })).toBeEnabled()
  })

  it('says only "unchanged" when the hide checkboxes leave no row', async () => {
    mockWorld(EXACT)
    renderPage(
      `${COMPARED}&test_filter=^(same|zero)$&test_filter_regex=true` +
        '&hide_unchanged=true&hide_inconclusive=true',
    )
    expect(await screen.findByText('Every matching test is unchanged.')).toBeInTheDocument()
  })
})

describe('the empty states (CP6)', () => {
  /** A comparison with only a test that can be compared, which no filter passes by default. */
  const COMPARABLE: World = { samples: { '1': [['a', 1]], '2': [['a', 1]], '3': [['a', 2]] } }
  const regex = (pattern: string) => `&test_filter=${pattern}&test_filter_regex=true`
  const CASES: [query: string, message: string, world?: World][] = [
    ['&min_abs=1000&test_filter=nothing', 'No tests match the filter.'],
    ['&min_abs=1000', 'No test passes the filters.', COMPARABLE],
    [`&min_abs=1000${regex('^(up|down)$')}`, 'No matching test passes the filters.'],
    ['&test_filter=flat&hide_unchanged=true', 'Every matching test is unchanged.'],
    ['&test_filter=wild&hide_inconclusive=true', 'Every matching test is inconclusive.'],
    [
      `${regex('^(flat|wild)$')}&hide_unchanged=true&hide_inconclusive=true`,
      'Every matching test is unchanged or inconclusive.',
    ],
  ]

  it.each(CASES)('with %s, say: %s', async (query, message, world = CLASSIFIED) => {
    mockWorld(world)
    renderPage(`${COMPARED}${query}`)
    expect(await screen.findByText(message)).toBeInTheDocument()
  })
})
