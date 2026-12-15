/**
 * The Regressions tab of the Projects page (TS5), against the seeded libcxx regressions
 * (tools/synthetic.ts).
 *
 * Other tests may add regressions to the suite, so these look for what the seed holds rather than
 * assuming that it is all there is. Those this file creates have unique titles and no indicators,
 * so that no machine or metric filter ever matches them, and are deleted by the test creating them.
 */

import type { APIRequestContext, TestInfo } from '@playwright/test'
import type { components } from '../client/src/api/schema.d.ts'
import { HARDENED, TAG, uuidFor } from '../tools/synthetic.ts'
import { adminToken, BENCHMARKS, expect, test } from './fixtures.ts'
import { clickSuggestion, pickOption, pickSuggestion, typeInto } from './select.ts'
import { column, rows, settled, table } from './tables.ts'
import { clickText, dragAcross, selectedText } from './text-selection.ts'

type RegressionDetail = components['schemas']['RegressionDetail']

/** The index of each column of the regression table that these tests read. */
const COLUMN = { uuid: 0, title: 1, state: 2, commit: 3, machines: 4 }

/** A title no other test uses. */
function uniqueTitle(testInfo: TestInfo): string {
  return `e2e ${testInfo.testId} ${Date.now()}`
}

async function deleteRegression(request: APIRequestContext, uuid: string) {
  await request.delete(`/api/projects/libcxx/suites/benchmarks/regressions/${uuid}`, {
    headers: { Authorization: `Bearer ${adminToken()}` },
  })
}

/** Delete the regressions titled `title`, whichever of a test's steps created them. */
async function deleteRegressionsTitled(request: APIRequestContext, title: string) {
  const response = await request.get('/api/projects/libcxx/suites/benchmarks/regressions', {
    params: { search: title, limit: 100 },
  })
  const { items } = (await response.json()) as components['schemas']['RegressionCursorPage']
  for (const regression of items.filter((item) => item.title === title)) {
    await deleteRegression(request, regression.uuid)
  }
}

test.describe('filtering', () => {
  test('by state', async ({ page }) => {
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
    const list = table(page, 'Regressions')
    await expect(rows(list).first()).toBeVisible()

    const chips = page.getByRole('group', { name: 'State' })
    await chips.getByRole('button', { name: 'fixed', exact: true }).click()

    await expect(page).toHaveURL('/projects/libcxx/suites/benchmarks?tab=regressions&state=fixed')
    await settled(list)
    await expect.poll(() => column(list, COLUMN.state)).toEqual(['fixed'])
    await expect(rows(list).first().locator('td').nth(COLUMN.title)).toHaveText(
      'filesystem::path construction regressed on macOS',
    )
  })

  test('by machine, picked through its combobox', async ({ page }) => {
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
    const list = table(page, 'Regressions')

    const machine = page.getByRole('combobox', { name: 'Machine' })
    await pickSuggestion(page, 'Machine', 'hardenedfast', HARDENED)

    await expect(page).toHaveURL(
      `/projects/libcxx/suites/benchmarks?tab=regressions&machine=${HARDENED}`,
    )
    await settled(list)
    await expect
      .poll(async () => new Set(await column(list, COLUMN.title)))
      .toEqual(
        new Set([
          'std::format slowdown',
          'Everything slower in hardened mode',
          'dynamic_cast_(Chain,_1_level) jumps around',
          'Hardening overhead in std::find_if',
        ]),
      )

    await page.getByRole('button', { name: 'Clear Machine' }).click()
    await expect(page).toHaveURL('/projects/libcxx/suites/benchmarks?tab=regressions')
    await expect(machine).toHaveValue('')
  })

  test('by metric, and by commit', async ({ page }) => {
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
    const list = table(page, 'Regressions')

    // Only the std::format regression has indicators on `cycles`.
    await pickOption(page, 'Metric', 'Cycles Elapsed')
    await expect(page).toHaveURL('/projects/libcxx/suites/benchmarks?tab=regressions&metric=cycles')
    await settled(list)
    await expect.poll(() => column(list, COLUMN.title)).toEqual(['std::format slowdown'])
    await expect(rows(list).first().locator('td').nth(COLUMN.commit)).toHaveText(/^r\d+$/)

    await pickOption(page, 'Metric', 'Any metric')
    await page.getByLabel('No commit set').check()
    await expect(page).toHaveURL(
      '/projects/libcxx/suites/benchmarks?tab=regressions&has_commit=false',
    )
    await settled(list)
    await expect.poll(() => column(list, COLUMN.title)).toContain('(untitled)')
    expect(new Set(await column(list, COLUMN.commit))).toEqual(new Set(['--']))
  })

  test('a deep link restores the filters', async ({ page }) => {
    await page.goto(
      `/projects/libcxx/suites/benchmarks?tab=regressions&state=confirmed&machine=${HARDENED}`,
    )

    await expect(page.getByRole('button', { name: 'confirmed', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(page.getByRole('combobox', { name: 'Machine' })).toHaveValue(HARDENED)
    await expect
      .poll(async () => new Set(await column(table(page, 'Regressions'), COLUMN.title)))
      .toEqual(new Set(['std::format slowdown', 'Everything slower in hardened mode']))
  })

  test('a deep link to a machine that does not exist drops it, without asking for it', async ({
    page,
  }) => {
    const asked: string[] = []
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/projects/libcxx/suites/benchmarks/regressions')
        asked.push(url.search)
    })
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions&machine=no-such-machine')

    await expect(page).toHaveURL('/projects/libcxx/suites/benchmarks?tab=regressions')
    await expect(rows(table(page, 'Regressions')).first()).toBeVisible()
    // The API would answer it with a 404, shown as an error until the machine is dropped.
    expect(asked.filter((search) => search.includes('no-such-machine'))).toEqual([])
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test.describe('searching', () => {
  // The seed derives its regressions' UUIDs from their names (tools/synthetic.ts).
  for (const [name, title] of [
    ['format', 'std::format slowdown'],
    ['untitled', '(untitled)'],
  ]) {
    test(`finds the ${name} regression by a prefix of its UUID`, async ({ page }) => {
      const uuid = uuidFor(`libcxx/regression/${name}`)
      const prefix = uuid.slice(0, 8)
      await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
      const list = table(page, 'Regressions')
      await expect(rows(list).first()).toBeVisible()

      await page
        .getByRole('searchbox', { name: 'Search regressions by title or UUID prefix' })
        .fill(prefix)

      await expect(page).toHaveURL(
        `/projects/libcxx/suites/benchmarks?tab=regressions&search=${prefix}`,
      )
      await settled(list)
      await expect.poll(() => column(list, COLUMN.title)).toContain(title)
      const row = rows(list).filter({ hasText: title }).first()
      await expect(row.locator('td').nth(COLUMN.uuid)).toHaveText(`${prefix}…`)
      await row.locator('td').nth(COLUMN.title).click()
      await expect(page).toHaveURL(`/projects/libcxx/suites/benchmarks/regressions/${uuid}`)
    })
  }

  test('finds a regression by the UUID prefix its row shows', async ({ page }) => {
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
    const list = table(page, 'Regressions')
    // A seeded row, rather than the newest, which may be one that another test is about to delete.
    const row = rows(list).filter({ hasText: 'std::format slowdown' })
    const link = row.locator('td').nth(COLUMN.uuid).getByRole('link')
    // Read at once, so that all three come from the same row.
    const { shown, uuid, href } = await link.evaluate((a) => ({
      shown: a.textContent!,
      uuid: a.getAttribute('title')!,
      href: a.getAttribute('href'),
    }))
    expect(shown).toMatch(/^[0-9a-f]{8}…$/)
    expect(uuid.startsWith(shown.replace('…', ''))).toBe(true)
    expect(href).toBe(`/projects/libcxx/suites/benchmarks/regressions/${uuid}`)

    await page
      .getByRole('searchbox', { name: 'Search regressions by title or UUID prefix' })
      .fill(shown.replace('…', ''))

    await settled(list)
    await expect.poll(() => column(list, COLUMN.uuid)).toContain(shown)
    await list.getByRole('link', { name: shown, exact: true }).click()
    await expect(page).toHaveURL(`/projects/libcxx/suites/benchmarks/regressions/${uuid}`)
  })
})

test('a click on a row opens the regression', async ({ page }) => {
  await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions&state=fixed')
  const row = rows(table(page, 'Regressions')).first()
  await expect(row).toContainText('filesystem::path')

  await row.locator('td').nth(COLUMN.machines).click()

  await expect(page).toHaveURL(
    /^.*\/projects\/libcxx\/suites\/benchmarks\/regressions\/[0-9a-f-]{36}$/,
  )
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /^Regression: .*filesystem::path/,
  )
})

test("selects a row's text without opening the regression, which a click on the text does (AR10, TS5)", async ({
  page,
}) => {
  await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions&state=fixed')
  const row = rows(table(page, 'Regressions')).first()
  await expect(row).toContainText('filesystem::path')
  const state = row.locator('td').nth(COLUMN.state)

  await dragAcross(state)
  expect(await selectedText(page)).toBe('fixed')
  await expect(page).toHaveURL('/projects/libcxx/suites/benchmarks?tab=regressions&state=fixed')

  await clickText(state)
  await expect(page).toHaveURL(
    /^.*\/projects\/libcxx\/suites\/benchmarks\/regressions\/[0-9a-f-]{36}$/,
  )
})

test('creating and deleting are disabled without a token', async ({ page }) => {
  await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
  await expect(rows(table(page, 'Regressions')).first()).toBeVisible()

  const create = page.getByRole('button', { name: 'New Regression' })
  await expect(create).toBeDisabled()
  await expect(create).toHaveAttribute('title', /'triage' scope/)
  const firstRow = rows(table(page, 'Regressions')).first()
  await expect(firstRow.getByRole('button', { name: /Delete/ })).toBeDisabled()
})

test('a token restricted to a suite allows triage there only', async ({ page, signIn }) => {
  await signIn(page, 'triage', [BENCHMARKS])
  await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
  await expect(page.getByRole('button', { name: 'New Regression' })).toBeEnabled()
  const firstRow = rows(table(page, 'Regressions')).first()
  await expect(firstRow.getByRole('button', { name: /Delete/ })).toBeEnabled()

  await page.goto('/projects/llvm/suites/nts?tab=regressions')
  const create = page.getByRole('button', { name: 'New Regression' })
  await expect(create).toHaveAttribute(
    'title',
    // Naming the suites by their full labels (AR22).
    "Needs an API token with the 'triage' scope in suite 'LLVM › nts'. The token in Settings has " +
      "the 'triage' scope, covering only 'libc++ › Microbenchmarks'.",
  )
  await expect(create).toBeDisabled()
})

test('creates a regression with a commit picked through the picker', async ({
  page,
  request,
  signIn,
}, testInfo) => {
  await signIn(page, 'triage')
  const title = uniqueTitle(testInfo)
  try {
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')

    const create = page.getByRole('button', { name: 'New Regression' })
    await expect(create).toBeEnabled()
    await create.click()
    const form = page.getByRole('form', { name: 'New regression' })
    await form.getByLabel('Title').fill(title)
    await pickOption(form, 'State', 'confirmed')
    const picker = form.getByRole('combobox', { name: 'Commit' })
    // The tag is searched, and only one commit has it.
    await typeInto(picker, TAG)
    const suggestion = page.getByRole('option', { name: new RegExp(`^r\\d+ \\(${TAG}\\)$`) })
    await clickSuggestion(suggestion)
    await expect(picker).toHaveValue(new RegExp(`\\(${TAG}\\)$`))
    await form.getByRole('button', { name: 'Create' }).click()

    await expect(page).toHaveURL(
      /\/projects\/libcxx\/suites\/benchmarks\/regressions\/[0-9a-f-]{36}$/,
    )
    const uuid = page.url().split('/').at(-1)!
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Regression: ${title}`)
    const created = (await (
      await request.get(`/api/projects/libcxx/suites/benchmarks/regressions/${uuid}`)
    ).json()) as RegressionDetail
    expect(created).toMatchObject({ title, state: 'confirmed' })
    const commit = await (
      await request.get(`/api/projects/libcxx/suites/benchmarks/commits/${created.commit}`)
    ).json()
    expect(commit.tag).toBe(TAG)
  } finally {
    await deleteRegressionsTitled(request, title)
  }
})

test.describe('the commit picker', () => {
  test.beforeEach(async ({ page, signIn }) => {
    await signIn(page, 'triage')
    await page.goto('/projects/libcxx/suites/benchmarks?tab=regressions')
    await page.getByRole('button', { name: 'New Regression' }).click()
  })

  test('picks nothing on Enter for text that is not a commit', async ({ page }) => {
    const form = page.getByRole('form', { name: 'New regression' })
    const picker = form.getByRole('combobox', { name: 'Commit' })

    // A substring of many commits, which the picker lists, but not a commit itself. By name, since
    // the list's only option is its "Loading..." message until they arrive.
    await typeInto(picker, 'r55')
    await expect(
      page.getByRole('listbox').getByRole('option', { name: /^r55/ }).first(),
    ).toBeVisible()
    await picker.press('Enter')
    await expect(picker).toHaveValue('r55')
    await expect(page.getByRole('listbox')).toBeVisible()

    // Leaving it puts back the text of its value, which is none.
    await form.getByLabel('Title').click()
    await expect(picker).toHaveValue('')
  })

  test('creates nothing while it holds text that was not picked', async ({ page, request }) => {
    const form = page.getByRole('form', { name: 'New regression' })
    const picker = form.getByRole('combobox', { name: 'Commit' })
    const create = form.getByRole('button', { name: 'Create', includeHidden: true })
    const title = `e2e unpicked commit ${Date.now()}`
    try {
      await form.getByLabel('Title').fill(title)
      // The press below does not scroll, so Create is brought into view now, before the list
      // opens: React Aria closes the list when the page scrolls, which puts back the text of the
      // picker's value.
      await create.scrollIntoViewIfNeeded()
      await expect(create).toBeInViewport()

      await typeInto(picker, 'r55')
      await expect(create).toBeDisabled()
      const reason = 'Pick a commit from the list, or clear the field.'
      await expect(form.getByText(reason)).toBeVisible()
      await expect(create).toHaveAccessibleDescription(reason)

      // A click on Create keeps the focus, and so the text, in the picker, and creates nothing.
      // The mouse is pressed after `hover`, which, unlike Playwright's click, does not wait for the
      // button to be enabled. `scroll: 'none'` keeps it from scrolling, which would close the list.
      await create.hover({ scroll: 'none' })
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(500)
      await expect(picker).toHaveValue('r55')
      await expect(picker).toBeFocused()
      await expect(create).toBeDisabled()
      await expect(page).toHaveURL(/tab=regressions/)
      const found = await request.get('/api/projects/libcxx/suites/benchmarks/regressions', {
        params: { search: title },
      })
      expect(((await found.json()) as { items: unknown[] }).items).toEqual([])
    } finally {
      await deleteRegressionsTitled(request, title)
    }
  })

  test('picks a commit entered by its commit string', async ({ page, request }) => {
    const form = page.getByRole('form', { name: 'New regression' })
    const picker = form.getByRole('combobox', { name: 'Commit' })
    const response = await request.get('/api/projects/libcxx/suites/benchmarks/commits', {
      params: { search: TAG, limit: 1 },
    })
    const [tagged] = ((await response.json()) as components['schemas']['CommitCursorPage']).items

    await typeInto(picker, tagged.value)
    await picker.press('Enter')

    await expect(picker).toHaveValue(new RegExp(`\\(${TAG}\\)$`))
    await expect(page.getByRole('listbox')).toHaveCount(0)
  })

  test('loads more commits when its list is scrolled to the end', async ({ page }) => {
    const form = page.getByRole('form', { name: 'New regression' })
    // React Aria closes the list when the page scrolls, as reaching the button would.
    await form.scrollIntoViewIfNeeded()
    await form.getByRole('button', { name: /Show suggestions/ }).click()
    const options = page.getByRole('listbox').getByRole('option')
    await expect(options).toHaveCount(25)

    await options.nth(24).scrollIntoViewIfNeeded()

    await expect.poll(() => options.count()).toBeGreaterThan(25)
  })
})

test('deletes a regression, confirmed by its UUID', async ({ page, request, signIn }, testInfo) => {
  const title = uniqueTitle(testInfo)
  const response = await request.post('/api/projects/libcxx/suites/benchmarks/regressions', {
    headers: { Authorization: `Bearer ${adminToken()}` },
    data: { title },
  })
  expect(response.status(), await response.text()).toBe(201)
  const { uuid } = (await response.json()) as RegressionDetail
  try {
    await signIn(page, 'triage')
    await page.goto(
      `/projects/libcxx/suites/benchmarks?tab=regressions&search=${encodeURIComponent(title)}`,
    )
    const list = table(page, 'Regressions')
    await expect.poll(() => column(list, COLUMN.title)).toEqual([title])

    await rows(list).first().getByRole('button', { name: /Delete/ }).click()
    const prompt = page.getByRole('form', { name: 'Confirmation' })
    await expect(prompt).toContainText(`Type ${uuid.slice(0, 8)} to confirm`)
    const confirm = prompt.getByRole('button', { name: 'Delete' })
    await expect(confirm).toBeDisabled()
    await prompt.getByRole('textbox').fill(uuid.slice(0, 8))
    await confirm.click()

    await expect(page.getByText('No regressions match these filters.')).toBeVisible()
    await expect(prompt).toHaveCount(0)
    expect(
      (await request.get(`/api/projects/libcxx/suites/benchmarks/regressions/${uuid}`)).status(),
    ).toBe(404)
  } finally {
    await deleteRegression(request, uuid)
  }
})
