/** Selecting text with the mouse, as a user copying it would (AR10). */

import type { Locator, Page } from '@playwright/test'

/**
 * Points in the viewport just inside the left and right ends of `element`'s text, at mid-height,
 * once it is scrolled into view. The text must fit on one line.
 */
async function textEnds(element: Locator) {
  await element.scrollIntoViewIfNeeded()
  const { left, right, top, bottom } = await element.evaluate((node) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const { left, right, top, bottom } = range.getBoundingClientRect()
    return { left, right, top, bottom }
  })
  const y = (top + bottom) / 2
  return { left: { x: left + 1, y }, right: { x: right - 1, y } }
}

/** Drag the mouse across the whole of `element`'s text, which selects it. */
export async function dragAcross(element: Locator) {
  const { left, right } = await textEnds(element)
  const mouse = element.page().mouse
  await mouse.move(left.x, left.y)
  await mouse.down()
  await mouse.move(right.x, right.y, { steps: 5 })
  await mouse.up()
}

/** Click the middle of `element`'s text. */
export async function clickText(element: Locator) {
  const { left, right } = await textEnds(element)
  await element.page().mouse.click((left.x + right.x) / 2, left.y)
}

/** The text selected on `page`. */
export function selectedText(page: Page) {
  return page.evaluate(() => window.getSelection()?.toString() ?? '')
}
