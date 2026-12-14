import type { UserEvent } from '@testing-library/user-event'

/** Drag across the whole text of `element`, selecting it, as a user copying it would (AR26). */
export async function dragAcross(user: UserEvent, element: Element) {
  await user.pointer([
    { keys: '[MouseLeft>]', target: element, offset: 0 },
    { target: element, offset: element.textContent.length },
    { keys: '[/MouseLeft]' },
  ])
}

/** The text selected on the page. */
export function selectedText(): string {
  return window.getSelection()?.toString() ?? ''
}
