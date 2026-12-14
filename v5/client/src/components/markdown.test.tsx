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
    ['a javascript: link', '[click](javascript:alert(1))'],
    ['an encoded javascript: link', '[click](&#106;avascript:alert(1))'],
    ['a javascript: reference', '[click][1]\n\n[1]: javascript:alert(1)'],
    ['a mailto: link', '[click](mailto:someone@example.com)'],
    ['a relative link', '[click](/projects)'],
    ['a fragment link', '[click](#top)'],
  ])('shows %s as its text alone', (_, text) => {
    const root = renderMarkdown(text)

    expect(root).toHaveTextContent(/^click$/)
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

  it('ranks its headings below the Notes heading', () => {
    renderMarkdown(['# 1', '## 2', '### 3', '#### 4', '##### 5', '###### 6'].join('\n'))

    expect(
      screen.getAllByRole('heading').map((heading) => [heading.textContent, heading.tagName]),
    ).toEqual([
      ['1', 'H3'],
      ['2', 'H4'],
      ['3', 'H5'],
      ['4', 'H6'],
      ['5', 'H6'],
      ['6', 'H6'],
    ])
  })

  it('keeps the lines of a code block', () => {
    const root = renderMarkdown('```\nline 1\n  line 2\n```')

    expect(root.querySelector('pre code')?.textContent).toBe('line 1\n  line 2\n')
  })
})
