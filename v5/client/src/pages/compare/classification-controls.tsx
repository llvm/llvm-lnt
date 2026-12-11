import {
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type RefObject,
} from 'react'
import { Button, Dialog, DialogTrigger, VisuallyHidden } from 'react-aria-components'
import { HelpLabel } from '../../components/help-label'
import { Popover } from '../../components/popover'
import { Select } from '../../components/select'
import { SEARCH_DELAY_MS } from '../../components/suggestions'
import { parseNumber } from '../../format'
import { needing } from './columns'
import type { FilterKey, ReplicateKind } from './comparison'
import {
  appliedFilters,
  CONFIDENCES,
  FILTER_PARAMS,
  filterSettings,
  type Settings,
} from './settings'
import shared from '../../components/dropdown.module.css'
import styles from './compare.module.css'

interface Filter {
  key: FilterKey
  label: string
  /** What the filter does, said on hover. */
  help: string
  /** The values the filter accepts, both included, and its value until the user gives another. */
  min: number
  max: number
  initial: number
}

/** The filters (CP1). */
const FILTERS: Filter[] = [
  {
    key: 'deltaPct',
    label: '|Delta %| at least',
    help: 'Leaves out the tests that can be compared whose absolute Delta % is below this.',
    min: 0,
    max: Infinity,
    initial: 1,
  },
  {
    key: 'pValue',
    label: 'P-value at most',
    help:
      "Leaves out the tests that can be compared whose p-value, from Welch's t-test on the logs " +
      "of the runs' values, or of the samples when every selected run declares them " +
      'independent, is above this, and those without one: with fewer than 2 of those on a side, ' +
      'or one of 0 or less.',
    min: 0,
    max: 1,
    initial: 0.05,
  },
  {
    key: 'abs',
    label: 'Absolute at least',
    help:
      'Leaves out the tests that can be compared whose two values are both below this in ' +
      "absolute value, in the metric's unit.",
    min: 0,
    max: Infinity,
    initial: 0,
  },
]

const MARGIN_HELP =
  'How large a change must be to matter, as a ratio: with 5%, beyond ×1.05 or ÷1.05. A test is ' +
  'unchanged when the confidence interval of its change is under the margin, improved or ' +
  'regressed when it is over it, and inconclusive when it may or may not exceed it.'

const CONFIDENCE_HELP =
  "The confidence level of the interval of each test's change, which the margin classifies the " +
  'test by. A higher one leaves more tests inconclusive.'

/**
 * Why the P-value filter is disabled while the replicates are the runs' values and a side has fewer
 * than 2 selected runs (CP1): `replicates` says whether some selected run declares its samples
 * independent, which the reason then says not every one does.
 */
function noPValues(replicates: ReplicateKind): string {
  return `${needing('Disabled: a p-value needs at least 2 selected runs on each side', replicates)}.`
}

/** Why each control that does not apply to an exact comparison is disabled (CP1). */
const EXACT = 'Disabled: a deterministic metric is compared exactly'
const EXACT_REASONS = {
  margin: `${EXACT}, without a margin.`,
  confidence: `${EXACT}, without confidence intervals.`,
  inconclusive: 'Disabled: no test of a deterministic metric is inconclusive.',
  pValue: `${EXACT}, without p-values.`,
}

const CONFIDENCE_OPTIONS = CONFIDENCES.map((value) => ({ value, label: `${value}%` }))

type Classification = Pick<
  Settings,
  | 'margin'
  | 'confidence'
  | 'hide_unchanged'
  | 'hide_inconclusive'
  | (typeof FILTER_PARAMS)[FilterKey]
>

interface Props {
  settings: Classification
  update(changes: Partial<Classification>): void
  /** Whether a test can have a p-value, without which the P-value filter is disabled. */
  pValues: boolean
  /** What the comparison's replicates are, which the P-value filter's reason names. */
  replicates: ReplicateKind
  /**
   * Whether the comparison is exact (CP2 "Exact comparison"), which disables the margin, the
   * confidence, "Hide inconclusive" and the P-value filter, keeping their settings.
   */
  exact: boolean
}

/**
 * How the tests are classified, and which are shown (CP1): the margin and the confidence level,
 * "Hide unchanged" and "Hide inconclusive", and the "Filters" button, which opens the filters in a
 * panel below it, each enabled with its checkbox, and its value typed.
 */
export function ClassificationControls({ settings, update, pValues, replicates, exact }: Props) {
  // The value of each filter as the panel last closed, which a disabled filter opens on again: the
  // URL holds only those of the enabled filters.
  const kept = useRef<KeptValues>({})
  const filters = filterSettings(settings)
  const applied = appliedFilters(filters, pValues)
  const applying = FILTERS.filter((filter) => applied[filter.key] !== null).length
  const ifExact = (reason: string) => (exact ? reason : undefined)
  const pValueReason =
    ifExact(EXACT_REASONS.pValue) ?? (pValues ? undefined : noPValues(replicates))
  return (
    <div className={styles.classification}>
      <MarginInput
        value={settings.margin}
        reason={ifExact(EXACT_REASONS.margin)}
        onChange={(margin) => update({ margin })}
      />
      <Select
        label="Confidence"
        help={CONFIDENCE_HELP}
        options={CONFIDENCE_OPTIONS}
        value={settings.confidence}
        isDisabled={exact}
        title={ifExact(EXACT_REASONS.confidence)}
        onChange={(confidence) => update({ confidence })}
      />
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={settings.hide_unchanged}
          onChange={(event) => update({ hide_unchanged: event.target.checked })}
        />
        Hide unchanged
      </label>
      <HideInconclusive
        checked={settings.hide_inconclusive}
        reason={ifExact(EXACT_REASONS.inconclusive)}
        onChange={(checked) => update({ hide_inconclusive: checked })}
      />
      <DialogTrigger>
        <Button>
          Filters{applying > 0 ? ` (${applying})` : ''} <span aria-hidden="true">▾</span>
        </Button>
        <Popover placement="bottom start">
          <Dialog className={styles.filters} aria-label="Filters">
            {FILTERS.map((filter) => (
              <FilterInput
                key={filter.key}
                filter={filter}
                value={filters[filter.key]}
                reason={filter.key === 'pValue' ? pValueReason : undefined}
                kept={kept}
                onChange={(value) => update({ [FILTER_PARAMS[filter.key]]: value })}
              />
            ))}
          </Dialog>
        </Popover>
      </DialogTrigger>
    </div>
  )
}

/**
 * The text typed for a number between `min` and `max`, both included, starting from `start`, and
 * the last valid value typed: while the text is not a valid value, its input shows the red halo
 * (AR11), and the last valid value stays in use.
 */
function useNumberText(start: number, min: number, max: number) {
  const [text, setText] = useState(String(start))
  const [valid, setValid] = useState(start)
  const parse = (value: string) => parseNumber(value.trim(), min, max)
  const onText = (value: string) => {
    setText(value)
    const parsed = parse(value)
    if (parsed !== undefined) setValid(parsed)
  }
  const range = max === Infinity ? `at least ${min}` : `between ${min} and ${max}`
  return { text, valid, invalid: parse(text) === undefined, onText, why: `A number ${range}.` }
}

/** The input of a number typed (see `useNumberText`), saying on hover why it is disabled. */
function NumberInput({
  typed: { text, invalid, onText, why },
  reason,
  ...attributes
}: { typed: ReturnType<typeof useNumberText>; reason?: string } & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'disabled'
>) {
  return (
    <input
      type="text"
      inputMode="decimal"
      className={styles.numberInput}
      value={text}
      aria-invalid={invalid || undefined}
      title={reason ?? (invalid ? why : undefined)}
      onChange={(event) => onText(event.target.value)}
      {...attributes}
    />
  )
}

/**
 * Calls `apply` once typing pauses, rather than at each keystroke, which would apply the values
 * typed on the way, such as 0 on the way to 0.05, unless `valid`, the value typed, is `value`, the
 * value in use, already, or `enabled` is false.
 */
function useApplyOnPause(valid: number, value: number | null, enabled: boolean, apply: () => void) {
  // The latest `apply`, which a render of the page passes anew without restarting the pause.
  const latest = useRef(apply)
  useEffect(() => {
    latest.current = apply
  })
  useEffect(() => {
    if (!enabled || valid === value) return
    const timer = setTimeout(() => latest.current(), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [enabled, valid, value])
}

/**
 * Why a control is disabled, if it is, for assistive technology: `hidden`, the reason, whose `id`
 * `describedBy` names, followed by `others`. On hover, an element wrapping the control says it in
 * its title, since a disabled control may not show its own.
 */
function useReason(reason: string | undefined, ...others: string[]) {
  const reasonId = useId()
  const id = reason === undefined ? undefined : reasonId
  const ids = id === undefined ? others : [id, ...others]
  return {
    id,
    describedBy: ids.length === 0 ? undefined : ids.join(' '),
    hidden: reason !== undefined && (
      <VisuallyHidden elementType="span" id={reasonId}>
        {reason}
      </VisuallyHidden>
    ),
  }
}

/**
 * The margin (CP1), a percentage of at least 0, typed in an input, which is disabled, saying why,
 * while `reason` is given.
 */
function MarginInput({
  value,
  reason,
  onChange,
}: {
  value: number
  reason?: string
  onChange(value: number): void
}) {
  const typed = useNumberText(value, 0, Infinity)
  useApplyOnPause(typed.valid, value, true, () => onChange(typed.valid))
  const labelId = useId()
  const helpId = useId()
  const why = useReason(reason, helpId)
  return (
    <div className={shared.root}>
      <HelpLabel id={labelId} help={MARGIN_HELP}>
        Margin
      </HelpLabel>
      <span className={styles.margin} title={reason}>
        <NumberInput
          typed={typed}
          aria-labelledby={labelId}
          aria-describedby={why.describedBy}
          disabled={reason !== undefined}
          reason={reason}
        />
        %
      </span>
      <VisuallyHidden elementType="span" id={helpId}>
        {MARGIN_HELP}
      </VisuallyHidden>
      {why.hidden}
    </div>
  )
}

/** "Hide inconclusive" (CP1), disabled, saying why, while `reason` is given. */
function HideInconclusive({
  checked,
  reason,
  onChange,
}: {
  checked: boolean
  reason?: string
  onChange(checked: boolean): void
}) {
  const why = useReason(reason)
  // The reason apart from the label, which would otherwise make it part of the checkbox's name.
  return (
    <>
      <label className={styles.checkbox} title={reason}>
        <input
          type="checkbox"
          checked={checked}
          disabled={reason !== undefined}
          aria-describedby={why.describedBy}
          onChange={(event) => onChange(event.target.checked)}
        />
        Hide inconclusive
      </label>
      {why.hidden}
    </>
  )
}

type KeptValues = Partial<Record<FilterKey, number>>

interface FilterProps {
  filter: Filter
  /** The filter's value, or null while it is disabled. */
  value: number | null
  /**
   * Why the filter cannot be used for now, if it cannot: its checkbox and its value are then
   * disabled, saying why on hover and to assistive technology, but keep their setting.
   */
  reason?: string
  /** Each filter's value as the panel last closed (see `ClassificationControls`). */
  kept: RefObject<KeptValues>
  /** Called with the filter's value once it changes, or null once it is disabled. */
  onChange(value: number | null): void
}

/**
 * A filter: its checkbox, and its value, typed in an input, which is disabled while the filter is.
 * A valid value is applied once typing pauses, or as the panel closes, if that is sooner.
 */
function FilterInput({ filter, value, reason, kept, onChange }: FilterProps) {
  const start = value ?? kept.current[filter.key] ?? filter.initial
  const typed = useNumberText(start, filter.min, filter.max)
  const { valid } = typed
  const enabled = value !== null
  const labelId = useId()
  const helpId = useId()
  useApplyOnPause(valid, value, enabled, () => onChange(valid))
  // What closing the panel does: keep the filter's value, and apply it if it is the value typed,
  // while typing has not paused since.
  const close = useRef(() => {})
  useEffect(() => {
    close.current = () => {
      kept.current[filter.key] = valid
      if (enabled && valid !== value) onChange(valid)
    }
  })
  useEffect(() => () => close.current(), [])

  const why = useReason(reason, helpId)
  return (
    <>
      <span className={styles.filterLabel} title={reason}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={reason !== undefined}
          aria-labelledby={labelId}
          aria-describedby={why.describedBy}
          onChange={(event) => onChange(event.target.checked ? valid : null)}
        />
        <HelpLabel id={labelId} help={filter.help}>
          {filter.label}
        </HelpLabel>
        <VisuallyHidden elementType="span" id={helpId}>
          {filter.help}
        </VisuallyHidden>
        {why.hidden}
      </span>
      <NumberInput
        typed={typed}
        aria-label={`${filter.label} threshold`}
        aria-describedby={why.id}
        disabled={!enabled || reason !== undefined}
        reason={reason}
      />
    </>
  )
}
