import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react'
import clsx from 'clsx'
import { VisuallyHidden } from 'react-aria-components'
import type { SuiteRef } from '../../../api/suites'
import { ActionButton } from '../../../components/action-button'
import { BranchCombobox, BranchNote } from '../../../components/branch-suggestions'
import type { Column } from '../../../components/data-table'
import { Reorderable, ReorderGrip } from '../../../components/drag-reorder'
import { useReorderTarget } from '../../../components/drag-reorder-target'
import { Select } from '../../../components/select'
import { Warning } from '../../../components/warning'
import type { UrlKey } from '../../../repository'
import { RepositoryBox, SchemaList, SuiteBox, UNLISTED_DEFAULT_BRANCH } from './schema-tables'
import {
  addEntry,
  changeEntry,
  changeRepository,
  moveEntryTo,
  nameProblems,
  newEntry,
  removeEntry,
  repositoryProblems,
  restoreEntry,
  type Draft,
  type DraftEntry,
  type DraftRepository,
} from './schema-editor-model'
import {
  flagProblem,
  isTextKey,
  isUrlKey,
  KEY_HEADERS,
  LIST_INFO,
  LISTS,
  REPOSITORY_HEADERS,
  TYPES,
  type AttributeType,
  type ListName,
  type PresentationKey,
} from './schema-lists'
import styles from './schema.module.css'

const TYPE_OPTIONS = TYPES.map((type) => ({ value: type, label: type }))

/** A change to the draft, made from the draft as it is when the change applies. */
type Update = (draft: Draft) => Draft

interface Props {
  draft: Draft
  /** Apply `update` to the draft: a `useState` setter will do. */
  onChange(update: Update): void
  /**
   * The draft is being sent, or confirmed: nothing changes it, but nothing is disabled either, which
   * would lose the focus (as in InlineEdit).
   */
  busy: boolean
}

/**
 * The schema editor's three tables and its repository (TS7): the viewer's, with an input for each
 * value. Each table adds an entry at its end, and each entry can be dragged elsewhere, or removed.
 */
export function SchemaEditorTables({ draft, onChange, busy }: Props) {
  const container = useRef<HTMLDivElement>(null)
  // What takes the focus once a change has rendered: the element whose `data-focus` it is. Given in
  // the commit itself: an effect after it may run only as the next change begins, with `focusNext`
  // set for that change already, whose element is not there yet.
  const focusNext = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (focusNext.current === null) return
    container.current?.querySelector<HTMLElement>(`[data-focus="${focusNext.current}"]`)?.focus()
    focusNext.current = null
  })
  const change = useCallback(
    (update: Update, focus?: string) => {
      if (focus !== undefined) focusNext.current = focus
      onChange(update)
    },
    [onChange],
  )

  return (
    <div ref={container}>
      {LISTS.map((list) => (
        <ListTable key={list} list={list} entries={draft[list]} busy={busy} change={change} />
      ))}
      <RepositoryInputs
        repository={draft.repository}
        commitFields={draft.commit_fields}
        busy={busy}
        change={change}
      />
    </div>
  )
}

/** What each URL's input says of the placeholders it accepts (D4). */
const URL_HINTS: Record<UrlKey, string> = {
  commit_url:
    '{commit} is replaced by the commit, and {commit.<field>} by its value for a text field.',
  range_url:
    '{from} and {to} are replaced by the commit the changes start after and the one they end at, ' +
    '{from.<field>} and {to.<field>} by their values for a text field.',
}

/**
 * The repository's inputs, each URL's checked as the user changes it, and saying which placeholders
 * it accepts (TS7).
 */
const RepositoryInputs = memo(function RepositoryInputs({
  repository,
  commitFields,
  busy,
  change,
}: {
  repository: DraftRepository
  /** The commit fields, whose names and types the URLs are checked against. */
  commitFields: readonly DraftEntry[]
  busy: boolean
  change(update: Update): void
}) {
  const problems = repositoryProblems(repository, commitFields)
  const hintId = useId()
  return (
    <section aria-label="Repository">
      <RepositoryBox
        value={(key) => {
          return (
            <>
              <NameInput
                label={REPOSITORY_HEADERS[key]}
                value={repository[key]}
                problem={problems.get(key)}
                aria-describedby={isUrlKey(key) ? `${hintId}-${key}` : undefined}
                readOnly={busy}
                className={styles.cellInput}
                onValue={(text) => {
                  if (!busy) change((draft) => changeRepository(draft, key, text))
                }}
              />
              {isUrlKey(key) && (
                <div id={`${hintId}-${key}`} className={styles.hint}>
                  {URL_HINTS[key]}
                </div>
              )}
            </>
          )
        }}
      />
    </section>
  )
})

interface ListProps {
  list: ListName
  entries: DraftEntry[]
  busy: boolean
  /** Apply `update`, then focus the element whose `data-focus` is `focus`, if given. */
  change(update: Update, focus?: string): void
}

/** One list's table, rendered again when the list changes, not on every keystroke elsewhere. */
const ListTable = memo(function ListTable({ list, entries, busy, change }: ListProps) {
  const { noun, keys, heading } = LIST_INFO[list]
  const problems = nameProblems(list, entries)
  const update = (entry: DraftEntry, changes: Partial<DraftEntry>) => {
    if (!busy) change((draft) => changeEntry(draft, list, entry.id, changes))
  }

  /** The entry's place in the list, from 1, by which its controls are named until it has a name. */
  const position = (entry: DraftEntry) => entries.indexOf(entry) + 1
  /**
   * An entry, as the accessible names of its controls say: `metric compile_time`, or `metric 2`
   * while its name is empty or refused, which another entry may share.
   */
  const entryLabel = (entry: DraftEntry) =>
    `${noun} ${entry.name === '' || problems.has(entry.id) ? position(entry) : entry.name}`

  /** The input of `key` for `entry`. */
  const input = (key: PresentationKey, entry: DraftEntry) => {
    const label = `${KEY_HEADERS[key].label} of ${entryLabel(entry)}`
    if (isTextKey(key)) {
      return (
        <input
          type="text"
          className={styles.cellInput}
          aria-label={label}
          value={entry[key]}
          readOnly={busy}
          autoComplete="off"
          onChange={(event) => update(entry, { [key]: event.target.value })}
        />
      )
    }
    const problem = flagProblem(list, key, entry.type)
    return (
      <input
        type="checkbox"
        className={styles.checkbox}
        aria-label={label}
        checked={entry[key]}
        disabled={problem !== undefined}
        aria-disabled={busy || undefined}
        title={problem}
        onChange={(event) => update(entry, { [key]: event.target.checked })}
      />
    )
  }

  /**
   * What takes the focus once `entry` is removed: its Undo button if it existed, which keeps its
   * row; otherwise the next row's button, or the one adding an entry.
   */
  const afterRemoving = (entry: DraftEntry) => {
    if (entry.original !== null) return `${entry.id}-undo`
    const next = entries[entries.indexOf(entry) + 1]
    if (next === undefined) return `add-${list}`
    return `${next.id}-${next.removed ? 'undo' : 'remove'}`
  }

  const columns: Column<DraftEntry>[] = [
    {
      id: 'grip',
      header: <VisuallyHidden>Order</VisuallyHidden>,
      className: styles.editorCell,
      // A removed entry cannot move (TS7).
      cell: (entry) =>
        !entry.removed && (
          <ReorderGrip itemKey={rowKey(entry)} />
        ),
    },
    {
      id: 'name',
      header: 'Name',
      className: styles.editorCell,
      // An existing entry's name and type cannot change (D2).
      cell: (entry) =>
        entry.original !== null ? (
          <span className={clsx(styles.entryName, entry.removed && styles.removedName)}>
            {entry.name}
          </span>
        ) : (
          <NameInput
            // By its place in the list, rather than by what is typed into it.
            label={`Name of ${noun} ${position(entry)}`}
            value={entry.name}
            problem={problems.get(entry.id)}
            readOnly={busy}
            className={styles.cellInput}
            data-focus={`${entry.id}-name`}
            onValue={(name) => update(entry, { name })}
          />
        ),
    },
    {
      id: 'type',
      header: 'Type',
      looks: ['nowrap'],
      className: styles.editorCell,
      cell: (entry) =>
        entry.original !== null ? (
          entry.type
        ) : (
          <Select
            label={`Type of ${entryLabel(entry)}`}
            hideLabel
            options={TYPE_OPTIONS}
            value={entry.type}
            onChange={(type: AttributeType) => update(entry, { type })}
            isPending={busy}
          />
        ),
    },
    ...keys.map((key, index) => ({
      id: key,
      header: KEY_HEADERS[key].header,
      className: styles.editorCell,
      cell: (entry: DraftEntry) => {
        if (!entry.removed) return input(key, entry)
        // A removed entry says so, in words, in its first column of values.
        return index === 0 && <span className={styles.note}>(removed)</span>
      },
    })),
    {
      id: 'actions',
      header: <VisuallyHidden>Actions</VisuallyHidden>,
      className: styles.editorCell,
      // Remove, or for an entry removed already, Undo, each giving the focus to the other.
      cell: (entry) => {
        const undo = entry.removed
        return (
          <ActionButton
            aria-label={`${undo ? 'Undo removing' : 'Remove'} ${entryLabel(entry)}`}
            busy={busy}
            data-focus={`${entry.id}-${undo ? 'undo' : 'remove'}`}
            onClick={() =>
              undo
                ? change((draft) => restoreEntry(draft, list, entry.id), `${entry.id}-remove`)
                : change((draft) => removeEntry(draft, list, entry.id), afterRemoving(entry))
            }
          >
            {undo ? 'Undo' : '×'}
          </ActionButton>
        )
      },
    },
  ]

  const itemKeys = useMemo(() => entries.map(rowKey), [entries])
  const labelOf = (key: string) => entryLabel(entries.find((entry) => rowKey(entry) === key)!)
  // Once dropped, the entry's grip keeps the focus (see `Reorderable`).
  const onMove = (key: string, target: string) =>
    change((draft) => moveEntryTo(draft, list, Number(key), Number(target)))

  return (
    <section aria-label={heading}>
      <Reorderable keys={itemKeys} labelOf={labelOf} onMove={onMove} busy={busy}>
        <SchemaList
          list={list}
          columns={columns}
          rows={entries}
          rowKey={rowKey}
          useRowProps={useEntryRowProps}
        />
      </Reorderable>
      <ActionButton
        className={styles.addEntry}
        busy={busy}
        data-focus={`add-${list}`}
        onClick={() => {
          const entry = newEntry(list)
          change((draft) => addEntry(draft, list, entry), `${entry.id}-name`)
        }}
      >
        + Add {noun}
      </ActionButton>
    </section>
  )
})

const rowKey = (entry: DraftEntry) => String(entry.id)

/** An entry's row is where another entry of its list is dropped, unless it is removed (TS7). */
function useEntryRowProps(
  entry: DraftEntry,
  element: RefObject<HTMLTableRowElement | null>,
): HTMLAttributes<HTMLTableRowElement> {
  return useReorderTarget({ itemKey: rowKey(entry), element, isDisabled: entry.removed })
}

interface SuiteFieldsProps {
  /** The suite's project: its label, or the dropdown of the project to move the suite to. */
  project: ReactNode
  name: string
  /** Why the name is refused, if it is. */
  nameProblem: string | undefined
  onName(name: string): void
  nameRef?: Ref<HTMLInputElement>
  displayName: string
  onDisplayName(displayName: string): void
  defaultBranch: string
  onDefaultBranch(defaultBranch: string): void
  /** The suite whose named branches the default branch's input suggests: none when creating one. */
  branchesOf?: SuiteRef
  readOnly: boolean
}

/**
 * The editor's suite, laid out as the viewer's (TS7): its project, and the inputs of its name,
 * checked as it is typed, and of its display name and default branch, free text, which the server
 * checks. When editing a suite, the default branch's input suggests the suite's named branches.
 */
export function SuiteFields({
  project,
  name,
  nameProblem,
  onName,
  nameRef,
  displayName,
  onDisplayName,
  defaultBranch,
  onDefaultBranch,
  branchesOf,
  readOnly,
}: SuiteFieldsProps) {
  return (
    <SuiteBox
      project={project}
      name={
        <NameInput
          label="Name"
          className={styles.suiteInput}
          value={name}
          problem={nameProblem}
          ref={nameRef}
          readOnly={readOnly}
          onValue={onName}
        />
      }
      displayName={
        <NameInput
          label="Display name"
          className={styles.suiteInput}
          value={displayName}
          problem={undefined}
          spellCheck
          readOnly={readOnly}
          onValue={onDisplayName}
        />
      }
      defaultBranch={
        branchesOf === undefined ? (
          <NameInput
            label="Default branch"
            className={styles.suiteInput}
            value={defaultBranch}
            problem={undefined}
            readOnly={readOnly}
            onValue={onDefaultBranch}
          />
        ) : (
          <DefaultBranchInput
            suite={branchesOf}
            text={defaultBranch}
            onChange={onDefaultBranch}
            readOnly={readOnly}
          />
        )
      }
    />
  )
}

/**
 * The input of an existing suite's default branch, which suggests the suite's named branches, and
 * warns below it when its text is none of them, even the stored default branch (TS7).
 */
function DefaultBranchInput({
  suite,
  text,
  onChange,
  readOnly,
}: {
  suite: SuiteRef
  text: string
  onChange(text: string): void
  readOnly: boolean
}) {
  // The input and its note must agree on these.
  const shared = { suite, noteId: useId() }
  // Where Retry leaves the focus, as the button goes while the branches are listed again.
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <>
      <BranchCombobox
        {...shared}
        label="Default branch"
        text={text}
        onChange={onChange}
        isReadOnly={readOnly}
        inputRef={inputRef}
        className={styles.suiteInput}
      />
      <BranchNote {...shared} text={text} onRetry={() => inputRef.current?.focus()}>
        <Warning>{UNLISTED_DEFAULT_BRANCH}</Warning>
      </BranchNote>
    </>
  )
}

interface NameProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  /** The input's accessible name, unless a `<label>` gives it one. */
  label?: string
  value: string
  /** Why the name is refused, if it is. */
  problem: string | undefined
  onValue(value: string): void
  'data-focus'?: string
  ref?: Ref<HTMLInputElement>
}

/**
 * The input of a name, or of a URL, that the schema editor checks as it is typed: when refused, it
 * has the red halo, and the reason on hover and for assistive technology (TS7, AR11). Not limited
 * in length, so that a name too long is refused rather than cut short.
 */
export function NameInput({ label, problem, onValue, ...props }: NameProps) {
  const problemId = useId()
  const describedBy = [props['aria-describedby'], problem === undefined ? undefined : problemId]
  return (
    <>
      <input
        type="text"
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        {...props}
        aria-invalid={problem !== undefined || undefined}
        aria-describedby={describedBy.filter(Boolean).join(' ') || undefined}
        title={problem}
        onChange={(event) => onValue(event.target.value)}
      />
      {problem !== undefined && <VisuallyHidden id={problemId}>{problem}</VisuallyHidden>}
    </>
  )
}
