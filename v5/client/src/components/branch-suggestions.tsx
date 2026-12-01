import { useMemo, type ComponentProps, type ReactNode } from 'react'
import { useNamedBranches } from '../api/commits'
import type { SuiteRef } from '../api/suites'
import { ErrorMessage } from './feedback'
import type { Suggestion } from './suggestions'
import { TextCombobox } from './text-combobox'

interface NoteProps {
  suite: SuiteRef
  /** The id of the note. */
  noteId: string
  /** A branch that is not one of the suite's but needs no note, if any. */
  exempt?: string | null
}

/**
 * Whether the note about `text` shows: once the suite's named branches `names` are listed, while
 * `text`, trimmed, is not empty, nor `exempt`, nor one of them.
 */
function noted(names: readonly string[] | undefined, text: string, exempt?: string | null) {
  const term = text.trim()
  return names !== undefined && term !== '' && term !== exempt && !names.includes(term)
}

/**
 * The input of any text that suggests the suite's named branches (AR14), and is described by its
 * `BranchNote` while that shows. Once listing them has failed, it suggests nothing: the note says
 * why.
 */
export function BranchCombobox({
  suite,
  noteId,
  exempt,
  ...props
}: NoteProps & Omit<ComponentProps<typeof TextCombobox>, 'suggestions' | 'describedBy'>) {
  const { names, error } = useNamedBranches(suite)
  const suggestions = useMemo(
    () => names?.map((name): Suggestion => ({ key: name, text: name })) ?? (error ? [] : undefined),
    [names, error],
  )
  return (
    <TextCombobox
      {...props}
      suggestions={suggestions}
      describedBy={noted(names, props.text, exempt) ? noteId : undefined}
    />
  )
}

/**
 * Below a `BranchCombobox` holding `text`: `children`, a note styled by the caller, while `text` is
 * none of the suite's named branches, or why they could not be listed, with Retry (AR7). `onRetry`
 * lets the caller put the focus back in the input.
 */
export function BranchNote({
  suite,
  noteId,
  exempt,
  text,
  onRetry,
  children,
}: NoteProps & { text: string; onRetry: () => void; children: ReactNode }) {
  const { names, error, retry } = useNamedBranches(suite)
  if (error !== null) {
    const again = () => {
      retry()
      onRetry()
    }
    return <ErrorMessage context="Could not list the branches" error={error} onRetry={again} />
  }
  if (!noted(names, text, exempt)) return null
  return <div id={noteId}>{children}</div>
}
