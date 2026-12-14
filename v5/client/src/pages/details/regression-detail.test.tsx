import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '../../api/client'
import type { SuiteSchema } from '../../api/suites'
import { formatTimestamp } from '../../format'
import { signIn, TOKEN } from '../../test/auth'
import {
  commit,
  cursorPage,
  machine,
  SUITE,
  regression,
  regressionDetail,
  uuidOf,
} from '../../test/fixtures'
import { errorResponse, mockApi } from '../../test/mock-api'
import {
  commitCard,
  currentUrl,
  editButton,
  gate,
  infoRows,
  main,
  mockCommits,
  mockMachines,
  mockRegressions,
  mockResolve,
  mockSent,
  mockSuites,
  mockTests,
  ready,
  renderPage,
  rowsOf,
  save,
  search,
  table,
  trailLink,
} from '../../test/page'
import { pickOption, selectButton } from '../../test/select'
import { server } from '../../test/server'

// So that the tests of the batch limit need not render ten thousand rows.
vi.mock('../../api/regressions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/regressions')>()),
  INDICATOR_BATCH: 5,
}))

const UUID = uuidOf('a')
const PAGE = `/projects/llvm/suites/libcxx/regressions/${UUID}`
const ROUTE = '/api/projects/{project}/suites/{suite}/regressions/{uuid}'

type Regression = Schemas['RegressionDetail']

/** A commit with a display value, and one without. */
const TAGGED = commit('abc123', { tag: 'v1', fields: { svn_revision: 'r100', commit_info: null } })
const PLAIN = commit('def456')

const DETAIL = regressionDetail('a', {
  title: 'find_if slowdown',
  bug: 'https://bugs.example/1',
  state: 'confirmed',
  commit: TAGGED.value,
  notes: 'Bisected.\nOnly x86.',
  indicators: [
    { uuid: uuidOf('1'), machine: 'linux', test: 'BM_find_if', metric: 'execution_time' },
    { uuid: uuidOf('2'), machine: 'macos', test: 'BM_find_if', metric: 'execution_time' },
  ],
})

interface Options {
  url?: string
  suites?: SuiteSchema[]
  /** The suite's machines, by name or whole, `linux` and `macos` by default. */
  machines?: (string | Schemas['Machine'])[]
  /** The answer to `GET /regressions/{uuid}`: `detail` by default. */
  respond?: () => Response | Promise<Response>
  detail?: Regression
}

/** The page at `url`, that of `DETAIL` or `detail` by default, with what it reads mocked. */
function renderRegression({
  url = PAGE,
  suites,
  machines = ['linux', 'macos'],
  detail = DETAIL,
  respond = () => HttpResponse.json(detail),
}: Options = {}) {
  const calls = { count: 0 }
  mockSuites(suites)
  mockMachines(() => ({
    items: machines.map((entry) => (typeof entry === 'string' ? machine(entry) : entry)),
  }))
  mockResolve([TAGGED, PLAIN])
  mockCommits((query) => {
    const text = query.get('search') ?? ''
    const exact = query.get('commit')
    return cursorPage(
      [TAGGED, PLAIN].filter(
        (c) => c.value.includes(text) && (exact === null || c.value === exact),
      ),
    )
  })
  server.use(
    mockApi('get', ROUTE, () => {
      calls.count++
      return respond()
    }),
  )
  renderPage(url)
  return calls
}

/** `base` once `body` is applied, as the API answers a PATCH. */
function patched(body: Schemas['RegressionUpdate'], base = DETAIL): Regression {
  return { ...base, ...body }
}

const stateButton = () => selectButton('State')
const deleteButton = () => screen.getByRole('button', { name: 'Delete regression' })
const heading = () => screen.getByRole('heading', { level: 1 })
const notes = () => screen.getByRole('region', { name: 'Notes' })
/** The box holding the notes, below their heading. */
const notesBox = () => notes().querySelector<HTMLElement>('.box')!

/** The value of the info box's row `label`, once the box shows it as `expected`. */
async function expectRow(label: string, expected: string) {
  await waitFor(async () =>
    expect(Object.fromEntries(await infoRows('Regression'))[label]).toBe(expected),
  )
}

describe('the Regression Detail page', () => {
  it('shows the regression, labelled, with its title as the heading', async () => {
    renderRegression()

    // The commit by its display value, once resolved.
    await expectRow('Commit', 'r100 (v1)Edit')
    const rows = await infoRows('Regression')
    expect(rows.map(([label]) => label)).toEqual([
      'Title',
      'State',
      'Bug',
      'Commit',
      'Created',
    ])
    expect(Object.fromEntries(rows)).toMatchObject({
      Title: 'find_if slowdownEdit',
      Bug: 'https://bugs.example/1Edit',
      Created: formatTimestamp(DETAIL.created_at),
    })
    // The notes in a section of their own, below the info box, in a box of their own under its
    // heading and Edit, with their line breaks.
    expect(notes()).toHaveTextContent(/^NotesEditBisected\. Only x86\.$/)
    expect(within(notes()).getByRole('heading', { level: 2 })).toHaveTextContent('Notes')
    expect(notesBox()).toHaveTextContent(/^Bisected\. Only x86\.$/)
    expect(notesBox().querySelectorAll('br')).toHaveLength(1)
    expect(stateButton()).toHaveTextContent('confirmed')
    expect(heading()).toHaveTextContent('Regression: find_if slowdown')
    expect(main().getByRole('link', { name: 'https://bugs.example/1' })).toHaveAttribute(
      'target',
      '_blank',
    )
    expect(main().getByRole('link', { name: 'r100 (v1)' })).toHaveAttribute(
      'href',
      '/projects/llvm/suites/libcxx/commits/abc123',
    )
  })

  it("shows its commit's card, from the commit's resolution, which links it into the repository", async () => {
    renderRegression()

    // Only through its card: the row has no link into the repository of its own.
    await expectRow('Commit', 'r100 (v1)Edit')
    const card = await commitCard(main().getByRole('link', { name: 'r100 (v1)' }))
    expect(card).toHaveAccessibleName('r100 (v1)')
    expect(card).toHaveTextContent('abc123')
    expect(within(card).getByRole('link', { name: 'View on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/llvm/llvm-project/commit/abc123',
    )
  })

  it('shows what is not set as such, and a regression without a title by its UUID', async () => {
    renderRegression({
      detail: { ...DETAIL, title: null, bug: null, commit: null, notes: null },
    })

    const rows = Object.fromEntries(await infoRows('Regression'))
    expect([rows.Title, rows.Bug, rows.Commit]).toEqual(Array(3).fill('--Edit'))
    expect(notes()).toHaveTextContent(/^NotesEdit--$/)
    expect(notesBox()).toHaveTextContent(/^--$/)
    expect(heading()).toHaveTextContent('Regression: aaaaaaaa…')
  })

  it('shows a bug that is not a web URL as text', async () => {
    renderRegression({ detail: { ...DETAIL, bug: 'javascript:alert(1)' } })

    await expectRow('Bug', 'javascript:alert(1)Edit')
    expect(main().queryByRole('link', { name: /javascript/ })).not.toBeInTheDocument()
  })

  it('shows only the error for a regression that does not exist, with no retry, and the trail', async () => {
    renderRegression({
      respond: () => errorResponse(404, 'not_found', `Regression '${UUID}' not found`),
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('not found')
    expect(screen.queryByRole('group', { name: 'Regression' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(heading()).toHaveTextContent('Regression: aaaaaaaa…')
    expect(trailLink('Regressions')).toHaveAttribute(
      'href',
      '/projects/llvm/suites/libcxx?tab=regressions',
    )
  })

  it('offers to fetch the regression again when it could not be', async () => {
    let fail = true
    renderRegression({
      respond: () =>
        fail ? errorResponse(500, 'internal_error', 'Boom') : HttpResponse.json(DETAIL),
    })

    expect(await screen.findByRole('alert')).toHaveTextContent('Boom')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('group', { name: 'Regression' })).toBeInTheDocument()
  })

  it('asks for nothing of a suite that does not exist', async () => {
    const calls = { count: 0 }
    mockSuites([])
    server.use(
      mockApi('get', ROUTE, () => {
        calls.count++
        return HttpResponse.json(DETAIL)
      }),
    )
    renderPage(PAGE)

    expect(await screen.findByRole('alert')).toHaveTextContent("Test suite 'llvm/libcxx' not found")
    expect(calls.count).toBe(0)
  })

  it('cannot be changed or deleted without triage scope, and says why', async () => {
    signIn('submit')
    renderRegression()

    await screen.findByRole('group', { name: 'Regression' })
    const controls = [
      ...['Title', 'Bug', 'Commit', 'Notes'].map(editButton),
      stateButton(),
      deleteButton(),
    ]
    const why = /'triage' scope.*has the 'submit' scope/
    for (const control of controls) {
      await waitFor(() => expect(control).toBeDisabled())
      expect(control.closest('[title]')).toHaveAttribute('title', expect.stringMatching(why))
    }
    // The dropdown's reason is not on the button itself, so it is given as its description.
    expect(stateButton()).toHaveAccessibleDescription(why)
  })

  describe('its title, bug and notes', () => {
    it('are changed with PATCH, sent with the token, shown once the API accepts them', async () => {
      signIn('triage')
      const answer = gate()
      const sent = mockSent('patch', ROUTE, async (body) => {
        await answer.promise
        return HttpResponse.json(patched(body))
      })
      renderRegression()
      await ready('Regression', () => editButton('Title'))

      save('Title', ' memchr slowdown ')

      expect(await screen.findByRole('button', { name: 'Saving...' })).toBeInTheDocument()
      // Not even in the heading before the API has accepted it.
      expect(heading()).toHaveTextContent('Regression: find_if slowdown')
      act(() => answer.open())
      await expectRow('Title', 'memchr slowdownEdit')
      expect(heading()).toHaveTextContent('Regression: memchr slowdown')
      expect(sent).toEqual([{ body: { title: 'memchr slowdown' }, auth: `Bearer ${TOKEN}` }])
    })

    it('are cleared when emptied, the heading falling back to the UUID', async () => {
      signIn('triage')
      let stored = DETAIL
      const sent = mockSent('patch', ROUTE, (body) => {
        stored = patched(body, stored)
        return HttpResponse.json(stored)
      })
      renderRegression()
      await ready('Regression', () => editButton('Bug'))

      save('Bug', '  ')
      await expectRow('Bug', '--Edit')
      save('Title', '')
      await expectRow('Title', '--Edit')
      save('Notes', '')
      await waitFor(() => expect(notes()).toHaveTextContent(/^NotesEdit--$/))

      expect(heading()).toHaveTextContent('Regression: aaaaaaaa…')
      expect(sent.map(({ body }) => body)).toEqual([
        { bug: null },
        { title: null },
        { notes: null },
      ])
    })

    it('are bounded in length, as the API bounds the title and the bug', async () => {
      signIn('triage')
      renderRegression()
      await ready('Regression', () => editButton('Title'))

      for (const field of ['Title', 'Bug']) {
        fireEvent.click(editButton(field))
        expect(screen.getByRole('textbox', { name: field })).toHaveAttribute('maxLength', '256')
        fireEvent.keyDown(screen.getByRole('textbox', { name: field }), { key: 'Escape' })
      }
    })

    it('edit the notes on several lines, saved with Cmd+Enter', async () => {
      signIn('triage')
      const sent = mockSent('patch', ROUTE, (body) => HttpResponse.json(patched(body)))
      renderRegression()
      await ready('Regression', () => editButton('Notes'))

      fireEvent.click(editButton('Notes'))
      const input = screen.getByRole('textbox', { name: 'Notes' })
      expect(input).toHaveValue('Bisected.\nOnly x86.')
      fireEvent.change(input, { target: { value: 'Line 1\nLine 2' } })
      fireEvent.keyDown(input, { key: 'Enter', metaKey: true })

      await waitFor(() => expect(notes()).toHaveTextContent(/^NotesEditLine 1 Line 2$/))
      expect(notes().querySelectorAll('br')).toHaveLength(1)
      expect(sent.map(({ body }) => body)).toEqual([{ notes: 'Line 1\nLine 2' }])
      expect(editButton('Notes')).toHaveFocus()
    })

    it('render the notes as Markdown, and edit them as raw text', async () => {
      signIn('triage')
      const markdown = 'Bisected to [the change](https://example.com/1).'
      renderRegression({ detail: { ...DETAIL, notes: markdown } })
      await ready('Regression', () => editButton('Notes'))

      expect(within(notes()).getByRole('link', { name: 'the change' })).toBeInTheDocument()

      fireEvent.click(editButton('Notes'))
      expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue(markdown)
      expect(within(notes()).queryByRole('link')).not.toBeInTheDocument()
    })

    it('report a change the API refuses, keeping the editor open with its text', async () => {
      signIn('triage')
      mockSent('patch', ROUTE, () => errorResponse(400, 'invalid_request', 'Title is too long'))
      renderRegression()
      await ready('Regression', () => editButton('Title'))

      save('Title', 'x')

      expect(await screen.findByRole('alert')).toHaveTextContent('Title is too long')
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('x')
    })
  })

  describe('its commit', () => {
    /**
     * Open the commit's editor on `detail`, as a holder of a triage key, with each PATCH answered
     * by `respond`, at once by default.
     */
    async function editCommit(
      detail = DETAIL,
      respond: (body: Schemas['RegressionUpdate']) => Response | Promise<Response> = (body) =>
        HttpResponse.json(patched(body, detail)),
    ) {
      signIn('triage')
      const sent = mockSent('patch', ROUTE, respond)
      renderRegression({ detail })
      await ready('Regression', () => editButton('Commit'))
      fireEvent.click(editButton('Commit'))
      const picker = screen.getByRole('combobox', { name: 'Commit' })
      return { sent, picker, user: userEvent.setup() }
    }

    it('is picked among every commit of the suite, by display value, and saved', async () => {
      const { sent, picker, user } = await editCommit({ ...DETAIL, commit: null })
      expect(picker).toHaveFocus()

      await user.type(picker, 'def')
      await user.click(await screen.findByRole('option', { name: 'def456' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))

      await expectRow('Commit', 'def456Edit')
      expect(sent.map(({ body }) => body)).toEqual([{ commit: 'def456' }])
    })

    it('says when the commit could not be looked up, and looks it up again on Retry', async () => {
      let fail = true
      signIn('triage')
      renderRegression()
      // Registered after `renderRegression`, so that it answers before the world's commits.
      server.use(
        mockApi('get', '/api/projects/{project}/suites/{suite}/commits', ({ request }) => {
          if (new URL(request.url).searchParams.has('commit') && fail)
            return errorResponse(500, 'internal_error', 'Boom') as never
        }),
      )
      await ready('Regression', () => editButton('Commit'))
      fireEvent.click(editButton('Commit'))
      const picker = screen.getByRole('combobox', { name: 'Commit' })
      const user = userEvent.setup()

      expect(await screen.findByText(/The commit could not be looked up: Boom/)).toBeInTheDocument()
      expect(picker).toHaveValue(TAGGED.value)
      fail = false
      await user.click(screen.getByRole('button', { name: 'Retry' }))

      await waitFor(() => expect(picker).toHaveValue('r100 (v1)'))
      expect(screen.queryByText(/could not be looked up/)).not.toBeInTheDocument()
    })

    it('is saved with Enter once picked', async () => {
      const { sent, picker, user } = await editCommit()
      await waitFor(() => expect(picker).toHaveValue('r100 (v1)'))

      await user.clear(picker)
      await user.type(picker, 'def456{Enter}')
      expect(picker).toHaveValue('def456')
      expect(sent).toEqual([])
      await user.keyboard('{Enter}')

      await expectRow('Commit', 'def456Edit')
      expect(sent.map(({ body }) => body)).toEqual([{ commit: 'def456' }])
    })

    it('is cleared when the picker is emptied', async () => {
      const { sent, user } = await editCommit()

      await user.click(screen.getByRole('button', { name: 'Clear Commit' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))

      await expectRow('Commit', '--Edit')
      expect(sent.map(({ body }) => body)).toEqual([{ commit: null }])
    })

    it('is not saved while the picker holds text that was not picked, and says why', async () => {
      const { sent, picker, user } = await editCommit()

      await user.clear(picker)
      await user.type(picker, 'nope')
      // Hidden from assistive technology, and so not found by role, while the list is open.
      const saveButton = screen.getByText('Save', { selector: 'button' })
      expect(saveButton).toHaveAttribute('aria-disabled', 'true')
      expect(saveButton).toHaveAccessibleDescription(
        'Pick a commit from the list, or clear the field.',
      )
      await user.click(saveButton)
      fireEvent.submit(picker)

      expect(sent).toEqual([])
      expect(picker).toBeInTheDocument()
    })

    it('closes the list on Escape, and the editor on the next one', async () => {
      const { sent, picker, user } = await editCommit()

      await user.type(picker, 'x')
      expect(await screen.findByRole('listbox')).toBeInTheDocument()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
      expect(picker).toBeInTheDocument()

      await user.keyboard('{Escape}')
      await expectRow('Commit', 'r100 (v1)Edit')
      expect(editButton('Commit')).toHaveFocus()
      expect(sent).toEqual([])
    })

    it('cannot be changed while it is being saved', async () => {
      const answer = gate()
      const { picker, user } = await editCommit(DETAIL, async (body) => {
        await answer.promise
        return HttpResponse.json(patched(body))
      })
      await user.click(screen.getByRole('button', { name: 'Clear Commit' }))
      await user.click(screen.getByRole('button', { name: 'Save' }))

      expect(await screen.findByRole('button', { name: 'Saving...' })).toBeInTheDocument()
      expect(picker).toHaveAttribute('readOnly')
      act(() => answer.open())
      await expectRow('Commit', '--Edit')
    })
  })

  describe('its state', () => {
    it('is saved as soon as another is picked, and shown once the API accepts it', async () => {
      signIn('triage')
      const answer = gate()
      const sent = mockSent('patch', ROUTE, async (body) => {
        await answer.promise
        return HttpResponse.json(patched(body))
      })
      renderRegression()
      await ready('Regression', stateButton)
      const user = userEvent.setup()

      await user.click(stateButton())
      await user.click(await screen.findByRole('option', { name: 'fixed' }))

      expect(sent).toEqual([{ body: { state: 'fixed' }, auth: `Bearer ${TOKEN}` }])
      // Not optimistic, and not opened meanwhile, though it keeps the focus.
      expect(stateButton()).toHaveTextContent('confirmed')
      expect(stateButton()).toHaveAttribute('aria-disabled', 'true')
      expect(stateButton()).not.toBeDisabled()
      await user.click(stateButton())
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      act(() => answer.open())
      await waitFor(() => expect(stateButton()).toHaveTextContent('fixed'))
      expect(sent).toHaveLength(1)
    })

    it('is not changed by the keys that step through the options of the closed dropdown', async () => {
      signIn('triage')
      const sent = mockSent('patch', ROUTE, (body) => HttpResponse.json(patched(body)))
      renderRegression()
      await ready('Regression', stateButton)
      const user = userEvent.setup()

      stateButton().focus()
      await user.keyboard('{ArrowRight}{ArrowLeft}f')

      expect(stateButton()).toHaveTextContent('confirmed')
      expect(sent).toEqual([])
    })

    it('reports a change the API refuses, still showing the stored state', async () => {
      const checks = signIn('triage')
      mockSent('patch', ROUTE, () => errorResponse(403, 'forbidden', 'No'))
      renderRegression()
      await ready('Regression', stateButton)
      const user = userEvent.setup()

      await user.click(stateButton())
      await user.click(await screen.findByRole('option', { name: 'fixed' }))

      expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied')
      expect(stateButton()).toHaveTextContent('confirmed')
      // The token is checked again (AR17), which accepts it as it was.
      await waitFor(() => expect(checks).toHaveLength(2))
      await waitFor(() => expect(stateButton()).toBeEnabled())
    })
  })

  it('saves changes one after the other, so that the later answer is the one shown', async () => {
    signIn('triage')
    const first = gate()
    const order: string[] = []
    let stored = DETAIL
    mockSent('patch', ROUTE, async (body) => {
      order.push(Object.keys(body)[0])
      if ('title' in body) await first.promise
      stored = { ...stored, ...body }
      return HttpResponse.json(stored)
    })
    renderRegression()
    await ready('Regression', () => editButton('Title'))
    const user = userEvent.setup()

    save('Title', 'memchr slowdown')
    await user.click(stateButton())
    await user.click(await screen.findByRole('option', { name: 'fixed' }))
    // The state's request waits for the title's answer.
    await waitFor(() => expect(order).toEqual(['title']))
    act(() => first.open())

    await waitFor(() => expect(stateButton()).toHaveTextContent('fixed'))
    await expectRow('Title', 'memchr slowdownEdit')
    expect(order).toEqual(['title', 'state'])
  })

  it('is shown changed by the Regressions tab, once fetched again', async () => {
    signIn('triage')
    let stored = DETAIL
    mockSent('patch', ROUTE, (body) => {
      stored = { ...stored, ...body }
      return HttpResponse.json(stored)
    })
    renderRegression({ url: '/projects/llvm/suites/libcxx?tab=regressions' })
    mockMachines(() => ({ items: [] }))
    const lists = mockRegressions(() => cursorPage([{ ...regression('a'), title: stored.title }]))
    fireEvent.click(await screen.findByRole('link', { name: 'find_if slowdown' }))
    await ready('Regression', () => editButton('Title'))

    save('Title', 'memchr slowdown')
    await expectRow('Title', 'memchr slowdownEdit')
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))

    expect(await screen.findByRole('link', { name: 'memchr slowdown' })).toBeInTheDocument()
    expect(lists).toHaveLength(2)
  })

  describe('Delete regression', () => {
    it('is confirmed by typing the start of the UUID, then shows the Regressions tab', async () => {
      signIn('triage')
      const deletion = gate()
      const deleted: (string | null)[] = []
      server.use(
        mockApi('delete', ROUTE, async ({ request }) => {
          deleted.push(request.headers.get('Authorization'))
          await deletion.promise
          return new HttpResponse(null, { status: 204 })
        }),
      )
      const calls = renderRegression()
      await ready('Regression', deleteButton)
      mockRegressions()
      mockMachines(() => ({ items: [] }))

      fireEvent.click(deleteButton())
      const prompt = screen.getByRole('form', { name: 'Confirmation' })
      expect(prompt).toHaveTextContent('Type aaaaaaaa to confirm')
      expect(prompt).toHaveTextContent('find_if slowdown and its 2 indicators')
      fireEvent.change(within(prompt).getByRole('textbox'), { target: { value: 'aaaaaaaa' } })
      fireEvent.click(within(prompt).getByRole('button', { name: 'Delete' }))
      act(() => deletion.open())

      await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/libcxx?tab=regressions'))
      expect(deleted).toEqual([`Bearer ${TOKEN}`])
      expect(await screen.findByText('No regressions yet.')).toBeInTheDocument()
      // The deleted regression is not asked for again on the way out.
      expect(calls.count).toBe(1)
    })
  })
})

/** The tests with a value for the metric on each machine, as `GET tests` lists them, unsorted. */
const TESTS: Record<string, string[]> = { linux: ['b', 'a'], macos: ['c', 'a'] }

/** Answer `GET tests` with the tests of the machine asked for; returns the queries. */
function mockMachineTests(tests = TESTS) {
  return mockTests((query) =>
    cursorPage((tests[query.get('machine')!] ?? []).map((name) => ({ name }))),
  )
}

const checkbox = (name: string) => screen.getByRole('checkbox', { name })
const addButton = () => screen.getByRole('button', { name: /^Add/ })
const list = (name: string) => screen.getByRole('group', { name: new RegExp(`^${name}`) })
const preview = () => within(panel()).getAllByRole('status')[0]
const panel = () => screen.getByRole('region', { name: 'Add indicators' })

/** The names a checkbox list shows, in order. */
function namesIn(name: string) {
  return within(list(name))
    .queryAllByRole('checkbox')
    .slice(1)
    .map((box) => box.getAttribute('aria-label'))
}

/** Click the checkboxes of `names` in turn. */
async function pick(...names: string[]) {
  const user = userEvent.setup()
  for (const name of names) await user.click(checkbox(name))
}

describe('the Add indicators panel', () => {
  it('lists the machines, and the tests of those selected on the metric, merged and sorted', async () => {
    const queries = mockMachineTests()
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    expect(selectButton('Metric')).toHaveTextContent('Execution Time')
    expect(list('Tests')).toHaveTextContent('Select one or more machines first.')

    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('macos')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b', 'c']))

    // Each machine's tests are asked for once, on the metric.
    expect(queries.map((query) => [query.get('machine'), query.get('metric')])).toEqual([
      ['linux', 'execution_time'],
      ['macos', 'execution_time'],
    ])
  })

  it('lists the untracked machines last, marked as such, and selects across them (AR18)', async () => {
    mockMachineTests()
    // By name, as the API lists them.
    renderRegression({ machines: [machine('a-retired', { tracked: false }), 'linux', 'macos'] })
    await waitFor(() =>
      expect(namesIn('Machines')).toEqual(['linux', 'macos', 'a-retired, untracked']),
    )
    const badge = within(list('Machines')).getByText('untracked')
    expect(badge).toHaveAttribute('title', expect.stringMatching(/^Untracked machines/))
    expect(badge.closest('label')).toHaveTextContent('a-retired')

    // A range ends on the untracked machine as on any other (AR10).
    const user = userEvent.setup()
    await user.click(checkbox('linux'))
    await user.keyboard('{Shift>}')
    await user.click(checkbox('a-retired, untracked'))
    await user.keyboard('{/Shift}')
    expect(checkbox('macos')).toBeChecked()
    expect(checkbox('a-retired, untracked')).toBeChecked()

    // The filter covers the untracked machines too.
    fireEvent.change(within(list('Machines')).getByRole('searchbox'), {
      target: { value: 'retired' },
    })
    await waitFor(() => expect(namesIn('Machines')).toEqual(['a-retired, untracked']))
  })

  it('lists the machines by label, with their names, filtered by either (AR23)', async () => {
    mockMachineTests()
    renderRegression({
      machines: [machine('linux', { display_name: 'Zeta / Linux' }), 'macos'],
    })
    await waitFor(() => expect(namesIn('Machines')).toEqual(['macos', 'Zeta / Linux, linux']))
    const label = checkbox('Zeta / Linux, linux').closest('label')
    expect(label).toHaveTextContent('Zeta / Linux linux')

    const filter = within(list('Machines')).getByRole('searchbox')
    fireEvent.change(filter, { target: { value: 'zeta' } })
    await waitFor(() => expect(namesIn('Machines')).toEqual(['Zeta / Linux, linux']))
    fireEvent.change(filter, { target: { value: 'linux' } })
    await waitFor(() => expect(namesIn('Machines')).toEqual(['Zeta / Linux, linux']))
  })

  it('previews and adds an indicator for each machine and test, then says what was added', async () => {
    signIn('triage')
    mockMachineTests()
    const sent = mockSent('post', `${ROUTE}/indicators`, () =>
      HttpResponse.json({
        added: 3,
        indicators: [
          ...DETAIL.indicators,
          { uuid: uuidOf('3'), machine: 'linux', test: 'a', metric: 'execution_time' },
        ],
      }),
    )
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await waitFor(() =>
      expect(addButton()).toHaveAttribute('title', 'Select one or more machines and tests first.'),
    )

    await pick('linux', 'macos')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b', 'c']))
    await pick('a', 'b')
    expect(preview()).toHaveTextContent('This will add 4 indicators.')
    expect(list('Tests')).toHaveTextContent('(2 of 3 tests selected)')
    await waitFor(() => expect(addButton()).toBeEnabled())
    fireEvent.click(addButton())

    expect(await within(panel()).findByText(/^Added 3 indicators/)).toHaveTextContent(
      'Added 3 indicators. 1 indicator already existed.',
    )
    expect(sent).toEqual([
      {
        auth: `Bearer ${TOKEN}`,
        body: {
          indicators: [
            { machine: 'linux', test: 'a', metric: 'execution_time' },
            { machine: 'linux', test: 'b', metric: 'execution_time' },
            { machine: 'macos', test: 'a', metric: 'execution_time' },
            { machine: 'macos', test: 'b', metric: 'execution_time' },
          ],
        },
      },
    ])
    // The tests added are deselected, and the table shows what the API answered.
    expect(list('Tests')).toHaveTextContent('(0 of 3 tests selected)')
    expect(rowsOf(await table('Indicators'))).toHaveLength(3)
  })

  it('keeps a test selected while the indicators are added, if it was not sent', async () => {
    signIn('triage')
    mockMachineTests()
    const answer = gate()
    mockSent('post', `${ROUTE}/indicators`, async () => {
      await answer.promise
      return HttpResponse.json({ added: 1, indicators: DETAIL.indicators })
    })
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a')
    await waitFor(() => expect(addButton()).toBeEnabled())

    fireEvent.click(addButton())
    await pick('b')
    act(() => answer.open())

    expect(await within(panel()).findByText(/^Added 1 indicator/)).toBeInTheDocument()
    expect(checkbox('a')).not.toBeChecked()
    expect(checkbox('b')).toBeChecked()
  })

  it('keeps what its filter hides selected, and says so', async () => {
    mockMachineTests()
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a')

    search('Filter tests', 'b')

    await waitFor(() => expect(namesIn('Tests')).toEqual(['b']))
    expect(list('Tests')).toHaveTextContent('(1 of 2 tests selected, 1 hidden by the filter)')
    expect(preview()).toHaveTextContent('This will add 1 indicator.')

    search('Filter tests', 'zzz')
    expect(await within(list('Tests')).findByText('No tests match the filter.')).toBeInTheDocument()
  })

  it('reports an addition the API refuses, keeping what is selected', async () => {
    signIn('triage')
    mockMachineTests()
    mockSent('post', `${ROUTE}/indicators`, () =>
      errorResponse(404, 'not_found', "Machine 'linux' not found in test suite 'llvm/libcxx'"),
    )
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a')
    await waitFor(() => expect(addButton()).toBeEnabled())

    fireEvent.click(addButton())

    expect(await within(panel()).findByRole('alert')).toHaveTextContent("Machine 'linux' not found")
    expect(checkbox('a')).toBeChecked()
    expect(preview()).toHaveTextContent('This will add 1 indicator.')
  })

  it('deselects the tests no longer offered, once the tests are listed', async () => {
    const linux = gate()
    server.use(
      mockApi('get', '/api/projects/{project}/suites/{suite}/tests', async ({ request }) => {
        const machine = new URL(request.url).searchParams.get('machine')!
        if (machine === 'linux') await linux.promise
        return HttpResponse.json(cursorPage(TESTS[machine].map((name) => ({ name }))))
      }),
    )
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('macos')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'c']))
    await pick('a', 'c')

    await pick('linux', 'macos')
    // While linux's tests are not listed, nothing shows that `a` and `c` are no longer offered.
    expect(list('Tests')).toHaveTextContent('Loading tests...')
    expect(addButton()).toBeDisabled()
    act(() => linux.open())

    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    expect(list('Tests')).toHaveTextContent('(1 of 2 tests selected)')
    expect(checkbox('a')).toBeChecked()
  })

  it('lists the tests of the metric selected, keeping those still offered selected', async () => {
    const queries = mockTests((query) => {
      const names = query.get('metric') === 'status' ? ['a', 'z'] : ['a', 'b']
      return cursorPage(names.map((name) => ({ name })))
    })
    renderRegression({ suites: [WITH_TEXT] })
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a', 'b')

    await pickOption('Metric', 'Status')

    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'z']))
    expect(list('Tests')).toHaveTextContent('(1 of 2 tests selected)')
    expect(queries.map((query) => query.get('metric'))).toEqual(['execution_time', 'status'])
  })

  it('deselects every test once no machine is selected', async () => {
    mockMachineTests()
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a')

    await pick('linux')
    expect(list('Tests')).toHaveTextContent('Select one or more machines first.')
    await pick('linux')

    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    expect(checkbox('a')).not.toBeChecked()
  })

  it("lists every page of a machine's tests", async () => {
    const queries = mockTests((query) =>
      query.get('cursor') === null
        ? cursorPage([{ name: 'a' }], 'page2')
        : cursorPage([{ name: 'b' }]),
    )
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))

    await pick('linux')

    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    expect(queries.map((query) => query.get('cursor'))).toEqual([null, 'page2'])
    expect(queries[0].get('limit')).toBe('10000')
  })

  it('selects a range of tests with Shift held, and every test shown at once', async () => {
    mockMachineTests({ linux: ['a', 'b', 'c', 'd'] })
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toHaveLength(4))
    const user = userEvent.setup()

    await user.click(checkbox('a'))
    await user.keyboard('{Shift>}')
    await user.click(checkbox('c'))
    await user.keyboard('{/Shift}')
    expect(list('Tests')).toHaveTextContent('(3 of 4 tests selected)')

    await user.click(checkbox('Select all tests shown'))
    expect(list('Tests')).toHaveTextContent('(4 of 4 tests selected)')
  })

  it('cannot add while the tests are not all listed, and offers to list them again', async () => {
    signIn('triage')
    let fail = true
    const tests: Record<string, string[]> = { linux: ['a', 'b', 'c'], macos: ['a', 'c'] }
    server.use(
      mockApi('get', '/api/projects/{project}/suites/{suite}/tests', ({ request }) => {
        const machine = new URL(request.url).searchParams.get('machine')!
        if (machine === 'linux' && fail) return errorResponse(500, 'internal_error', 'Boom')
        return HttpResponse.json(cursorPage(tests[machine].map((name) => ({ name }))))
      }),
    )
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('macos')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'c']))
    await pick('c', 'linux', 'macos')

    expect(await within(list('Tests')).findByRole('alert')).toHaveTextContent('Boom')
    expect(addButton()).toBeDisabled()
    expect(addButton()).toHaveAttribute('title', 'The tests are not listed yet.')

    fail = false
    fireEvent.click(within(list('Tests')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b', 'c']))
    // No list showed that `c` was no longer offered, so it stayed selected throughout.
    expect(list('Tests')).toHaveTextContent('(1 of 3 tests selected)')
    expect(checkbox('c')).toBeChecked()
    await waitFor(() => expect(addButton()).toBeEnabled())
  })

  it('cannot add more indicators than one request can carry', async () => {
    signIn('triage')
    // The 5 mocked above, then 10.
    const names = ['a', 'b', 'c', 'd', 'e']
    mockMachineTests({ linux: names, macos: names })
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))
    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(names))
    fireEvent.click(checkbox('Select all tests shown'))

    expect(preview()).toHaveTextContent('This will add 5 indicators.')
    await waitFor(() => expect(addButton()).toBeEnabled())
    expect(addButton()).not.toHaveAttribute('title')

    await pick('macos')
    await waitFor(() =>
      expect(preview()).toHaveTextContent(
        'This will add 10 indicators, more than the 5 one request can carry.',
      ),
    )
    expect(addButton()).toBeDisabled()
    expect(addButton()).toHaveAttribute(
      'title',
      'One request can add at most 5 indicators: select fewer.',
    )
  })

  it('cannot add without triage scope, but can be browsed', async () => {
    signIn('submit')
    mockMachineTests()
    renderRegression()
    await waitFor(() => expect(namesIn('Machines')).toEqual(['linux', 'macos']))

    await pick('linux')
    await waitFor(() => expect(namesIn('Tests')).toEqual(['a', 'b']))
    await pick('a')

    await waitFor(() =>
      expect(addButton()).toHaveAttribute('title', expect.stringMatching(/'triage' scope/)),
    )
    expect(addButton()).toBeDisabled()
  })

  it('says why a suite offers nothing to add', async () => {
    renderRegression({ suites: [{ ...SUITE, metrics: [] }], machines: [] })

    await screen.findByRole('region', { name: 'Add indicators' })
    expect(await within(panel()).findByText('This suite has no machines.')).toBeInTheDocument()
    expect(list('Tests')).toHaveTextContent('This suite has no metrics.')
    expect(within(panel()).queryByRole('button', { name: /Metric$/ })).not.toBeInTheDocument()
  })
})

/** A suite with a metric that is not numeric, as well as `SUITE`'s. */
const WITH_TEXT: SuiteSchema = {
  ...SUITE,
  metrics: [
    ...SUITE.metrics,
    {
      name: 'status',
      type: 'text',
      display_name: 'Status',
      unit: null,
      unit_abbrev: null,
      bigger_is_better: false,
      dashboard: false,
      deterministic: false,
    },
  ],
}

/** Indicators on two machines, two tests and two metrics, oldest first. */
const INDICATORS: Schemas['Indicator'][] = [
  { uuid: uuidOf('1'), machine: 'linux', test: 'BM_find', metric: 'execution_time' },
  { uuid: uuidOf('2'), machine: 'linux', test: 'BM_sort', metric: 'execution_time' },
  { uuid: uuidOf('3'), machine: 'macos', test: 'BM_find', metric: 'execution_time' },
  { uuid: uuidOf('4'), machine: 'macos', test: 'BM_find', metric: 'status' },
]
const WITH_INDICATORS = { ...DETAIL, indicators: INDICATORS }

const removeButton = (row: string) => screen.getByRole('button', { name: `Remove ${row}` })

describe('the Indicators table', () => {
  it('lists the indicators, oldest first, with links to their machine and the Graph page', async () => {
    renderRegression({ detail: WITH_INDICATORS, suites: [WITH_TEXT] })

    const indicators = await table('Indicators')
    expect(screen.getByRole('heading', { level: 2, name: /^Indicators/ })).toHaveTextContent(
      'Indicators (2 tests across 2 machines across 2 metrics)',
    )
    expect(rowsOf(indicators)).toEqual([
      ' | linux | BM_find | Execution Time | View on graph | ×',
      ' | linux | BM_sort | Execution Time | View on graph | ×',
      ' | macos | BM_find | Execution Time | View on graph | ×',
      ' | macos | BM_find | Status | View on graph | ×',
    ])
    expect(within(indicators).getAllByRole('link', { name: 'linux' })[0]).toHaveAttribute(
      'href',
      '/projects/llvm/suites/libcxx/machines/linux',
    )
    // On the commit's branch, once it is known: it has none, which the link names empty (GR14).
    await waitFor(() =>
      expect(within(indicators).getAllByRole('link', { name: 'View on graph' })[1]).toHaveAttribute(
        'href',
        '/graph?project=llvm&suite=libcxx&branch=&machine=linux&metric=execution_time&test=BM_sort' +
          '&regressions=all',
      ),
    )
    const graphs = within(indicators).getAllByRole('link', { name: 'View on graph' })
    // The Graph page plots only numeric metrics.
    expect(graphs[3]).not.toHaveAttribute('href')
    expect(graphs[3]).toHaveAttribute('aria-disabled', 'true')
    expect(graphs[3]).toHaveAttribute('title', 'The Graph page only plots numeric metrics.')
  })

  it("leads to the Graph on the branch of the regression's commit, once it is known (DT4)", async () => {
    const onBranch = commit('rel1', { ordinal: 3, branch: 'release/1.x' })
    const lookup = gate()
    const detail = { ...WITH_INDICATORS, commit: onBranch.value }
    renderRegression({ detail, suites: [WITH_TEXT] })
    server.use(
      mockApi('post', '/api/projects/{project}/suites/{suite}/commits/resolve', async () => {
        await lookup.promise
        return HttpResponse.json({ results: { rel1: onBranch }, not_found: [] })
      }),
    )
    const indicators = await table('Indicators')
    const graph = () => within(indicators).getAllByRole('link', { name: 'View on graph' })[1]

    expect(graph()).not.toHaveAttribute('href')
    expect(graph()).toHaveAttribute('title', "The regression's commit is still being looked up.")
    act(() => lookup.open())
    await waitFor(() =>
      expect(graph()).toHaveAttribute(
        'href',
        '/graph?project=llvm&suite=libcxx&branch=release%2F1.x&machine=linux&metric=execution_time' +
          '&test=BM_sort&regressions=all',
      ),
    )
  })

  it("leads to the Graph without a branch once looking the regression's commit up failed", async () => {
    renderRegression({ detail: WITH_INDICATORS, suites: [WITH_TEXT] })
    const failed = { count: 0 }
    server.use(
      mockApi('post', '/api/projects/{project}/suites/{suite}/commits/resolve', () => {
        failed.count++
        return errorResponse(500, 'internal_error', 'The lookup broke.')
      }),
    )
    const indicators = await table('Indicators')

    await waitFor(() => expect(failed.count).toBeGreaterThan(0))
    await waitFor(() =>
      expect(within(indicators).getAllByRole('link', { name: 'View on graph' })[1]).toHaveAttribute(
        'href',
        '/graph?project=llvm&suite=libcxx&machine=linux&metric=execution_time&test=BM_sort&regressions=all',
      ),
    )
  })

  it('leads to the Graph at once, without a branch, for a regression without a commit', async () => {
    renderRegression({ detail: { ...WITH_INDICATORS, commit: null }, suites: [WITH_TEXT] })
    const indicators = await table('Indicators')

    expect(within(indicators).getAllByRole('link', { name: 'View on graph' })[1]).toHaveAttribute(
      'href',
      '/graph?project=llvm&suite=libcxx&machine=linux&metric=execution_time&test=BM_sort&regressions=all',
    )
  })

  it('names their machines by label, which the filter covers too (AR23)', async () => {
    renderRegression({
      detail: WITH_INDICATORS,
      suites: [WITH_TEXT],
      machines: [machine('linux', { display_name: 'Zeta / Linux' }), 'macos'],
    })
    const indicators = await table('Indicators')

    await waitFor(() =>
      expect(rowsOf(indicators)[0]).toBe(
        ' | Zeta / Linux | BM_find | Execution Time | View on graph | ×',
      ),
    )
    expect(within(indicators).getAllByRole('link', { name: 'Zeta / Linux' })[0]).toHaveAttribute(
      'href',
      '/projects/llvm/suites/libcxx/machines/linux',
    )
    // Its name too, since another machine may have the same label.
    expect(removeButton('Zeta / Linux, linux, BM_sort, Execution Time')).toBeInTheDocument()
    search('Filter indicators', 'zeta')
    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(2))
  })

  it('says when there are none, with no filter', async () => {
    renderRegression({ detail: { ...DETAIL, indicators: [] } })

    expect(await screen.findByText('This regression has no indicators.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Indicators' })).toBeInTheDocument()
    expect(screen.queryByRole('searchbox', { name: 'Filter indicators' })).not.toBeInTheDocument()
  })

  it('is filtered by machine, test or metric label, kept in the URL', async () => {
    renderRegression({ detail: WITH_INDICATORS, suites: [WITH_TEXT] })
    const indicators = await table('Indicators')

    search('Filter indicators', 'status')

    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(1))
    expect(screen.getByRole('heading', { level: 2, name: /^Indicators/ })).toHaveTextContent(
      'Indicators (showing 1 of 2 tests across 1 of 2 machines across 1 of 2 metrics)',
    )
    await waitFor(() => expect(currentUrl()).toBe(`${PAGE}?indicator_filter=status`))
  })

  it('is filtered from the URL when the page loads', async () => {
    renderRegression({
      detail: WITH_INDICATORS,
      suites: [WITH_TEXT],
      url: `${PAGE}?indicator_filter=status`,
    })

    const indicators = await table('Indicators')
    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(1))
    expect(screen.getByRole('searchbox', { name: 'Filter indicators' })).toHaveValue('status')
  })

  it('cannot remove more indicators than one request can carry', async () => {
    signIn('triage')
    // 6 indicators: the 5 mocked above, then one more.
    const indicators = [
      ...INDICATORS,
      { uuid: uuidOf('5'), machine: 'linux', test: 'BM_copy', metric: 'execution_time' },
      { uuid: uuidOf('6'), machine: 'macos', test: 'BM_copy', metric: 'execution_time' },
    ]
    renderRegression({ detail: { ...DETAIL, indicators } })
    await table('Indicators')
    fireEvent.click(checkbox('Select all indicators shown'))
    fireEvent.click(checkbox('Select macos, BM_copy, Execution Time'))

    const fiveSelected = screen.getByRole('button', { name: 'Remove 5 selected' })
    await waitFor(() => expect(fiveSelected).toBeEnabled())
    expect(fiveSelected).not.toHaveAttribute('title')

    fireEvent.click(checkbox('Select macos, BM_copy, Execution Time'))
    const sixSelected = screen.getByRole('button', { name: 'Remove 6 selected' })
    expect(sixSelected).toBeDisabled()
    expect(sixSelected).toHaveAttribute(
      'title',
      'One request can remove at most 5 indicators: select fewer.',
    )
  })

  it('reports a removal the API refuses, keeping the indicator', async () => {
    const checks = signIn('triage')
    mockSent('delete', `${ROUTE}/indicators`, () => errorResponse(403, 'forbidden', 'No'))
    renderRegression({ detail: WITH_INDICATORS })
    const indicators = await table('Indicators')
    await waitFor(() => expect(removeButton('linux, BM_find, Execution Time')).toBeEnabled())

    fireEvent.click(removeButton('linux, BM_find, Execution Time'))

    const section = within(screen.getByRole('region', { name: 'Indicators' }))
    expect(await section.findByRole('alert')).toHaveTextContent('Permission denied')
    expect(rowsOf(indicators)).toHaveLength(4)
    // The token is checked again (AR17), which accepts it as it was.
    await waitFor(() => expect(checks).toHaveLength(2))
    await waitFor(() => expect(removeButton('linux, BM_find, Execution Time')).toBeEnabled())
  })

  it('deselects the rows its filter hides', async () => {
    signIn('triage')
    renderRegression({ detail: WITH_INDICATORS })
    await table('Indicators')
    fireEvent.click(checkbox('Select all indicators shown'))
    expect(screen.getByRole('button', { name: 'Remove 4 selected' })).toBeInTheDocument()

    search('Filter indicators', 'macos')

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Remove 2 selected' })).toBeInTheDocument(),
    )
  })

  it('removes one indicator, then focuses the remove button of the row in its place', async () => {
    signIn('triage')
    const sent = mockSent('delete', `${ROUTE}/indicators`, ({ indicator_uuids }) =>
      HttpResponse.json({
        removed: 1,
        indicators: INDICATORS.filter((indicator) => !indicator_uuids.includes(indicator.uuid)),
      }),
    )
    renderRegression({ detail: WITH_INDICATORS })
    const indicators = await table('Indicators')
    const row = 'linux, BM_sort, Execution Time'
    await waitFor(() => expect(removeButton(row)).toBeEnabled())

    fireEvent.click(removeButton(row))

    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(3))
    expect(sent.map(({ body }) => body)).toEqual([{ indicator_uuids: [uuidOf('2')] }])
    await waitFor(() => expect(removeButton('macos, BM_find, Execution Time')).toHaveFocus())
  })

  it('focuses the row before the last one removed, and the table once none is left', async () => {
    signIn('triage')
    let stored = INDICATORS.slice(2)
    mockSent('delete', `${ROUTE}/indicators`, ({ indicator_uuids }) => {
      stored = stored.filter((indicator) => !indicator_uuids.includes(indicator.uuid))
      return HttpResponse.json({ removed: 1, indicators: stored })
    })
    renderRegression({ detail: { ...DETAIL, indicators: stored }, suites: [WITH_TEXT] })
    const indicators = await table('Indicators')
    await waitFor(() => expect(removeButton('macos, BM_find, Status')).toBeEnabled())

    // The last row: the row before it takes the focus.
    fireEvent.click(removeButton('macos, BM_find, Status'))
    await waitFor(() => expect(removeButton('macos, BM_find, Execution Time')).toHaveFocus())

    fireEvent.click(removeButton('macos, BM_find, Execution Time'))
    await waitFor(() => expect(indicators).toHaveFocus())
  })

  it('focuses the row after the last of removals one after the other', async () => {
    signIn('triage')
    const first = gate()
    let stored = INDICATORS
    mockSent('delete', `${ROUTE}/indicators`, async ({ indicator_uuids }) => {
      if (indicator_uuids.includes(uuidOf('1'))) await first.promise
      stored = stored.filter((indicator) => !indicator_uuids.includes(indicator.uuid))
      return HttpResponse.json({ removed: 1, indicators: stored })
    })
    renderRegression({ detail: WITH_INDICATORS, suites: [WITH_TEXT] })
    const indicators = await table('Indicators')
    await waitFor(() => expect(removeButton('linux, BM_find, Execution Time')).toBeEnabled())

    // The second waits for the first.
    fireEvent.click(removeButton('linux, BM_find, Execution Time'))
    fireEvent.click(removeButton('linux, BM_sort, Execution Time'))
    act(() => first.open())

    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(2))
    await waitFor(() => expect(removeButton('macos, BM_find, Execution Time')).toHaveFocus())
  })

  it('leaves the focus where it is if it has moved on during a removal', async () => {
    signIn('triage')
    const answer = gate()
    mockSent('delete', `${ROUTE}/indicators`, async ({ indicator_uuids }) => {
      await answer.promise
      return HttpResponse.json({
        removed: 1,
        indicators: INDICATORS.filter((indicator) => !indicator_uuids.includes(indicator.uuid)),
      })
    })
    renderRegression({ detail: WITH_INDICATORS })
    const indicators = await table('Indicators')
    await waitFor(() => expect(removeButton('linux, BM_find, Execution Time')).toBeEnabled())

    fireEvent.click(removeButton('linux, BM_find, Execution Time'))
    const filterInput = screen.getByRole('searchbox', { name: 'Filter indicators' })
    filterInput.focus()
    act(() => answer.open())

    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(3))
    expect(filterInput).toHaveFocus()
  })

  it('removes the indicators selected, a range of them selected with Shift', async () => {
    signIn('triage')
    const sent = mockSent('delete', `${ROUTE}/indicators`, ({ indicator_uuids }) =>
      HttpResponse.json({
        removed: indicator_uuids.length,
        indicators: INDICATORS.filter((indicator) => !indicator_uuids.includes(indicator.uuid)),
      }),
    )
    renderRegression({ detail: WITH_INDICATORS, suites: [WITH_TEXT] })
    const indicators = await table('Indicators')
    const user = userEvent.setup()

    await user.click(checkbox('Select linux, BM_sort, Execution Time'))
    await user.keyboard('{Shift>}')
    await user.click(checkbox('Select macos, BM_find, Status'))
    await user.keyboard('{/Shift}')
    const removeSelected = screen.getByRole('button', { name: 'Remove 3 selected' })
    await waitFor(() => expect(removeSelected).toBeEnabled())
    // Clicked as a user does, so that the button has the focus, which it keeps once disabled.
    await user.click(removeSelected)

    await waitFor(() => expect(rowsOf(indicators)).toHaveLength(1))
    expect(sent.map(({ body }) => body)).toEqual([
      { indicator_uuids: [uuidOf('2'), uuidOf('3'), uuidOf('4')] },
    ])
    expect(screen.getByRole('button', { name: 'Remove selected' })).toBeDisabled()
    await waitFor(() => expect(indicators).toHaveFocus())
  })

  it('cannot remove without triage scope, and says why', async () => {
    signIn('submit')
    renderRegression({ detail: WITH_INDICATORS })
    await table('Indicators')
    fireEvent.click(checkbox('Select all indicators shown'))

    for (const button of [
      removeButton('linux, BM_find, Execution Time'),
      screen.getByRole('button', { name: 'Remove 4 selected' }),
    ]) {
      await waitFor(() =>
        expect(button).toHaveAttribute('title', expect.stringMatching(/'triage' scope/)),
      )
      expect(button).toBeDisabled()
    }
  })

  it('drops its filter from the URL when the regression has no indicators', async () => {
    renderRegression({ detail: { ...DETAIL, indicators: [] }, url: `${PAGE}?indicator_filter=x` })

    await screen.findByText('This regression has no indicators.')
    await waitFor(() => expect(currentUrl()).toBe(PAGE))
  })
})
