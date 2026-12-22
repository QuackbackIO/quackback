// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RichTextContent } from '@/components/ui/rich-text-content'
import { generateArticleHTML, extractHeadings } from '../help-center-article-utils'

function article(titles: string[]) {
  return {
    type: 'doc',
    content: titles.map((text) => ({
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text }],
    })),
  }
}

describe('Help center heading links', () => {
  it('survives sanitization for every document and form property a slug can match', () => {
    const page = document.implementation.createHTMLDocument()
    const names = new Set<string>()
    for (const element of [page, page.createElement('form')]) {
      let obj: object | null = element
      while (obj) {
        for (const key of Object.getOwnPropertyNames(obj)) {
          if (/^[a-z0-9]+$/.test(key)) names.add(key)
        }
        obj = Object.getPrototypeOf(obj)
      }
    }

    const doc = article([...names])
    const { container } = render(<RichTextContent content={doc} toHtml={generateArticleHTML} />)
    const targets = [...container.querySelectorAll('h2[id]')].map((heading) => heading.id)
    expect(new Set(targets).size).toBe(names.size)
    expect(targets).toEqual(extractHeadings(doc).map(({ id }) => id))
  })

  it('keeps links to repeated headings and natural suffixes when the first id is reserved', () => {
    const doc = article(['Submit', 'Submit', 'Submit 1', 'Section: Submit', 'Onboarding'])
    const ids = extractHeadings(doc).map((entry) => entry.id)
    const { container } = render(<RichTextContent content={doc} toHtml={generateArticleHTML} />)

    expect([...container.querySelectorAll('h2')].map((heading) => heading.id)).toEqual(ids)
    expect(ids).toEqual(['section--submit', 'submit-2', 'submit-1', 'section-submit', 'onboarding'])
  })

  it('keeps the same targets in the table of contents, server HTML and sanitized reader', () => {
    const doc = article(['Overview', 'Reset', 'Cookie', 'onLoad', 'Action', 'Forms'])
    const links = extractHeadings(doc)
    const server = new DOMParser().parseFromString(generateArticleHTML(doc), 'text/html')
    const { container } = render(<RichTextContent content={doc} toHtml={generateArticleHTML} />)

    expect(links).toHaveLength(doc.content.length)
    for (const { id, text } of links) {
      expect(server.getElementById(id)?.textContent).toBe(text)
      expect(container.querySelector(`h2[id="${id}"]`)?.textContent).toBe(text)
    }
  })
})
