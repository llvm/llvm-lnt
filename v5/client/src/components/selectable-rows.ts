import type { MouseEvent } from 'react'

/**
 * Handles a press on a row whose text can be selected, but which a click acts on (AR10). A press
 * with the primary button clears the text selected, so that any text selected once its click comes
 * was selected by this press (see `endsSelection`). A right press, or a Ctrl-click, which opens the
 * context menu on macOS, keeps it, for the menu to copy.
 */
export function pressRow(event: MouseEvent): void {
  if (event.button === 0 && !event.ctrlKey) window.getSelection()?.removeAllRanges()
}

/**
 * Handles a press on a row of a list with range selection, as `pressRow` does (AR10). With Shift
 * held, or as the second press of a double-click, it selects no text either, since its click acts
 * on the rows.
 */
export function pressRangeRow(event: MouseEvent): void {
  pressRow(event)
  if (event.shiftKey || event.detail > 1) event.preventDefault()
}

/**
 * Whether a click on the row ends a drag that selected text, so it acts on no row (AR10). Relies on
 * `pressRow` having cleared the selection when the row was pressed.
 */
export function endsSelection(): boolean {
  return Boolean(window.getSelection()?.toString())
}
