import type { ContextType, MouseEvent } from 'react'
import type { ComboBoxStateContext } from 'react-aria-components'

/**
 * Handles a click anywhere in a combobox's field: one in its input, unless read-only, opens the list
 * but never closes it, so that placing the caret or selecting text leaves it open (AR14). One on its
 * clear button, or anywhere else in the field, is ignored.
 */
export function openOnClick(
  state: ContextType<typeof ComboBoxStateContext>,
  event: MouseEvent,
) {
  const { target } = event
  if (state && !state.isOpen && target instanceof HTMLInputElement && !target.readOnly) {
    state.open(null, 'manual')
  }
}
