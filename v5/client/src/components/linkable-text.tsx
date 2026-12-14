import { VisuallyHidden } from 'react-aria-components'
import { isWebUrl, truncate } from '../format'

interface Props {
  text: string
  /** Cut it to at most this many characters, whole on hover and to assistive technology. */
  max?: number
}

/**
 * A regression's bug, or a field's value (AR6): a link opening in a new tab when it is a web URL,
 * and plain text otherwise, since the API stores whatever string it is given, and a link must not
 * run a `javascript:` one.
 */
export function LinkableText({ text, max }: Props) {
  const shown = max === undefined ? text : truncate(text, max)
  // Assistive technology reads the whole text in place of the cut one.
  const content =
    shown === text ? (
      text
    ) : (
      <>
        <span title={text} aria-hidden="true">
          {shown}
        </span>
        <VisuallyHidden elementType="span">{text}</VisuallyHidden>
      </>
    )
  if (!isWebUrl(text)) return content
  const trimmed = text.trim()
  return (
    <a href={trimmed} target="_blank" rel="noopener noreferrer">
      {content}
    </a>
  )
}
