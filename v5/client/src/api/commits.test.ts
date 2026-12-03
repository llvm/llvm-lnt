import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { gate, mockBranches } from '../test/page'
import { providers } from '../test/render'
import { commitChanged, commitKey, resolvedCommitKey, useNamedBranches } from './commits'
import { queryKeys } from './keys'
import { createQueryClient } from './query-client'
import { runKey } from './runs'
import { suiteRef } from './suites'

const LIBCXX = suiteRef('llvm', 'libcxx')

const PAGE = { items: [], cursor: { next: null, previous: null } }
/** A page of a list that `withCommits` resolved the commits of. */
const PAGE_WITH_COMMITS = { ...PAGE, commits: new Map() }

/** Cached queries, by what they hold, with their key and data. */
const SHOWING_COMMITS: [string, readonly unknown[], unknown][] = [
  ['the commit', commitKey(LIBCXX, 'abc'), PAGE],
  ['its resolution', resolvedCommitKey(LIBCXX, 'abc'), PAGE],
  ['a list of commits', [...queryKeys.commits(LIBCXX), { sort: '-first_seen' }], PAGE],
  ['a page of runs', [...queryKeys.runs(LIBCXX), { sort: '-submitted_at' }], PAGE_WITH_COMMITS],
  ['a page of regressions', [...queryKeys.regressions(LIBCXX), {}], PAGE_WITH_COMMITS],
  // Placed and windowed by ordinals, whether or not it holds its commits.
  ['a trend', [...queryKeys.trends(LIBCXX), { metric: 'm' }], { items: [] }],
]
const NOT_SHOWING_COMMITS: [string, readonly unknown[], unknown][] = [
  ['a run', runKey(LIBCXX, 'r1'), {}],
  ['a run’s samples', [...runKey(LIBCXX, 'r1'), 'samples'], { pages: [PAGE] }],
  [
    'a page of regressions without commits',
    [...queryKeys.regressions(LIBCXX), 'without commits', {}],
    PAGE,
  ],
  ['the machines', [...queryKeys.machines(LIBCXX), {}], []],
  ['a commit of another suite', commitKey(suiteRef('llvm', 'nts'), 'abc'), PAGE],
  [
    'a commit of a suite of the same name in another project',
    commitKey(suiteRef('other', 'libcxx'), 'abc'),
    PAGE,
  ],
]

/** Whether the query `key` is stale once a commit of libcxx has changed, all of them cached. */
async function staleAfterChange(key: readonly unknown[]) {
  const queryClient = createQueryClient()
  for (const [, cached, data] of [...SHOWING_COMMITS, ...NOT_SHOWING_COMMITS]) {
    queryClient.setQueryData(cached, data)
  }
  await commitChanged(queryClient, LIBCXX)
  return queryClient.getQueryState(key)?.isInvalidated
}

describe('commitChanged', () => {
  it.each(SHOWING_COMMITS)('marks %s stale', async (_, key) => {
    expect(await staleAfterChange(key)).toBe(true)
  })

  it.each(NOT_SHOWING_COMMITS)('leaves %s alone', async (_, key) => {
    expect(await staleAfterChange(key)).toBe(false)
  })
})

describe('useNamedBranches', () => {
  const NTS = suiteRef('llvm', 'nts')

  it('lists them anew when given another suite, however recently they were', async () => {
    mockBranches(['main'])
    const { result, rerender } = renderHook(({ suite }) => useNamedBranches(suite), {
      ...providers(),
      initialProps: { suite: LIBCXX },
    })
    // Each list has arrived before the suite changes, and is fresh when libcxx comes back.
    await waitFor(() => expect(result.current.names).toEqual(['main']))
    rerender({ suite: NTS })
    await waitFor(() => expect(result.current.names).toEqual(['main']))

    const listed = gate()
    const asked = mockBranches(['main', 'release/1.x'], { wait: () => listed.promise })
    rerender({ suite: LIBCXX })
    expect(result.current.names).toBeUndefined()
    act(() => listed.open())

    await waitFor(() => expect(result.current.names).toEqual(['main', 'release/1.x']))
    expect(asked).toHaveLength(1)
  })

  it('lists them anew once enabled, however recently they were', async () => {
    const asked = mockBranches(['main', 'release/1.x'])
    const { wrapper, queryClient } = providers()
    queryClient.setQueryData(queryKeys.branches(LIBCXX), ['main'])
    const { result, rerender } = renderHook(
      ({ enabled }) => useNamedBranches(LIBCXX, enabled),
      { wrapper, initialProps: { enabled: false } },
    )
    expect(result.current.names).toBeUndefined()

    rerender({ enabled: true })
    expect(result.current.names).toBeUndefined()

    await waitFor(() => expect(result.current.names).toEqual(['main', 'release/1.x']))
    expect(asked).toHaveLength(1)
  })
})
