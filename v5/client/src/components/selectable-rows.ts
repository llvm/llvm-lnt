import type { MouseEvent } from 'react'

/**
 * Handles a press on a row whose text can be selected, but which a click acts on (AR26). A press
 * with the primary button clears the text selected, so that any text selected once its click comes
 * was selected by this press (see `endsSelection`). A right press, or a Ctrl-click, which opens the
 * context menu on macOS, keeps it, for the menu to copy. A row whose click ignores some presses,
 * such as modified ones, may leave them out, to keep the text selected.
 */
export function pressRow(event: MouseEvent): void {
  if (event.button === 0 && !event.ctrlKey) window.getSelection()?.removeAllRanges()
}

/**
 * Handles a press on a row of a list with range selection (AR10), as `pressRow` does. With Shift
 * held, or as the second press of a double-click, it selects no text either, since its click acts
 * on the rows (AR26).
 */
export function pressRangeRow(event: MouseEvent): void {
  pressRow(event)
  if (event.shiftKey || event.detail > 1) event.preventDefault()
}

/**
 * Whether a click on the row ends a drag that selected text, so it acts on no row (AR26). Relies on
 * `pressRow` having cleared the selection when the row was pressed.
 */
export function endsSelection(): boolean {
  return Boolean(window.getSelection()?.toString())
}
