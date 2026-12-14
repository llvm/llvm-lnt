import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Markdown } from './markdown'

/** The element `text` renders into, as Markdown. */
function renderMarkdown(text: string) {
  return render(<Markdown text={text} />).container.firstElementChild as HTMLElement
}

function expectNewTab(link: HTMLElement, href: string) {
  expect(link).toHaveAttribute('href', href)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
}

describe('Markdown', () => {
  it('breaks a line at a single newline, and starts a paragraph at a blank line', () => {
    const root = renderMarkdown('Bisected.\nOnly x86.\n\nNext.')

    const paragraphs = root.querySelectorAll('p')
    expect(paragraphs).toHaveLength(2)
    expect(paragraphs[0].querySelectorAll('br')).toHaveLength(1)
    expect(paragraphs[0]).toHaveTextContent('Bisected. Only x86.')
    expect(paragraphs[1]).toHaveTextContent('Next.')
  })

  it("renders GitHub's extensions: tables, strikethrough and read-only task lists", () => {
    const root = renderMarkdown(
      [
        '| Machine | Change |',
        '| :------ | -----: |',
        '| linux   | +15%   |',
        '',
        '~~Fixed~~ Not fixed.',
        '',
        '- [x] Bisected',
        '- [ ] Fixed',
      ].join('\n'),
    )

    const table = within(root).getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual([
      'Machine',
      'Change',
    ])
    expect(within(table).getByRole('cell', { name: '+15%' })).toHaveStyle({ textAlign: 'right' })
    expect(root.querySelector('del')).toHaveTextContent('Fixed')
    const tasks = within(root).getAllByRole('checkbox')
    expect(tasks.map((task) => (task as HTMLInputElement).checked)).toEqual([true, false])
    for (const task of tasks) expect(task).toBeDisabled()
  })

  it('shows raw HTML as text', () => {
    const root = renderMarkdown(
      '<b>bold</b> <img src="https://example.com/x.png" onerror="alert(1)">\n\n' +
        '<script>alert(1)</script>',
    )

    expect(root).toHaveTextContent(
      '<b>bold</b> <img src="https://example.com/x.png" onerror="alert(1)"> <script>alert(1)</script>',
    )
    expect(root.querySelector('b, img, script')).toBeNull()
  })

  it.each([
    ['an inline link', '[the fix](HTTPS://example.com/fix)', 'the fix', 'HTTPS://example.com/fix'],
    ['an autolink', '<https://example.com/a>', 'https://example.com/a', 'https://example.com/a'],
    ['a bare URL', 'See https://example.com/b.', 'https://example.com/b', 'https://example.com/b'],
    ['a www. address', 'See www.example.com.', 'www.example.com', 'http://www.example.com'],
    ['a reference', '[the fix][1]\n\n[1]: https://example.com/c', 'the fix', 'https://example.com/c'],
  ])('makes %s to a web URL a link opening in a new tab', (_, text, name, href) => {
    renderMarkdown(text)

    expectNewTab(screen.getByRole('link', { name }), href)
  })

  it.each([
    ['a javascript: link', '[click](javascript:alert(1))', 'click'],
    ['an encoded javascript: link', '[click](&#106;avascript:alert(1))', 'click'],
    ['a javascript: reference', '[click][1]\n\n[1]: javascript:alert(1)', 'click'],
    ['a javascript: autolink', '<javascript:alert(1)>', 'javascript:alert(1)'],
    ['a vbscript: link', '[click](vbscript:msgbox(1))', 'click'],
    ['a data: link', '[click](data:text/html;base64,PHNjcmlwdD4=)', 'click'],
    ['a mailto: link', '[click](mailto:someone@example.com)', 'click'],
    ['a relative link', '[click](/projects)', 'click'],
    ['a fragment link', '[click](#top)', 'click'],
    ["a link to a footnote's note, written by hand", '[click](#user-content-fn-1)', 'click'],
  ])('shows %s as its text alone', (_, text, shown) => {
    const root = renderMarkdown(text)

    expect(root.textContent).toBe(shown)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows an email address as text', () => {
    const root = renderMarkdown('Ask someone@example.com.')

    expect(root).toHaveTextContent('Ask someone@example.com.')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows an image as a link to it, named by its alternative text or else its URL', () => {
    renderMarkdown('![the profile](https://example.com/a.png) ![](https://example.com/b.png)')

    expectNewTab(screen.getByRole('link', { name: 'the profile' }), 'https://example.com/a.png')
    expectNewTab(
      screen.getByRole('link', { name: 'https://example.com/b.png' }),
      'https://example.com/b.png',
    )
    expect(document.querySelector('img')).toBeNull()
  })

  it.each([
    ['a javascript: URL', '![the chart](javascript:alert(1))'],
    ['a data: URL', '![the chart](data:image/png;base64,iVBORw0KGgo=)'],
  ])('shows an image with %s as its alternative text alone', (_, text) => {
    const root = renderMarkdown(text)

    expect(root).toHaveTextContent(/^the chart$/)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(root.querySelector('img')).toBeNull()
  })

  it('shows an image within a link as its alternative text, within that link alone', () => {
    renderMarkdown('[![build](https://example.com/badge.svg)](https://example.com/ci)')

    expectNewTab(screen.getByRole('link', { name: 'build' }), 'https://example.com/ci')
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it.each([
    ['a javascript: URL', '[![build](https://example.com/badge.svg)](javascript:alert(1))'],
    ['a fragment', '[![build](https://example.com/badge.svg)](#top)'],
  ])('shows an image within a link to %s as its alternative text alone', (_, text) => {
    const root = renderMarkdown(text)

    expect(root).toHaveTextContent(/^build$/)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('links a footnote to its note and back, within the page, under a hidden label', () => {
    renderMarkdown('Slower.[^1]\n\n[^1]: Only on x86.')

    // The element in the page that `link` leads to.
    const target = (link: HTMLElement) =>
      document.getElementById(link.getAttribute('href')!.slice(1))!
    const reference = screen.getByRole('link', { name: '1' })
    const note = target(reference)
    expect(note).toHaveTextContent('Only on x86.')
    const back = within(note).getByRole('link', { name: /Back to reference 1/ })
    expect(target(back)).toBe(reference)
    for (const link of [reference, back]) expect(link).not.toHaveAttribute('target')
    // Named for assistive technology, which the reference points to, though hidden from view.
    const label = screen.getByRole('heading', { name: 'Footnotes' })
    expect(label.closest('[style*="clip"]')).not.toBeNull()
    expect(Number(label.tagName[1])).toBeGreaterThan(2)
    expect(reference).toHaveAccessibleDescription('Footnotes')
  })

  it('ranks its headings below the Notes heading, an h2', () => {
    renderMarkdown(['# 1', '## 2', '### 3', '#### 4', '##### 5', '###### 6'].join('\n'))

    const headings = screen.getAllByRole('heading')
    expect(headings.map((heading) => heading.textContent)).toEqual(['1', '2', '3', '4', '5', '6'])
    for (const heading of headings) expect(Number(heading.tagName[1])).toBeGreaterThan(2)
  })

  it('keeps the lines of a code block', () => {
    const root = renderMarkdown('```\nline 1\n  line 2\n```')

    expect(root.querySelector('pre code')?.textContent).toBe('line 1\n  line 2\n')
  })
})
