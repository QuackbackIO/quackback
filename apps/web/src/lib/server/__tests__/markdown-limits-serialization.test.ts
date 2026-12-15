import { afterEach, describe, expect, test, vi } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import { measureWritten, writesTooLarge } from '../markdown-budget'
import {
  contentJsonToMarkdown,
  projectContentJsonToMarkdown,
  tiptapJsonToText,
} from '../markdown-tiptap'
import { prepareTranslationText, restoreTranslationText } from '../translation/translation-text'
import type { TiptapContent } from '@/lib/server/db'

const BOLD = { type: 'bold' }
const LINK = { type: 'link', attrs: { href: 'https://example.com' } }
const NBSP = ' '

const text = (value: string, ...marks: JSONContent[]): JSONContent =>
  marks.length > 0
    ? ({ type: 'text', text: value, marks } as JSONContent)
    : { type: 'text', text: value }
const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content })
const cell = (...content: JSONContent[]): JSONContent => ({ type: 'tableCell', content })
const row = (...content: JSONContent[]): JSONContent => ({ type: 'tableRow', content })
const table = (...content: JSONContent[]): JSONContent => ({ type: 'table', content })
const docOf = (...content: JSONContent[]): TiptapContent =>
  ({ type: 'doc', content }) as TiptapContent

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a document at the serialization limit', () => {
  const documents: Record<string, TiptapContent> = {
    'spaces in bold text': docOf(paragraph(text(`a${' '.repeat(20_000)}b`, BOLD))),
    'no-break spaces in bold text': docOf(paragraph(text(`a${NBSP.repeat(20_000)}b`, BOLD))),
    'spaces in a table cell': docOf(table(row(cell(paragraph(text(`a${' '.repeat(20_000)}b`)))))),
    'backslashes before a link': docOf(
      paragraph(text(`a${'\\'.repeat(20_000)}b`), text('link', LINK))
    ),
    'backslashes split over many texts': docOf(
      paragraph(
        paragraph(...Array<JSONContent>(400).fill(text('\\'.repeat(50))), text('b')),
        text('link', LINK)
      )
    ),
    'many shorter runs': docOf(paragraph(text(`a${' '.repeat(2_000)}`.repeat(40) + 'b', BOLD))),
  }

  test.each(Object.entries(documents))('is not written as markdown: %s', (_name, doc) => {
    const serialize = vi.spyOn(MarkdownManager.prototype, 'serialize')
    expect(projectContentJsonToMarkdown(doc, '')).toBe(tiptapJsonToText(doc))
    expect(projectContentJsonToMarkdown(doc, '', 'the previous version')).toBe(
      tiptapJsonToText(doc)
    )
    const withImage = docOf(...doc.content!, { type: 'image', attrs: { src: 'https://e.co/i' } })
    expect(contentJsonToMarkdown(withImage, 'stored copy')).toBe('stored copy')
    expect(serialize).not.toHaveBeenCalled()
  })

  test('counts an address or a title as well as text', () => {
    const src = `https://example.com/${' '.repeat(20_000)}x`
    expect(writesTooLarge(docOf({ type: 'video', attrs: { src } }))).toBe(true)
  })

  test('is carried through a translation whole, and put back', () => {
    for (const doc of Object.values(documents)) {
      const body = docOf(paragraph(text('Intro')), ...doc.content!)
      const prepared = prepareTranslationText(body)
      expect(prepared.markdown.length).toBeLessThan(100)
      expect(restoreTranslationText(prepared.markdown, prepared).contentJson).toEqual(body)
    }
  })

  test('is written as before when the runs are ones people write', () => {
    const doc = docOf(
      paragraph(text(`a${' '.repeat(1_000)}b`, BOLD)),
      // A terminal screen: lines padded to its width.
      { type: 'codeBlock', content: [text(`$ ls${' '.repeat(196)}\n`.repeat(500))] },
      paragraph(text('\\\\server\\share\\file'), text('link', LINK))
    )
    expect(writesTooLarge(doc)).toBe(false)
    expect(projectContentJsonToMarkdown(doc, '')).toContain(`**a${' '.repeat(1_000)}b**`)
  })
})

describe('a table inside a table cell', () => {
  const nested = (width: number, rows: number): TiptapContent =>
    docOf(
      table(
        row(
          cell(
            table(
              row(cell(paragraph(text('y'.repeat(width))))),
              ...Array<JSONContent>(rows).fill(row(cell(paragraph(text('x')))))
            )
          )
        )
      )
    )

  test('is not searched for line ends through the spaces that pad it', () => {
    const replace = String.prototype.replace
    let widest = 0
    vi.spyOn(String.prototype, 'replace').mockImplementation(function (
      this: string,
      ...args: unknown[]
    ) {
      const [pattern] = args
      if (pattern instanceof RegExp && pattern.source === '[ \\t]*\\r?\\n[ \\t]*') {
        for (const run of this.match(/[ \t]+/g) ?? []) widest = Math.max(widest, run.length)
      }
      return Reflect.apply(replace, this, args) as string
    })
    const written = projectContentJsonToMarkdown(nested(2_000, 20), '')
    vi.restoreAllMocks()
    expect(written).toContain('y'.repeat(2_000))
    expect(widest).toBe(1)
  })

  test('counts at the size it is padded to before the cell closes it up', () => {
    const doc = nested(10_000, 1_000)
    expect(measureWritten(doc).written).toBeGreaterThan(10_000 * 1_000)
    expect(projectContentJsonToMarkdown(doc, '')).toBe(tiptapJsonToText(doc))
  })

  test('is written the same as by the stock table', () => {
    const inner = table(
      row(cell(paragraph(text('a  \t b'), { type: 'hardBreak' }, text('  c')))),
      row(cell(paragraph(text(' wide   cell | here')), paragraph(text('two  '))))
    )
    const doc = docOf(table(row(cell(inner), cell(paragraph(text('x')), inner)), row(cell())))
    expect(projectContentJsonToMarkdown(doc, '')).toMatchInlineSnapshot(`
      "|                                                                                                     |       |
      | --------------------------------------------------------------------------------------------------- | ----- |
      | <br>\\| \\|<br>\\| ------------------------ \\|<br>\\| a b<br>c \\|<br>\\| wide cell \\| here<br>two \\|<br> | x<br> |
      |                                                                                                     |       |"
    `)
  })
})
