import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { HttpResponse } from 'msw'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { queryKeys } from '../../api/keys'
import { schemaOf, type Suite, type SuiteSchema } from '../../api/suites'
import { apiKey, entry, mockAuth, signIn, TOKEN } from '../../test/auth'
import { mockClipboard } from '../../test/clipboard'
import {
  BARE_SUITE,
  NO_REPOSITORY,
  REF,
  SUITE,
  cursorPage,
  inProject,
} from '../../test/fixtures'
import { errorResponse, mockApi } from '../../test/mock-api'
import {
  chipLink,
  chipTexts,
  currentUrl,
  gate,
  headersOf,
  main,
  mockBranches,
  mockMachines,
  mockRuns,
  mockSuites,
  renderPage,
  renderPageFrom,
  rowsOf,
  settle,
  table,
  type SuiteStore,
} from '../../test/page'
import { server } from '../../test/server'
import { downloadFile } from './schema/download'
import { UNLISTED_DEFAULT_BRANCH } from './schema/schema-tables'

// The machines of a suite whose Runs tab a test ends up on, which name runs' machines (AR23).
beforeEach(() => {
  mockMachines(() => ({ items: [] }))
})

vi.mock('./schema/download', () => ({ downloadFile: vi.fn() }))

/** A suite whose only metric has no unit at all. */
const UNITLESS: Suite = inProject({
  name: 'units',
  display_name: null,
  default_branch: null,
  metrics: [
    {
      name: 'neither',
      type: 'datetime',
      display_name: null,
      unit: null,
      unit_abbrev: null,
      bigger_is_better: false,
      dashboard: false,
      deterministic: false,
    },
  ],
  commit_fields: [],
  machine_fields: [],
  repository: NO_REPOSITORY,
})

const SUITES = [SUITE, BARE_SUITE, UNITLESS]

type Failure = ReturnType<typeof errorResponse>

/**
 * Answer `DELETE /api/projects/{project}/suites/{suite}` by deleting the suite from `store` once
 * `wait` resolves, or with `fail`; returns each request's project, suite, `confirm` and
 * `Authorization`.
 */
function mockDelete(
  store: SuiteStore,
  { fail, wait }: { fail?: () => Failure; wait?: () => Promise<void> } = {},
) {
  const sent: { project: string; suite: string; confirm: string | null; auth: string | null }[] =
    []
  server.use(
    mockApi('delete', '/api/projects/{project}/suites/{suite}', async ({ request, params }) => {
      sent.push({
        project: params.project,
        suite: params.suite,
        confirm: new URL(request.url).searchParams.get('confirm'),
        auth: request.headers.get('Authorization'),
      })
      await wait?.()
      if (fail) return fail()
      // Every suite of these tests is in the project 'llvm'.
      store.suites = store.suites.filter((suite) => suite.name !== params.suite)
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return sent
}

function deleteButton() {
  return screen.getByRole('button', { name: 'Delete This Suite' })
}

function prompt() {
  return screen.queryByRole('form', { name: 'Confirmation' })
}

/** Confirm the deletion of `name`, as the prompt asks: by typing it. */
function confirmDeletion(name: string) {
  fireEvent.change(within(prompt()!).getByRole('textbox'), { target: { value: name } })
  fireEvent.click(within(prompt()!).getByRole('button', { name: 'Delete' }))
}

/**
 * Show the Schema tab of the suite `name`, among `suites`, without a token, or to a holder of a
 * `manage` token, ready to delete it; reached through a link from the page at `from`, if given.
 * The Runs tab, which the page goes to once the suite is deleted, lists no runs.
 */
async function renderSuite(
  name = 'libcxx',
  {
    manage = false,
    suites = SUITES,
    from,
  }: { manage?: boolean; suites?: (Suite | SuiteSchema)[]; from?: string } = {},
) {
  if (manage) signIn('manage')
  const store = mockSuites(suites)
  mockRuns(() => cursorPage([]))
  const url = `/projects/llvm/suites/${name}?tab=schema`
  const rendered = from === undefined ? renderPage(url) : await renderPageFrom(from, url)
  await table('Metrics')
  if (manage) await waitFor(() => expect(deleteButton()).toBeEnabled())
  return { ...rendered, store }
}

/**
 * Show libcxx's Schema tab to a holder of a `manage` token, reached through a link from nts's page,
 * so that Back leaves the page: a chip would replace nts's page in the history (TS1).
 */
async function renderFromElsewhere() {
  const { store } = await renderSuite('libcxx', { manage: true, from: '/projects/llvm/suites/nts' })
  return store
}

/** Delete `name` from its Schema tab, its deletion held until the returned gate opens. */
async function startDeleting(name: string, store: SuiteStore) {
  const deletion = gate()
  mockDelete(store, { wait: () => deletion.promise })
  fireEvent.click(deleteButton())
  confirmDeletion(name)
  await within(prompt()!).findByText('Deleting a suite with much data may take a while.')
  return deletion
}

describe('the Schema tab', () => {
  it('shows the schema of the suite, each list with its own columns', async () => {
    mockSuites(SUITES)
    renderPage('/projects/llvm/suites/libcxx?tab=schema')

    const metrics = await table('Metrics')
    expect(screen.getByRole('tab', { name: 'Schema' })).toHaveAttribute('aria-selected', 'true')
    expect(headersOf(metrics)).toEqual([
      'Name',
      'Type',
      'Display Name',
      'Unit',
      'Bigger is Better',
      'Dashboard',
      'Deterministic',
    ])
    expect(rowsOf(metrics)).toEqual([
      'execution_time | real | Execution Time | seconds (s) | No | Yes | No',
    ])

    const commitFields = await table('Commit fields')
    expect(headersOf(commitFields)).toEqual([
      'Name',
      'Type',
      'Display Name',
      'Searchable',
      'Display',
      'Listed',
    ])
    expect(rowsOf(commitFields)).toEqual([
      'svn_revision | text | -- | Yes | Yes | No',
      'commit_info | text | -- | No | No | Yes',
    ])

    const machineFields = await table('Machine fields')
    expect(headersOf(machineFields)).toEqual([
      'Name',
      'Type',
      'Display Name',
      'Searchable',
      'Listed',
    ])
    expect(rowsOf(machineFields)).toEqual([
      'hardware | text | Hardware | Yes | Yes',
      'os | text | -- | Yes | No',
      'core_count | integer | Cores | No | Yes',
    ])

    expect(main().getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Suite',
      'Metrics',
      'Commit Fields',
      'Machine Fields',
      'Repository',
    ])
    // The suite by its project's label, its name, and its display name and default branch, which
    // it has none of.
    expect(screen.getByRole('group', { name: 'Suite' })).toHaveTextContent(
      'Project' + 'llvm' + 'Name' + 'libcxx' + 'Display name' + '--' + 'Default branch' + '--',
    )
    // The templates as text, not links: they are not URLs until filled in.
    const repository = screen.getByRole('group', { name: 'Repository' })
    expect(repository).toHaveTextContent(
      'Label' +
        'GitHub' +
        'Commit URL' +
        'https://github.com/llvm/llvm-project/commit/{commit}' +
        'Range URL' +
        'https://github.com/llvm/llvm-project/compare/{from}...{to}',
    )
    expect(within(repository).queryByRole('link')).toBeNull()
  })

  it("shows the suite's project by its label, and the suite's display name and default branch", async () => {
    const project = { name: 'llvm', display_name: 'LLVM' }
    const suite = { ...SUITE, display_name: 'Microbenchmarks', default_branch: 'main' }
    mockSuites([inProject(suite, project)])
    mockBranches(['main'])
    renderPage('/projects/llvm/suites/libcxx?tab=schema')

    await table('Metrics')
    expect(screen.getByRole('group', { name: 'Suite' })).toHaveTextContent(
      'Project' +
        'LLVM' +
        'Name' +
        'libcxx' +
        'Display name' +
        'Microbenchmarks' +
        'Default branch' +
        'main',
    )
  })

  describe('notes a default branch that none of the named branches is', () => {
    const NOTE = UNLISTED_DEFAULT_BRANCH
    const suiteBox = () => screen.getByRole('group', { name: 'Suite' })

    it('after the branch, once they are listed anew each time the tab shows', async () => {
      const queries = mockBranches([null, 'Relase/19.x', 'release/19.x'])
      mockSuites([{ ...SUITE, default_branch: 'relase/19.x' }, BARE_SUITE])
      mockRuns(() => cursorPage([]))
      renderPage('/projects/llvm/suites/libcxx?tab=schema')

      await table('Metrics')
      // Matched exactly.
      expect(await within(suiteBox()).findByText(NOTE)).toBeInTheDocument()
      expect(suiteBox()).toHaveTextContent(`Default branchrelase/19.x ⚠ ${NOTE}`)
      // A warning, whose ⚠ assistive technology skips.
      expect(within(suiteBox()).getByText('⚠')).toHaveAttribute('aria-hidden', 'true')
      expect(queries).toHaveLength(1)

      fireEvent.click(screen.getByRole('tab', { name: 'Runs' }))
      await screen.findByRole('table', { name: 'Runs' })
      fireEvent.click(screen.getByRole('tab', { name: 'Schema' }))
      await waitFor(() => expect(queries).toHaveLength(2))
    })

    it('only once they are listed anew, rather than from an earlier list', async () => {
      // Listed before without the default branch, which a later commit is on.
      mockBranches([])
      mockSuites([{ ...SUITE, default_branch: 'main' }, BARE_SUITE])
      mockRuns(() => cursorPage([]))
      renderPage('/projects/llvm/suites/libcxx?tab=schema')
      await table('Metrics')
      expect(await within(suiteBox()).findByText(NOTE)).toBeInTheDocument()

      const answer = gate()
      mockBranches(['main'], { wait: () => answer.promise })
      fireEvent.click(screen.getByRole('tab', { name: 'Runs' }))
      await screen.findByRole('table', { name: 'Runs' })
      fireEvent.click(screen.getByRole('tab', { name: 'Schema' }))
      await table('Metrics')
      await settle()
      expect(within(suiteBox()).queryByText(NOTE)).toBeNull()
      act(() => answer.open())
      await settle()
      expect(within(suiteBox()).queryByText(NOTE)).toBeNull()
    })

    it('of another suite once its chip is clicked, whatever was listed before', async () => {
      mockBranches([])
      const units = { ...UNITLESS, default_branch: 'main' }
      mockSuites([{ ...SUITE, default_branch: 'main' }, BARE_SUITE, units])
      const { queryClient } = renderPage('/projects/llvm/suites/libcxx?tab=schema')
      await table('Metrics')
      expect(await within(suiteBox()).findByText(NOTE)).toBeInTheDocument()
      // Listed recently with `main`, which it no longer is on.
      queryClient.setQueryData(queryKeys.branches({ project: 'llvm', suite: 'units' }), ['main'])

      fireEvent.click(chipLink('Test suites', 'units'))
      await waitFor(() => expect(suiteBox()).toHaveTextContent('Nameunits'))
      expect(await within(suiteBox()).findByText(NOTE)).toBeInTheDocument()
    })

    it('not when it is one of them', async () => {
      const queries = mockBranches([null, 'main'])
      mockSuites([{ ...SUITE, default_branch: 'main' }, BARE_SUITE])
      renderPage('/projects/llvm/suites/libcxx?tab=schema')

      await waitFor(() => expect(queries).toHaveLength(1))
      await settle()
      expect(within(suiteBox()).queryByText(NOTE)).toBeNull()
    })

    it('nor says anything when they cannot be listed', async () => {
      const queries = mockBranches(() => errorResponse(500, 'internal', 'Broken'))
      mockSuites([{ ...SUITE, default_branch: 'relase/19.x' }, BARE_SUITE])
      renderPage('/projects/llvm/suites/libcxx?tab=schema')

      await waitFor(() => expect(queries.length).toBeGreaterThan(0))
      await settle()
      expect(within(suiteBox()).queryByText(NOTE)).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(suiteBox()).toHaveTextContent(/Default branchrelase\/19\.x$/)
    })
  })

  it('writes -- for a metric with no unit, as for an unset display name', async () => {
    mockSuites(SUITES)
    renderPage('/projects/llvm/suites/units?tab=schema')

    expect(rowsOf(await table('Metrics'))).toEqual(['neither | datetime | -- | -- | No | No | No'])
  })

  it('says when a list of the schema is empty', async () => {
    mockSuites(SUITES)
    renderPage('/projects/llvm/suites/nts?tab=schema')

    expect(rowsOf(await table('Metrics'))).toEqual(['No metrics.'])
    expect(rowsOf(await table('Commit fields'))).toEqual(['No commit fields.'])
    expect(rowsOf(await table('Machine fields'))).toEqual(['No machine fields.'])
    expect(screen.getByRole('group', { name: 'Repository' })).toHaveTextContent(
      'Label--Commit URL--Range URL--',
    )
  })
})

describe('a manage token restricted to some suites', () => {
  async function renderRestricted(name: string) {
    signIn('manage', [entry('nts')])
    mockSuites(SUITES)
    renderPage(`/projects/llvm/suites/${name}?tab=schema`)
    await table('Metrics')
  }

  it('edits and deletes a suite it lists', async () => {
    await renderRestricted('nts')

    await waitFor(() => expect(deleteButton()).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Edit schema' })).toBeEnabled()
  })

  it('neither edits nor deletes another suite', async () => {
    await renderRestricted('libcxx')

    await waitFor(() =>
      expect(deleteButton()).toHaveAttribute(
        'title',
        "Needs an API token with the 'manage' scope in suite 'llvm › libcxx'. The token in " +
          "Settings has the 'manage' scope, covering only 'llvm › nts'.",
      ),
    )
    expect(screen.getByRole('button', { name: 'Edit schema' })).toBeDisabled()
    expect(deleteButton()).toBeDisabled()
  })
})

describe('exporting a schema', () => {
  // Without the project, which the UI adds to the schema the API returns.
  const SCHEMA = schemaOf(SUITE)
  const JSON_TEXT = JSON.stringify(SCHEMA, null, 2)

  it('is allowed to anyone, unlike deleting the suite', async () => {
    await renderSuite('libcxx')

    expect(screen.getByRole('button', { name: 'Copy as JSON' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Download JSON' })).toBeEnabled()
    expect(deleteButton()).toBeDisabled()
    expect(deleteButton()).toHaveAttribute('title', expect.stringContaining("'manage' scope"))
  })

  it('copies the schema as the API returned it', async () => {
    const writeText = mockClipboard()
    await renderSuite()

    fireEvent.click(screen.getByRole('button', { name: 'Copy as JSON' }))

    expect(await main().findByRole('button', { name: 'Copied.' })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith(JSON_TEXT)
    expect(JSON.parse(writeText.mock.calls[0][0])).toEqual(SCHEMA)
  })

  it('downloads it as a file named after the suite', async () => {
    await renderSuite('libcxx')

    fireEvent.click(screen.getByRole('button', { name: 'Download JSON' }))

    expect(downloadFile).toHaveBeenCalledWith('libcxx.json', `${JSON_TEXT}\n`, 'application/json')
  })
})

describe('deleting a suite', () => {
  it('asks for its name, deletes it, forgets it, and leaves for its project', async () => {
    const { store, queryClient } = await renderSuite('libcxx', { manage: true })
    // Something read from inside the suite, which a suite created later under its name must not
    // find.
    queryClient.setQueryData([...queryKeys.machines(REF), 'detail', 'm'], { name: 'm' })
    const sent = mockDelete(store)

    fireEvent.click(deleteButton())
    expect(deleteButton()).toHaveAttribute('aria-expanded', 'true')
    expect(prompt()).toHaveTextContent(
      'Deleting the test suite llvm › libcxx permanently destroys all of its machines, runs, ' +
        'commits, samples and regressions. This cannot be undone.',
    )
    expect(prompt()).toHaveTextContent('Type libcxx to confirm')
    confirmDeletion('libcxx')

    // The project's page, which is that of its first suite left.
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    expect(sent).toEqual([
      { project: 'llvm', suite: 'libcxx', confirm: 'true', auth: `Bearer ${TOKEN}` },
    ])
    expect(chipTexts('Test suites')).toEqual(['nts', 'units'])
    expect(chipLink('Test suites', 'nts')).toHaveAttribute('aria-current', 'page')
    expect(queryClient.getQueryCache().findAll({ queryKey: queryKeys.suite(REF) })).toEqual([])
  })

  it('names the suite by its label, and asks for its name (AR22, AR16)', async () => {
    const suites = [{ ...SUITE, display_name: 'Microbenchmarks' }, BARE_SUITE, UNITLESS]
    const { store } = await renderSuite('libcxx', { manage: true, suites })
    const sent = mockDelete(store)

    fireEvent.click(deleteButton())
    expect(prompt()).toHaveTextContent('Deleting the test suite llvm › Microbenchmarks permanently')
    expect(prompt()).toHaveTextContent('Type libcxx to confirm')
    confirmDeletion('libcxx')

    await waitFor(() => expect(sent).toHaveLength(1))
  })

  it('checks the token again, and forgets the API keys, which may have listed it', async () => {
    signIn('manage', [entry('libcxx')])
    const store = mockSuites(SUITES)
    mockRuns(() => cursorPage([]))
    const { queryClient } = renderPage('/projects/llvm/suites/libcxx?tab=schema')
    await waitFor(() => expect(deleteButton()).toBeEnabled())
    queryClient.setQueryData(queryKeys.apiKeys, {
      items: [apiKey('manage', { restricted_to: [entry('libcxx')] })],
    })
    mockDelete(store)
    // The suite is gone from the key once deleted (I5).
    const rechecks = mockAuth(() =>
      HttpResponse.json({ key: apiKey('manage', { restricted_to: [] }) }),
    )

    fireEvent.click(deleteButton())
    confirmDeletion('libcxx')

    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    await waitFor(() => expect(rechecks).toEqual([`Bearer ${TOKEN}`]))
    expect(queryClient.getQueryData(queryKeys.apiKeys)).toBeUndefined()
  })

  it('leaves the suite in place of its page in the history', async () => {
    const store = await renderFromElsewhere()
    mockDelete(store)

    fireEvent.click(deleteButton())
    confirmDeletion('libcxx')
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))

    // Back to the page the suite's was reached from, rather than to the suite's.
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    expect(screen.queryByText(/not found/)).not.toBeInTheDocument()
  })

  it('says that deleting may take a while, while it does', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    const deletion = await startDeleting('libcxx', store)
    await act(async () => deletion.open())
  })

  it('says that no suite is left once the last is deleted', async () => {
    const { store } = await renderSuite('nts', { manage: true, suites: [BARE_SUITE] })
    mockDelete(store)
    fireEvent.click(deleteButton())

    confirmDeletion('nts')

    expect(await main().findByText('No test suites.')).toBeInTheDocument()
    expect(currentUrl()).toBe('/projects/llvm')
  })

  it('sends nothing when cancelled, and gives the focus back to its button', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    const sent = mockDelete(store)
    fireEvent.click(deleteButton())

    fireEvent.click(within(prompt()!).getByRole('button', { name: 'Cancel' }))

    expect(prompt()).not.toBeInTheDocument()
    expect(deleteButton()).toHaveFocus()
    expect(sent).toEqual([])
  })

  it('shows why the suite could not be deleted, in the prompt', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    mockDelete(store, { fail: () => errorResponse(409, 'retry', 'Try again.') })
    fireEvent.click(deleteButton())

    confirmDeletion('libcxx')

    expect(await within(prompt()!).findByRole('alert')).toHaveTextContent('Try again.')
    expect(currentUrl()).toBe('/projects/llvm/suites/libcxx?tab=schema')
  })

  it('reports a suite that is not found, in the prompt, as other deletions do', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    mockDelete(store, { fail: () => errorResponse(404, 'not_found', "No suite 'libcxx'.") })
    fireEvent.click(deleteButton())

    confirmDeletion('libcxx')

    expect(await within(prompt()!).findByRole('alert')).toHaveTextContent("No suite 'libcxx'.")
    expect(currentUrl()).toBe('/projects/llvm/suites/libcxx?tab=schema')
  })

  it('neither leaves for the suite deleted nor brings it back from a list on its way', async () => {
    const { queryClient } = await renderSuite('libcxx', { manage: true })
    const stale = gate()
    // Each list is made when asked for, and sent once `stale` opens.
    const refetched = mockSuites(SUITES, { wait: () => stale.promise })
    void queryClient.refetchQueries({ queryKey: queryKeys.projects })
    await waitFor(() => expect(refetched.requests).toBe(1))
    mockDelete(refetched)
    fireEvent.click(deleteButton())

    confirmDeletion('libcxx')
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    // The list on its way, which may have held more than the cache, is asked for again.
    await waitFor(() => expect(refetched.requests).toBe(2))
    await act(async () => stale.open())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))

    expect(chipTexts('Test suites')).toEqual(['nts', 'units'])
    expect(currentUrl()).toBe('/projects/llvm/suites/nts')
  })

  it('leaves for the project when the user is on another of its tabs', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    const deletion = await startDeleting('libcxx', store)

    fireEvent.click(screen.getByRole('tab', { name: 'Runs' }))
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/libcxx'))
    await act(async () => deletion.open())

    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    expect(chipTexts('Test suites')).toEqual(['nts', 'units'])
  })

  it('leaves another suite selected meanwhile as it is, and the focus where it is', async () => {
    const { store } = await renderSuite('libcxx', { manage: true })
    const deletion = await startDeleting('libcxx', store)

    fireEvent.click(chipLink('Test suites', 'units'))
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/units?tab=schema'))
    const runs = screen.getByRole('tab', { name: 'Runs' })
    runs.focus()
    await act(async () => deletion.open())

    await waitFor(() => expect(chipTexts('Test suites')).toEqual(['nts', 'units']))
    expect(currentUrl()).toBe('/projects/llvm/suites/units?tab=schema')
    expect(runs).toHaveFocus()
  })

  it('forgets the suite when the user has left the page meanwhile', async () => {
    const store = await renderFromElsewhere()
    const deletion = await startDeleting('libcxx', store)

    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    await waitFor(() => expect(currentUrl()).toBe('/projects/llvm/suites/nts'))
    await act(async () => deletion.open())

    await waitFor(() => expect(store.suites.map((suite) => suite.name)).toEqual(['nts', 'units']))
    await settle()
    expect(currentUrl()).toBe('/projects/llvm/suites/nts')
    await waitFor(() => expect(chipTexts('Test suites')).toEqual(['nts', 'units']))
  })
})
