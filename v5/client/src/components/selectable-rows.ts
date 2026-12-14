import type { MouseEvent } from 'react'

/**
 * A press on a row of a list that a click on a row acts on, but whose text can be selected (AR10).
 * A press with the primary button clears the text selected, so that any text selected when its
 * click comes was selected by this press (see `endsSelection`). A right press, or a Ctrl-click,
 * which opens the context menu on macOS, keeps it, for the menu to copy. With Shift held, or as the
 * second press of a double-click, the press selects no text, since its click acts on the rows.
 */
export function pressRow(event: MouseEvent): void {
  if (event.button === 0 && !event.ctrlKey) window.getSelection()?.removeAllRanges()
  if (event.shiftKey || event.detail > 1) event.preventDefault()
}

/**
 * Whether a click on a row whose presses `pressRow` handles ends selecting text, by dragging across
 * it, which then acts on no row (AR10).
 */
export function endsSelection(): boolean {
  return Boolean(window.getSelection()?.toString())
}
