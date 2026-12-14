import { createContext, memo, useContext, type ReactNode } from 'react'
import { VisuallyHidden } from 'react-aria-components'
import ReactMarkdown, { type Components, type UrlTransform } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import { isWebUrl } from '../format'
import { NEW_TAB } from '../repository'
import tableStyles from './data-table.module.css'
import styles from './markdown.module.css'

// GitHub's dialect, where a single newline is a line break, as in a GitHub comment.
const PLUGINS = [remarkGfm, remarkBreaks]

/** Whether what renders is within a link, where an image must not be another one. */
const InLink = createContext(false)

/** A link to `href`, in a new tab, as AR6 opens one. */
function WebLink({ href, title, children }: { href: string; title?: string; children: ReactNode }) {
  return (
    <a href={href} title={title} {...NEW_TAB}>
      {children}
    </a>
  )
}

const H6: Components['h6'] = ({ children }) => <h6>{children}</h6>

// Each override takes only the props it needs, rather than spread them all, which would put the
// hast node react-markdown passes along on the DOM element. Raw HTML needs no override: without a
// plugin to parse it, react-markdown shows it as text.
const COMPONENTS: Components = {
  // A link whose URL `urlTransform` dropped is its text alone, and one within the notes, which only
  // a footnote's links to and from its note are, stays in the page.
  a: ({ href, title, id, className, children, ...props }) => (
    <InLink value={true}>
      {href === undefined ? (
        children
      ) : (
        <a
          href={href}
          title={title}
          id={id}
          className={className}
          aria-describedby={props['aria-describedby']}
          aria-label={props['aria-label']}
          {...(href.startsWith('#') ? {} : NEW_TAB)}
        >
          {children}
        </a>
      )}
    </InLink>
  ),
  img: Image,
  // Below the Notes heading (an h2), whatever level the notes give them.
  h1: ({ children }) => <h3>{children}</h3>,
  // The footnotes' label, an h2 whose id the references point to, is for assistive technology
  // alone, as on GitHub.
  h2: ({ id, children }) =>
    id === 'footnote-label' ? (
      <VisuallyHidden elementType="h4" id={id}>
        {children}
      </VisuallyHidden>
    ) : (
      <h4>{children}</h4>
    ),
  h3: ({ children }) => <h5>{children}</h5>,
  h4: H6,
  h5: H6,
  // As the app's tables look (AR5), scrolling sideways rather than widening the page.
  table: ({ children }) => (
    <div className={styles.scroller}>
      <table className={tableStyles.table}>{children}</table>
    </div>
  ),
  // A column's alignment comes as a style.
  th: ({ style, children }) => (
    <th className={tableStyles.header} style={style}>
      {children}
    </th>
  ),
  td: ({ style, children }) => (
    <td className={tableStyles.cell} style={style}>
      {children}
    </td>
  ),
}

/**
 * An image, never loaded, so that showing it fetches nothing from another host: a link to it,
 * named by its alternative text, or else by its URL. Within a link, or when its URL was dropped,
 * its alternative text alone.
 */
function Image({ src, alt, title }: { src?: string | Blob; alt?: string; title?: string }) {
  const inLink = useContext(InLink)
  const url = typeof src === 'string' ? src : undefined
  if (inLink || url === undefined) return alt
  return (
    <WebLink href={url} title={title}>
      {alt || url}
    </WebLink>
  )
}

/**
 * Keep only the web URLs (AR6) that links and images lead to, and the links of footnotes; any other
 * is dropped.
 */
const webUrlsOnly: UrlTransform = (url, _, node) => {
  // A footnote's links to and from its note, which react-markdown marks, rather than any link that
  // the notes write in the page.
  const { dataFootnoteRef, dataFootnoteBackref } = node.properties
  if (dataFootnoteRef !== undefined || dataFootnoteBackref !== undefined) {
    return url.startsWith('#') ? url : null
  }
  return isWebUrl(url) ? url : null
}

/**
 * `text` rendered as Markdown (DT4): CommonMark with GitHub's extensions, where a single newline
 * is a line break. Raw HTML shows as text, only `http` and `https` URLs become links, which open in
 * a new tab, besides a footnote's links within the notes, and images are links rather than loaded.
 * Memoized, so that the notes are parsed again only when they change.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className={styles.markdown}>
      <ReactMarkdown
        remarkPlugins={PLUGINS}
        components={COMPONENTS}
        urlTransform={webUrlsOnly}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
