import { describe, expect, it } from 'vitest'
import { schemaOf as apiSchemaOf } from '../../../api/suites'
import { BARE_SUITE, NO_REPOSITORY, SUITE } from '../../../test/fixtures'
import {
  addEntry,
  changeDefaultBranch,
  changeEntry,
  changeRepository,
  copyOf,
  displayNameChange,
  draftOf,
  EMPTY_DRAFT,
  draftProblem,
  moveEntryTo,
  newEntry,
  patchOf,
  projectNameProblem,
  removedEntries,
  restoreEntry,
  nameProblems,
  removeEntry,
  repositoryProblems,
  schemaOf,
  suiteNameProblem,
  type Draft,
} from './schema-editor-model'
import { type ListName } from './schema-lists'

/** `draft` with a new entry of `list` named `name`, and that entry. */
function withEntry(draft: Draft, list: ListName, name: string) {
  const entry = { ...newEntry(list), name }
  return { draft: addEntry(draft, list, entry), entry }
}

/** Why `entry`, of `list` in `draft`, cannot have its name, if it cannot. */
function entryNameProblem(draft: Draft, list: ListName, entry: { id: number }) {
  return nameProblems(list, draft[list]).get(entry.id)
}

/** Why a lone entry of `list` named `name` is refused, if it is. */
function problemOf(list: ListName, name: string) {
  const { draft, entry } = withEntry(EMPTY_DRAFT, list, name)
  return entryNameProblem(draft, list, entry)
}

describe('nameProblems', () => {
  it("accepts every name D4's rule allows", () => {
    const names = ['a', 'execution_time', 'x86_64', 'order', 'user', 'IPC', 'Exec_Time']
    for (const name of [...names, 'a'.repeat(63)]) {
      expect(problemOf('metrics', name)).toBeUndefined()
    }
  })

  it("refuses a name D4's rule does not allow", () => {
    for (const name of ['1st', '_x', 'with space', 'dash-ed', ' a', 'é']) {
      expect(problemOf('metrics', name)).toBe(
        'A name has only letters, digits and underscores, and starts with a letter.',
      )
    }
    expect(problemOf('metrics', 'a'.repeat(64))).toBe('A name is at most 63 characters long.')
  })

  it('refuses the names each list reserves, and only in that list', () => {
    expect(problemOf('metrics', 'run_id')).toBe(
      "A metric cannot be named 'machine_id', 'repetition', 'run_id' or 'test_id'.",
    )
    for (const name of ['machine_id', 'repetition', 'test_id']) {
      expect(problemOf('metrics', name)).toBeDefined()
    }
    for (const name of ['id', 'commit', 'ordinal', 'tag', 'branch']) {
      expect(problemOf('commit_fields', name)).toBeDefined()
    }
    for (const name of ['id', 'name', 'tracked', 'display_name']) {
      expect(problemOf('machine_fields', name)).toBeDefined()
    }
    // Compared exactly: D4 makes names case-sensitive.
    expect(problemOf('metrics', 'Run_ID')).toBeUndefined()
    expect(problemOf('machine_fields', 'ID')).toBeUndefined()
    expect(problemOf('metrics', 'id')).toBeUndefined()
    expect(problemOf('metrics', 'tag')).toBeUndefined()
    expect(problemOf('metrics', 'name')).toBeUndefined()
    expect(problemOf('metrics', 'profile')).toBeUndefined()
    expect(problemOf('metrics', 'tracked')).toBeUndefined()
    expect(problemOf('commit_fields', 'name')).toBeUndefined()
    expect(problemOf('machine_fields', 'ordinal')).toBeUndefined()
    expect(problemOf('machine_fields', 'profile')).toBeUndefined()
  })

  it('refuses a name another entry of the list has, but not one of another list', () => {
    const first = withEntry(EMPTY_DRAFT, 'metrics', 'os')
    const second = withEntry(first.draft, 'metrics', 'os')
    expect(entryNameProblem(second.draft, 'metrics', first.entry)).toBe(
      "Another metric is named 'os'.",
    )
    expect(entryNameProblem(second.draft, 'metrics', second.entry)).toBe(
      "Another metric is named 'os'.",
    )

    // Names that differ only by case are different names (D4).
    const twin = withEntry(first.draft, 'metrics', 'OS')
    expect(entryNameProblem(twin.draft, 'metrics', twin.entry)).toBeUndefined()

    const field = withEntry(first.draft, 'machine_fields', 'os')
    expect(entryNameProblem(field.draft, 'machine_fields', field.entry)).toBeUndefined()
    expect(entryNameProblem(field.draft, 'metrics', first.entry)).toBeUndefined()
  })

  it('leaves an empty name to draftProblem', () => {
    const { draft, entry } = withEntry(EMPTY_DRAFT, 'metrics', '')
    expect(entryNameProblem(draft, 'metrics', entry)).toBeUndefined()
    expect(draftProblem(draft)).toBe('Give every new entry a name first.')
  })
})

describe('draftProblem', () => {
  it('says whether any entry of any list has a name refused, or none', () => {
    const fine = withEntry(EMPTY_DRAFT, 'metrics', 'size').draft
    expect(draftProblem(fine)).toBeUndefined()
    const refused = withEntry(fine, 'commit_fields', 'tag').draft
    expect(draftProblem(refused)).toBe('Correct the names marked in red first.')
    // A refused name comes first.
    expect(draftProblem(withEntry(refused, 'metrics', '').draft)).toBe(
      'Correct the names marked in red first.',
    )
  })
})

describe('suiteNameProblem', () => {
  it("accepts a name D4's rule allows and no suite has", () => {
    const names = ['nts', 'admin', 'suites', 'my-suite', 'lib_cxx-2', '9lives', 'nts-', 'a'.repeat(64)]
    for (const name of names) {
      expect(suiteNameProblem(name, ['libcxx'])).toBeUndefined()
    }
  })

  it('reserves no name, since a suite name names nothing in the database', () => {
    for (const name of ['public', 'information_schema', 'pg_', 'pg_catalog']) {
      expect(suiteNameProblem(name, [])).toBeUndefined()
    }
  })

  it("refuses a name D4's rule does not allow, or a suite has", () => {
    expect(suiteNameProblem('My Suite', [])).toMatch(/lowercase letters/)
    // Unlike an entry's name (D4).
    expect(suiteNameProblem('NTS', [])).toMatch(/lowercase letters/)
    for (const name of ['-nts', '_nts', 'nts.x', 'nts/x']) {
      expect(suiteNameProblem(name, [])).toMatch(/starts with a letter or a digit/)
    }
    expect(suiteNameProblem('a'.repeat(65), [])).toMatch(/at most 64/)
    expect(suiteNameProblem('libcxx', ['libcxx'])).toBe("There is already a suite named 'libcxx'.")
  })

  it('leaves an empty name alone', () => {
    expect(suiteNameProblem('', [])).toBeUndefined()
  })
})

describe('projectNameProblem', () => {
  it("follows a suite name's rule (D7), and refuses a name a project has", () => {
    expect(projectNameProblem('libcxx-2', ['libcxx'])).toBeUndefined()
    expect(projectNameProblem('a'.repeat(64), [])).toBeUndefined()
    expect(projectNameProblem('LibCxx', [])).toMatch(/lowercase letters/)
    expect(projectNameProblem('a'.repeat(65), [])).toMatch(/at most 64/)
    expect(projectNameProblem('libcxx', ['libcxx'])).toBe(
      "There is already a project named 'libcxx'.",
    )
    expect(projectNameProblem('', ['libcxx'])).toBeUndefined()
  })
})

describe('changeEntry', () => {
  it('clears searchable and display when the type changes away from text', () => {
    const { draft, entry } = withEntry(EMPTY_DRAFT, 'commit_fields', 'sha')
    const flagged = changeEntry(draft, 'commit_fields', entry.id, {
      searchable: true,
      display: true,
    })
    const changed = changeEntry(flagged, 'commit_fields', entry.id, {
      type: 'integer',
    })
    expect(changed.commit_fields[0]).toMatchObject({
      type: 'integer',
      searchable: false,
      display: false,
    })
  })

  it.each(['dashboard', 'deterministic'] as const)(
    'clears %s when the type changes to one that is not numeric, and only then',
    (key) => {
      const { draft, entry } = withEntry(EMPTY_DRAFT, 'metrics', 'size')
      const flagged = changeEntry(draft, 'metrics', entry.id, { [key]: true })
      const integer = changeEntry(flagged, 'metrics', entry.id, { type: 'integer' })
      expect(integer.metrics[0]).toMatchObject({ type: 'integer', [key]: true })
      const text = changeEntry(integer, 'metrics', entry.id, { type: 'text' })
      expect(text.metrics[0]).toMatchObject({ type: 'text', [key]: false })
    },
  )

  it('makes one commit field at most the display field', () => {
    const first = withEntry(EMPTY_DRAFT, 'commit_fields', 'a')
    const second = withEntry(first.draft, 'commit_fields', 'b')
    const one = changeEntry(second.draft, 'commit_fields', first.entry.id, {
      display: true,
    })
    const other = changeEntry(one, 'commit_fields', second.entry.id, {
      display: true,
    })
    expect(other.commit_fields.map((entry) => entry.display)).toEqual([false, true])
    // Unchecking the display field leaves the others as they are.
    const none = changeEntry(other, 'commit_fields', second.entry.id, {
      display: false,
    })
    expect(none.commit_fields.map((entry) => entry.display)).toEqual([false, false])
  })
})

describe('addEntry and removeEntry', () => {
  it('adds an unnamed entry of the commonest type at the end of its list', () => {
    const metrics = addEntry(copyOf(SUITE), 'metrics', newEntry('metrics'))
    expect(metrics.metrics.at(-1)).toMatchObject({ name: '', type: 'real' })
    const fields = addEntry(EMPTY_DRAFT, 'machine_fields', newEntry('machine_fields'))
    expect(fields.machine_fields).toMatchObject([{ name: '', type: 'text' }])
  })

  it('removes an entry added in this edit, and only it', () => {
    const draft = copyOf(SUITE)
    const [os] = draft.machine_fields.filter((entry) => entry.name === 'os')
    const removed = removeEntry(draft, 'machine_fields', os.id)
    expect(removed.machine_fields.map((entry) => entry.name)).toEqual(['hardware', 'core_count'])
    expect(removed.metrics).toBe(draft.metrics)
  })

  it('marks an existing entry removed, which restoreEntry undoes', () => {
    const draft = draftOf(SUITE)
    const [os] = draft.machine_fields.filter((entry) => entry.name === 'os')
    const removed = removeEntry(draft, 'machine_fields', os.id)
    expect(removed.machine_fields.map((entry) => [entry.name, entry.removed])).toEqual([
      ['hardware', false],
      ['os', true],
      ['core_count', false],
    ])
    expect(removedEntries(removed)).toEqual([{ list: 'machine_fields', name: 'os' }])
    const restored = restoreEntry(removed, 'machine_fields', os.id)
    expect(restored.machine_fields.every((entry) => !entry.removed)).toBe(true)
    expect(removedEntries(restored)).toEqual([])
  })
})

describe('displayNameChange', () => {
  it('changes the display name only if the user changed it', () => {
    expect(displayNameChange('Micro', 'Micro')).toEqual({})
    expect(displayNameChange(' Micro ', 'Micro')).toEqual({})
    expect(displayNameChange('', null)).toEqual({})
    expect(displayNameChange(' Macro ', 'Micro')).toEqual({ display_name: 'Macro' })
    expect(displayNameChange('  ', 'Micro')).toEqual({ display_name: null })
    expect(displayNameChange('Micro', null)).toEqual({ display_name: 'Micro' })
  })
})

describe('copyOf and schemaOf', () => {
  it('copy a schema, keys and all, as a new suite', () => {
    const suite = { ...SUITE, default_branch: 'main' }
    expect(copyOf(suite).metrics.every((entry) => entry.original === null)).toBe(true)
    // Without the project, which the suite is not created in by its schema.
    expect(schemaOf('copy', '', copyOf(suite))).toEqual({ ...apiSchemaOf(suite), name: 'copy' })
  })

  it('send each entry with exactly the keys its list accepts', () => {
    let draft = EMPTY_DRAFT
    for (const list of ['metrics', 'commit_fields', 'machine_fields'] as const) {
      draft = withEntry(draft, list, 'x').draft
    }
    expect(schemaOf('new', '', draft)).toEqual({
      name: 'new',
      display_name: null,
      default_branch: null,
      metrics: [
        {
          name: 'x',
          type: 'real',
          display_name: null,
          unit: null,
          unit_abbrev: null,
          bigger_is_better: false,
          dashboard: false,
          deterministic: false,
        },
      ],
      commit_fields: [
        {
          name: 'x',
          type: 'text',
          display_name: null,
          searchable: false,
          display: false,
          listed: false,
        },
      ],
      machine_fields: [
        { name: 'x', type: 'text', display_name: null, searchable: false, listed: false },
      ],
      repository: NO_REPOSITORY,
    })
  })

  it('send text without surrounding whitespace, and only whitespace as null', () => {
    const { draft, entry } = withEntry(EMPTY_DRAFT, 'metrics', 'time')
    const changed = changeEntry(draft, 'metrics', entry.id, {
      display_name: '  Time ',
      unit: '   ',
      unit_abbrev: 's',
    })
    expect(schemaOf('new', '', changed).metrics![0]).toMatchObject({
      display_name: 'Time',
      unit: null,
      unit_abbrev: 's',
    })
  })

  it('send the display name without surrounding whitespace, and only whitespace as null', () => {
    expect(schemaOf('new', ' Fresh suite ', EMPTY_DRAFT).display_name).toBe('Fresh suite')
    expect(schemaOf('new', '  ', EMPTY_DRAFT).display_name).toBeNull()
  })

  it('send a suite without entries', () => {
    expect(schemaOf('empty', '', EMPTY_DRAFT)).toEqual({
      name: 'empty',
      display_name: null,
      default_branch: null,
      metrics: [],
      commit_fields: [],
      machine_fields: [],
      repository: NO_REPOSITORY,
    })
  })

  it('send the repository without surrounding whitespace, and only whitespace as null', () => {
    let draft = changeRepository(EMPTY_DRAFT, 'label', ' GitHub ')
    draft = changeRepository(draft, 'commit_url', '  ')
    expect(schemaOf('new', '', draft).repository).toEqual({ ...NO_REPOSITORY, label: 'GitHub' })
  })
})

/** The entry of `list` named `name` in `draft`. */
function entryNamed(draft: Draft, list: ListName, name: string) {
  return draft[list].find((entry) => entry.name === name)!
}

describe('nameProblems, editing a schema', () => {
  it('never refuses an existing entry, whatever its name', () => {
    const draft = draftOf({ ...SUITE, metrics: [{ ...SUITE.metrics[0], name: 'Odd' }] })
    expect(nameProblems('metrics', draft.metrics).size).toBe(0)
  })

  it("refuses an added entry with an existing entry's name, or a removed one's", () => {
    const draft = draftOf(SUITE)
    const clash = withEntry(draft, 'machine_fields', 'os')
    expect(entryNameProblem(clash.draft, 'machine_fields', clash.entry)).toBe(
      "Another machine field is named 'os'.",
    )

    const os = entryNamed(draft, 'machine_fields', 'os')
    const removed = withEntry(removeEntry(draft, 'machine_fields', os.id), 'machine_fields', 'os')
    expect(entryNameProblem(removed.draft, 'machine_fields', removed.entry)).toBe(
      "The machine field 'os' is removed in this edit, so it cannot be added again until the " +
        'edit is saved.',
    )
    expect(entryNameProblem(removed.draft, 'machine_fields', os)).toBeUndefined()
  })
})

describe('patchOf', () => {
  /** `draftOf(SUITE)` with the entry `name` of `list` changed. */
  function changed(list: ListName, name: string, changes: Parameters<typeof changeEntry>[3]) {
    const draft = draftOf(SUITE)
    return changeEntry(draft, list, entryNamed(draft, list, name).id, changes)
  }

  it('is empty while nothing changes, even text left with spaces around it', () => {
    const spaced = { ...SUITE, metrics: [{ ...SUITE.metrics[0], display_name: ' Time ' }] }
    expect(patchOf(draftOf(spaced))).toEqual({})
    expect(patchOf(draftOf(SUITE))).toEqual({})
    // Text changed only around its ends would be sent as it is stored.
    expect(patchOf(changed('metrics', 'execution_time', { unit: ' seconds ' }))).toEqual({})
    // So would text that is only whitespace, for a key stored as null.
    expect(patchOf(changed('machine_fields', 'os', { display_name: '  ' }))).toEqual({})
  })

  it('updates an existing entry with only the keys changed, text trimmed', () => {
    expect(
      patchOf(changed('metrics', 'execution_time', { display_name: ' Time ', unit: '' })),
    ).toEqual({
      metrics: { update: [{ name: 'execution_time', display_name: 'Time', unit: null }] },
    })
    expect(patchOf(changed('metrics', 'execution_time', { dashboard: false }))).toEqual({
      metrics: { update: [{ name: 'execution_time', dashboard: false }] },
    })
    expect(
      patchOf(changed('machine_fields', 'os', { display_name: 'OS', searchable: false })),
    ).toEqual({
      machine_fields: { update: [{ name: 'os', display_name: 'OS', searchable: false }] },
    })
  })

  it('moves the display field with an update of both commit fields', () => {
    expect(patchOf(changed('commit_fields', 'commit_info', { display: true }))).toEqual({
      commit_fields: {
        update: [
          { name: 'svn_revision', display: false },
          { name: 'commit_info', display: true },
        ],
      },
    })
  })

  it('adds an added entry in full, and removes a removed one by name, without updating it', () => {
    const base = draftOf(SUITE)
    const display = entryNamed(base, 'commit_fields', 'svn_revision')
    // The display field is removed, then another one made the display field.
    let draft = removeEntry(base, 'commit_fields', display.id)
    const added = withEntry(draft, 'commit_fields', 'sha')
    draft = changeEntry(added.draft, 'commit_fields', added.entry.id, { display: true })
    expect(patchOf(draft)).toEqual({
      commit_fields: {
        add: [
          {
            name: 'sha',
            type: 'text',
            display_name: null,
            searchable: false,
            display: true,
            listed: false,
          },
        ],
        remove: ['svn_revision'],
      },
    })
  })
})

/** The names of `list` in `draft`, in order, a removed entry's in parentheses. */
function namesOf(draft: Draft, list: ListName) {
  return draft[list].map((entry) => (entry.removed ? `(${entry.name})` : entry.name))
}

/** `draft` with the entry `name` of `list` dropped on the entry `target`. */
function moved(draft: Draft, list: ListName, name: string, target: string) {
  return moveEntryTo(
    draft,
    list,
    entryNamed(draft, list, name).id,
    entryNamed(draft, list, target).id,
  )
}

describe('moveEntryTo', () => {
  it("takes the target's place: before it from below, and after it from above", () => {
    const draft = draftOf(SUITE)
    expect(namesOf(moved(draft, 'machine_fields', 'os', 'hardware'), 'machine_fields')).toEqual([
      'os',
      'hardware',
      'core_count',
    ])
    expect(namesOf(moved(draft, 'machine_fields', 'os', 'core_count'), 'machine_fields')).toEqual([
      'hardware',
      'core_count',
      'os',
    ])
    expect(
      namesOf(moved(draft, 'machine_fields', 'core_count', 'hardware'), 'machine_fields'),
    ).toEqual(['core_count', 'hardware', 'os'])
    expect(moved(draft, 'machine_fields', 'os', 'os')).toBe(draft)
  })

  it('moves an entry past the removed ones, which stay beside their neighbours', () => {
    const base = draftOf(SUITE)
    const draft = removeEntry(base, 'machine_fields', entryNamed(base, 'machine_fields', 'os').id)
    expect(
      namesOf(moved(draft, 'machine_fields', 'core_count', 'hardware'), 'machine_fields'),
    ).toEqual(['core_count', 'hardware', '(os)'])
    expect(
      namesOf(moved(draft, 'machine_fields', 'hardware', 'core_count'), 'machine_fields'),
    ).toEqual(['(os)', 'core_count', 'hardware'])
    // A removed entry neither moves nor is dropped on.
    expect(moved(draft, 'machine_fields', 'os', 'hardware')).toBe(draft)
    expect(moved(draft, 'machine_fields', 'core_count', 'os')).toBe(draft)
  })
})

describe('patchOf, for the order', () => {
  it('sends the new order of a list the user reordered, and of it alone', () => {
    const draft = moved(draftOf(SUITE), 'machine_fields', 'core_count', 'os')
    expect(patchOf(draft)).toEqual({
      machine_fields: { order: ['hardware', 'core_count', 'os'] },
    })
  })

  it('sends no order once the entries are back in their stored order', () => {
    const away = moved(draftOf(SUITE), 'machine_fields', 'hardware', 'os')
    expect(patchOf(away)).not.toEqual({})
    expect(patchOf(moved(away, 'machine_fields', 'hardware', 'os'))).toEqual({})
    // Nor when a draft is made afresh from a stored schema, as after a failed rename.
    const stored = { ...SUITE, machine_fields: [...SUITE.machine_fields].reverse() }
    expect(patchOf(draftOf(stored))).toEqual({})
  })

  it('sends no order for added entries moved among themselves, which are added in order', () => {
    const one = withEntry(draftOf(SUITE), 'metrics', 'a')
    const two = withEntry(one.draft, 'metrics', 'b')
    expect(patchOf(moved(two.draft, 'metrics', 'b', 'a')).metrics).toEqual({
      add: [expect.objectContaining({ name: 'b' }), expect.objectContaining({ name: 'a' })],
    })
  })

  it('sends the order of an added entry moved among stored ones, the removed ones aside', () => {
    const base = draftOf(SUITE)
    const display = entryNamed(base, 'commit_fields', 'svn_revision')
    const removed = removeEntry(base, 'commit_fields', display.id)
    const { draft } = withEntry(removed, 'commit_fields', 'sha')
    expect(patchOf(moved(draft, 'commit_fields', 'sha', 'commit_info')).commit_fields).toEqual({
      add: [expect.objectContaining({ name: 'sha' })],
      remove: ['svn_revision'],
      order: ['sha', 'commit_info'],
    })
    // A removed entry's place does not count.
    expect(patchOf(draft).commit_fields).not.toHaveProperty('order')
  })
})

describe('patchOf, for the repository', () => {
  it('leaves the repository out while none of its keys changes', () => {
    const spaced = { ...SUITE, repository: { ...SUITE.repository, label: ' GitHub ' } }
    expect(patchOf(draftOf(spaced))).toEqual({})
    // The label sent as it is stored, once trimmed, is not a change either.
    expect(patchOf(changeRepository(draftOf(SUITE), 'label', 'GitHub '))).toEqual({})
    expect(patchOf(changeRepository(draftOf(BARE_SUITE), 'range_url', '  '))).toEqual({})
  })

  it('sends only the keys changed, text trimmed, and an emptied one as null', () => {
    let draft = changeRepository(draftOf(SUITE), 'label', ' GitLab ')
    draft = changeRepository(draft, 'range_url', '')
    expect(patchOf(draft)).toEqual({ repository: { label: 'GitLab', range_url: null } })
  })
})

describe('patchOf, for the default branch', () => {
  const stored = { ...SUITE, default_branch: 'main' }

  it('leaves it out unless it changes', () => {
    expect(patchOf(draftOf(stored))).toEqual({})
    expect(patchOf(changeDefaultBranch(draftOf(stored), ' main '))).toEqual({})
    expect(patchOf(changeDefaultBranch(draftOf(SUITE), '  '))).toEqual({})
  })

  it('sends it trimmed, and emptied as null', () => {
    const draft = draftOf(stored)
    expect(patchOf(changeDefaultBranch(draft, ' trunk '))).toEqual({ default_branch: 'trunk' })
    expect(patchOf(changeDefaultBranch(draft, ''))).toEqual({ default_branch: null })
  })
})

describe('copyOf and draftOf, for the repository', () => {
  it('copy the repository as new values, which creating a suite checks in full', () => {
    const copy = copyOf({
      ...SUITE,
      repository: { ...SUITE.repository, commit_url: 'https://{commit}' },
    })
    expect(copy.repository.original).toBeNull()
    expect(repositoryProblems(copy.repository, copy.commit_fields).get('commit_url')).toBe(
      'A URL names its host as it is, without a placeholder.',
    )
  })

  it("keep the stored repository, whose URLs are checked only once changed", () => {
    // Stored by a server that accepted it, which this editor would not.
    const draft = draftOf({
      ...SUITE,
      repository: { ...SUITE.repository, commit_url: 'https://{commit}' },
    })
    expect(draft.repository.original?.commit_url).toBe('https://{commit}')
    expect(repositoryProblems(draft.repository, draft.commit_fields).size).toBe(0)
    expect(draftProblem(draft)).toBeUndefined()

    const changed = changeRepository(draft, 'commit_url', 'https://{commit}/')
    const problems = repositoryProblems(changed.repository, changed.commit_fields)
    expect(problems.get('commit_url')).toBeDefined()
    expect(draftProblem(changed)).toBe('Correct the repository URLs marked in red first.')
  })
})

describe('repositoryProblems', () => {
  /** Why each URL of `draft` cannot be sent, by its key. */
  const problems = (draft: Draft) => repositoryProblems(draft.repository, draft.commit_fields)

  it('leaves an empty URL alone, which is sent as null', () => {
    expect(problems(changeRepository(EMPTY_DRAFT, 'commit_url', ' ')).size).toBe(0)
  })

  it('checks the fields a URL names against the commit fields as they would be sent', () => {
    const url = 'https://example.com/{commit.sha}'
    const repository = changeRepository(EMPTY_DRAFT, 'commit_url', url)
    const { draft, entry } = withEntry(repository, 'commit_fields', 'sha')
    expect(problems(draft).size).toBe(0)
    const integer = changeEntry(draft, 'commit_fields', entry.id, { type: 'integer' })
    expect(problems(integer).get('commit_url')).toBe(
      'This URL names sha, which is not a text field.',
    )
    expect(problems(removeEntry(draft, 'commit_fields', entry.id)).get('commit_url')).toBe(
      'This URL names sha, which is not a commit field.',
    )
  })

  it('checks the fields a stored URL names, although it does not check it otherwise', () => {
    // Stored by a server that accepted it, which this editor would not.
    const draft = draftOf({
      ...SUITE,
      repository: { ...SUITE.repository, commit_url: 'https://{commit.svn_revision}' },
    })
    const { id } = draft.commit_fields[0]
    expect(problems(draft).size).toBe(0)

    const removed = removeEntry(draft, 'commit_fields', id)
    expect(problems(removed).get('commit_url')).toBe(
      'This URL names svn_revision, which is not a commit field.',
    )
    expect(draftProblem(removed)).toBe('Correct the repository URLs marked in red first.')
    expect(problems(restoreEntry(removed, 'commit_fields', id)).size).toBe(0)
  })
})
