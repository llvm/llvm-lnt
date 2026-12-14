/**
 * What is true of a suite schema's three lists and its repository (D4), whether a page views them or
 * edits them: what each is called, which keys it accepts, and which names it reserves.
 */

import type { Schemas } from '../../../api/client'
import type { Repository, UrlKey } from '../../../repository'
import { NUMERIC_TYPES } from '../../../schema'

export type ListName = 'metrics' | 'commit_fields' | 'machine_fields'
export type AttributeType = Schemas['AttributeType']

/** The three lists, in the order a schema has them. */
export const LISTS: readonly ListName[] = ['metrics', 'commit_fields', 'machine_fields']

export const TYPES: readonly AttributeType[] = ['real', 'integer', 'text', 'datetime']

const TEXT_KEYS = ['display_name', 'unit', 'unit_abbrev'] as const
type TextKey = (typeof TEXT_KEYS)[number]
export type FlagKey =
  | 'bigger_is_better'
  | 'dashboard'
  | 'deterministic'
  | 'searchable'
  | 'display'
  | 'listed'
export type PresentationKey = TextKey | FlagKey

export function isTextKey(key: PresentationKey): key is TextKey {
  return (TEXT_KEYS as readonly string[]).includes(key)
}

/**
 * The flags that only some types can set (D3): those types, what they are called, and what the
 * flag makes an entry, as the editor says why it is disabled for the others.
 */
const FLAG_TYPES: Partial<
  Record<FlagKey, { types: readonly AttributeType[]; kind: string; role: string }>
> = {
  dashboard: { types: NUMERIC_TYPES, kind: 'numeric', role: 'on the Dashboard' },
  deterministic: { types: NUMERIC_TYPES, kind: 'numeric', role: 'deterministic' },
  searchable: { types: ['text'], kind: 'text', role: 'searchable' },
  display: { types: ['text'], kind: 'text', role: 'the display field' },
}

/** Whether an entry of type `type` can set the flag `key`. */
export function flagAllowed(key: FlagKey, type: AttributeType): boolean {
  return FLAG_TYPES[key]?.types.includes(type) ?? true
}

/** Why an entry of `list` of type `type` cannot set the flag `key`, if it cannot. */
export function flagProblem(list: ListName, key: FlagKey, type: AttributeType): string | undefined {
  const rule = FLAG_TYPES[key]
  if (rule === undefined || flagAllowed(key, type)) return undefined
  return `Only a ${rule.kind} ${LIST_INFO[list].noun} can be ${rule.role}.`
}

/**
 * Each presentation key's column header, in the viewer and the editor alike, and what the editor's
 * input of it is, in the input's accessible name.
 */
export const KEY_HEADERS: Record<PresentationKey, { header: string; label: string }> = {
  display_name: { header: 'Display Name', label: 'Display name' },
  unit: { header: 'Unit', label: 'Unit' },
  unit_abbrev: { header: 'Abbrev', label: 'Unit abbreviation' },
  bigger_is_better: { header: 'Bigger is Better', label: 'Bigger is better' },
  dashboard: { header: 'Dashboard', label: 'On the Dashboard' },
  deterministic: { header: 'Deterministic', label: 'Deterministic' },
  searchable: { header: 'Searchable', label: 'Searchable' },
  display: { header: 'Display', label: 'Display' },
  listed: { header: 'Listed', label: 'Listed' },
}

interface ListInfo {
  /** The list's heading, in the viewer and the editor alike (TS6, TS7). */
  heading: string
  /** The accessible name of the list's table. */
  label: string
  /** What an entry of the list is called, in labels and messages. */
  noun: string
  /** The presentation keys the list accepts (D4), in the order the viewer shows them. */
  keys: readonly PresentationKey[]
  /** The type a new entry starts with: the commonest one. */
  type: AttributeType
  /**
   * The names D4's rule allows but the list does not: the built-in columns of the tables its entries
   * become columns of (D5).
   */
  reserved: readonly string[]
}

export const LIST_INFO: Record<ListName, ListInfo> = {
  metrics: {
    heading: 'Metrics',
    label: 'Metrics',
    noun: 'metric',
    keys: ['display_name', 'unit', 'unit_abbrev', 'bigger_is_better', 'dashboard', 'deterministic'],
    type: 'real',
    reserved: ['machine_id', 'repetition', 'run_id', 'test_id'],
  },
  commit_fields: {
    heading: 'Commit Fields',
    label: 'Commit fields',
    noun: 'commit field',
    keys: ['display_name', 'searchable', 'display', 'listed'],
    type: 'text',
    reserved: [
      'branch',
      'commit',
      'delete_after_inactive_days',
      'first_seen_at',
      'id',
      'ordinal',
      'tag',
    ],
  },
  machine_fields: {
    heading: 'Machine Fields',
    label: 'Machine fields',
    noun: 'machine field',
    keys: ['display_name', 'searchable', 'listed'],
    type: 'text',
    reserved: [
      'delete_after_inactive_days',
      'display_name',
      'first_seen_at',
      'id',
      'name',
      'tracked',
    ],
  },
}

export type RepositoryKey = keyof Repository

/** The repository's keys, in the order a schema has them. */
export const REPOSITORY_KEYS: readonly RepositoryKey[] = ['label', 'commit_url', 'range_url']

/** What each of the repository's keys is called, in the viewer and the editor alike (TS6, TS7). */
export const REPOSITORY_HEADERS: Record<RepositoryKey, string> = {
  label: 'Label',
  commit_url: 'Commit URL',
  range_url: 'Range URL',
}

/** The repository's URL templates. */
export const URL_KEYS: readonly UrlKey[] = ['commit_url', 'range_url']

export function isUrlKey(key: RepositoryKey): key is UrlKey {
  return (URL_KEYS as readonly string[]).includes(key)
}
