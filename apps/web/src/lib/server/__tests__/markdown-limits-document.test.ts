/** Document size limits and plain text fallback. */
import { afterEach, describe, expect, test, vi } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import {
  commentMarkdownToTiptapJson,
  commentPlainText,
  githubMarkdownToTiptapJson,
  markdownToTiptapJson,
  noteMarkdownToTiptapJson,
  contentJsonToMarkdown,
  projectContentJsonToMarkdown,
} from '../markdown-tiptap'
import { failOnParserFault, logged, parserFaults } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

/** Build a table fixture of the requested length. */
function wideTable(chars: number, row = '|x', prefix = ''): string {
  const perColumn = 4
  const perRow = prefix.length + row.length + 1
  const columns = Math.floor(chars / (2 * perColumn))
  const rows = Math.floor((chars - perColumn * columns - 2 * prefix.length - 2) / perRow)
  const lines = ['|a'.repeat(columns), '|-'.repeat(columns), ...Array<string>(rows).fill(row)]
  return lines.map((line) => prefix + line).join('\n')
}

function nodesOf(doc: JSONContent): JSONContent[] {
  const all: JSONContent[] = []
  const pending = [doc]
  for (let node = pending.pop(); node; node = pending.pop()) {
    all.push(node)
    for (const child of [...(node.content ?? [])].reverse()) pending.push(child)
  }
  return all
}

/** Every line of text in the document, in order. */
function linesOf(doc: JSONContent): string[] {
  return nodesOf(doc)
    .filter((node) => node.type === 'text')
    .flatMap((node) => (node.text ?? '').split('\n'))
}

/** The lines a plain document holds for `markdown`: each one that is not blank, less its trailing spaces. */
function writtenLines(markdown: string): string[] {
  return markdown
    .split(/\r\n|\r|\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
}

const types = (doc: JSONContent) => new Set(nodesOf(doc).map((node) => node.type))
const storedBytes = (doc: JSONContent) => JSON.stringify(doc).length

/** Plain paragraphs holding every line, no larger than a small multiple of the text. */
function expectPlainWithAllText(doc: JSONContent, markdown: string) {
  expect([...types(doc)].filter((type) => type?.startsWith('table'))).toEqual([])
  expect(linesOf(doc)).toEqual(writtenLines(markdown))
  expect(nodesOf(doc).length).toBeLessThanOrEqual(2 * writtenLines(markdown).length + 2)
  expect(storedBytes(doc)).toBeLessThanOrEqual(64 * markdown.length + 1024)
}

afterEach(() => vi.restoreAllMocks())

describe('table cell limits', () => {
  test('keeps all text in plain paragraphs', () => {
    const markdown = wideTable(2_000)
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test('counts rows without pipes', () => {
    const markdown = wideTable(2_000, 'x')
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test.each([
    ['in a quote', '> '],
    ['in a list item', '  '],
  ])('%s', (_name, prefix) => {
    const table = wideTable(2_000, '|x', prefix)
    const markdown = prefix === '  ' ? `- item\n\n${table}` : table
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test('with carriage returns for line ends', () => {
    const markdown = wideTable(2_000).replace(/\n/g, '\r')
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test('after ordinary content, which is kept as text too', () => {
    const markdown = `# Heading\n\nSome **bold** words.\n\n${wideTable(2_000)}\n\nThe end.`
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test('handles a post at its length limit', () => {
    const markdown = wideTable(10_000, 'x')
    expectPlainWithAllText(markdownToTiptapJson(markdown), markdown)
  })

  test('preserves a comment at its length limit', () => {
    const markdown = wideTable(5_000)
    expectPlainWithAllText(commentMarkdownToTiptapJson(markdown), markdown)
    expect(commentPlainText({ content: markdown }).split('\n')).toHaveLength(
      writtenLines(markdown).length
    )
  })

  test('preserves the full GitHub comment', () => {
    const markdown = wideTable(20_000)
    expectPlainWithAllText(githubMarkdownToTiptapJson(markdown), markdown)
  })

  test('a plain document too long for the stored node limit keeps the rest as one block', () => {
    const markdown = ['|a'.repeat(500), '|-'.repeat(500), ...Array<string>(4_000).fill('x')].join(
      '\n'
    )
    const doc = commentMarkdownToTiptapJson(markdown)
    expect(linesOf(doc)).toEqual(writtenLines(markdown))
    expect(nodesOf(doc).length).toBeLessThanOrEqual(5_000)
  })

  test('a note with a mention keeps the mention', () => {
    const id = 'principal_01m98exay6e8h9qgfsgckp2crm'
    const markdown = `Look [@ id="${id}" label="Quinn Johnson"]\n\n${wideTable(2_000)}`
    const doc = noteMarkdownToTiptapJson(markdown)
    expect(types(doc).has('table')).toBe(false)
    const mentions = nodesOf(doc).filter((node) => node.type === 'mention')
    expect(mentions.map((node) => node.attrs?.id)).toEqual([id])
    expect(JSON.stringify(doc)).not.toMatch(/[-]/)
    expect(linesOf(doc).slice(1)).toEqual(writtenLines(wideTable(2_000)))
  })
})

describe('link storage limits', () => {
  const address = `http://example.com/${'y'.repeat(4_900)}`

  test.each([
    ['a link around many pieces of text', `[${'`a` '.repeat(1_200)}](${address})`],
    ['a link title', `[${'`a` '.repeat(1_200)}](http://example.com/ "${'y'.repeat(4_900)}")`],
    ['a reference link', `[a]: ${address}\n\n${'[a]b'.repeat(1_200)}`],
    ['an image reference', `[a]: ${address}\n\n${'![a]'.repeat(1_200)}`],
  ])('%s is stored no larger than a small multiple of the text', (_name, markdown) => {
    expect(markdown.length).toBeLessThanOrEqual(10_000)
    const doc = markdownToTiptapJson(markdown)
    expect(storedBytes(doc)).toBeLessThanOrEqual(64 * markdown.length + 1024)
    expect(linesOf(doc)).toEqual(writtenLines(markdown))
  })
})

describe('table serialization', () => {
  /** Build a table for serialization checks. */
  const longCellOverShortRows = (chars: number) =>
    ['|a|b', '|-|-', `|${'y'.repeat(chars / 2)}`, ...Array<string>(chars / 4 - 8).fill('x')].join(
      '\n'
    )

  test('a post body at its cap keeps the markdown it was written as', () => {
    const markdown = longCellOverShortRows(10_000)
    expect(markdown.length).toBeLessThanOrEqual(10_000)
    const doc = markdownToTiptapJson(markdown)
    expect(types(doc).has('table')).toBe(true)
    expect(projectContentJsonToMarkdown(doc, markdown)).toBe(markdown)
  })

  test('keeps the original client content at the output limit', () => {
    const cell = {
      type: 'tableCell',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'y'.repeat(100_000) }] }],
    }
    const image = { type: 'image', attrs: { src: 'https://example.com/a.png' } }
    const table = {
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell] },
        ...Array<JSONContent>(4_000).fill({ type: 'tableRow' }),
      ],
    }
    const doc = { type: 'doc', content: [table, image] }
    expect(projectContentJsonToMarkdown(doc, 'as sent')).toBe('as sent')
    expect(contentJsonToMarkdown(doc, 'as stored')).toBe('as stored')
  })

  test('a table of even rows is written out as before, however large', () => {
    const row = `| ${Array.from({ length: 8 }, (_, c) => `cell ${c}`).join(' | ')} |`
    const markdown = [row, `|${' --- |'.repeat(8)}`, ...Array<string>(3_000).fill(row)].join('\n')
    const written = projectContentJsonToMarkdown(markdownToTiptapJson(markdown), 'fallback')
    expect(written.split('\n')).toHaveLength(3_002)
    expect(written).toContain('| cell 0 | cell 1 |')
  })

  test('a table with one long cell among ordinary rows is written out as before', () => {
    const markdown = [
      '| Name | Notes |',
      '| --- | --- |',
      `| First | ${'A long note. '.repeat(40)} |`,
      ...Array.from({ length: 200 }, (_, r) => `| Row ${r} | short |`),
    ].join('\n')
    const written = projectContentJsonToMarkdown(markdownToTiptapJson(markdown), markdown)
    expect(written).not.toBe(markdown)
    expect(written.split('\n')).toHaveLength(203)
  })
})

describe('markdown output limits', () => {
  const cell = (content: JSONContent[]): JSONContent => ({ type: 'tableCell', content })
  const paragraph = (text: string): JSONContent => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })
  /** Build a document for the output size check. */
  const paddedTable = (word: string): JSONContent => ({
    type: 'table',
    content: [
      { type: 'tableRow', content: [cell([paragraph(`${word} ${'y'.repeat(4_000)}`)])] },
      ...Array<JSONContent>(120).fill({ type: 'tableRow', content: [cell([paragraph('x')])] }),
    ],
  })

  test.each([
    ['quotes', '> '],
    ['list items', '- '],
  ])('nested %s keep their original markdown', (_name, mark) => {
    const markdown = mark.repeat(100) + 'a\n'.repeat(4_900)
    expect(markdown.length).toBeLessThanOrEqual(10_000)
    const doc = markdownToTiptapJson(markdown)
    expect(types(doc).has('codeBlock')).toBe(false)
    expect(projectContentJsonToMarkdown(doc, markdown)).toBe(markdown)
    // With no markdown to keep, its text.
    const text = projectContentJsonToMarkdown(doc, '')
    expect(text.length).toBeGreaterThan(9_000)
    expect(text.length).toBeLessThan(10_000)
  })

  test('tables inside tables are not written out', () => {
    let inner: JSONContent = paragraph('y'.repeat(200))
    for (let level = 0; level < 8; level++) {
      inner = {
        type: 'table',
        content: [
          { type: 'tableRow', content: [cell([inner])] },
          ...Array<JSONContent>(19).fill({ type: 'tableRow', content: [cell([paragraph('x')])] }),
        ],
      }
    }
    const doc = { type: 'doc', content: [inner] }
    expect(JSON.stringify(doc).length).toBeLessThan(25_000)
    expect(projectContentJsonToMarkdown(doc, 'as sent')).toBe('as sent')
    expect(projectContentJsonToMarkdown(doc, '').length).toBeLessThan(1_000)
  })

  test('a hole in the document does not hide what comes before it', () => {
    const doc = { type: 'doc', content: [paddedTable('table'), null] } as never
    expect(projectContentJsonToMarkdown(doc, 'as sent')).toBe('as sent')
  })

  test('with no markdown sent, the copy is the text of the document, never blank', () => {
    const doc = { type: 'doc', content: [paragraph('Intro'), paddedTable('wide')] }

    const written = projectContentJsonToMarkdown(doc, '')

    expect(written).toContain('Intro')
    expect(written).toContain('wide yyyy')
    expect(written.split('\n').filter((line) => line === 'x')).toHaveLength(120)
    expect(written.length).toBeLessThan(5_000)
    expect(projectContentJsonToMarkdown(doc, '   ')).toBe(written)
  })

  test('a document with no text and no markdown sent has a blank copy', () => {
    const doc = { type: 'doc', content: [{ type: 'unknownEmbed', attrs: { id: 'e1' } }] }
    expect(projectContentJsonToMarkdown(doc, '')).toBe('')
  })

  test('with no markdown sent and no text, an embed or an image keeps the copy from being blank', () => {
    const embed = { type: 'doc', content: [{ type: 'unknownEmbed', attrs: { id: 'e1' } }] }
    const image = { type: 'image', attrs: { src: 'https://example.com/a.png' } }
    const captioned = { type: 'doc', content: [paragraph('Caption'), embed.content[0]] }

    // An image is written as markdown.
    expect(projectContentJsonToMarkdown({ type: 'doc', content: [image] }, '', 'previous')).toBe(
      '![](https://example.com/a.png)'
    )
    // What cannot be written, and has no text, keeps the previous copy.
    expect(projectContentJsonToMarkdown(embed, '', 'previous')).toBe('previous')
    // With text, the copy is that text, not the previous version's.
    expect(projectContentJsonToMarkdown(captioned, '', 'previous')).toBe('Caption')
    // The markdown sent with it comes first.
    expect(projectContentJsonToMarkdown(embed, 'as sent', 'previous')).toBe('as sent')
    // A document emptied of everything has a blank copy.
    const empty = { type: 'doc', content: [{ type: 'paragraph' }] }
    expect(projectContentJsonToMarkdown(empty, '', 'previous')).toBe('')
  })

  test('a stored document read back keeps its stored markdown', () => {
    const image = { type: 'image', attrs: { src: 'https://example.com/a.png' } }
    const doc = { type: 'doc', content: [paddedTable('wide'), image] }
    expect(contentJsonToMarkdown(doc, 'as stored')).toBe('as stored')
    expect(contentJsonToMarkdown(doc, '')).toBe('')
  })
})

describe('nesting limits', () => {
  test.each([
    ['quotes', `${'>'.repeat(4_999)}a`],
    ['list items', `${'- '.repeat(2_499)}a`],
    ['quoted list items', `${'> - '.repeat(1_249)}a`],
  ])('%s are kept as plain text', (_name, markdown) => {
    const parse = vi.spyOn(MarkdownManager.prototype, 'parse')
    const doc = markdownToTiptapJson(markdown)
    expect(linesOf(doc)).toEqual([markdown])
    expect(parse).not.toHaveBeenCalled()
  })

  test('falls back to plain text and parses the next document normally', () => {
    vi.spyOn(MarkdownManager.prototype, 'parse').mockImplementationOnce(() => {
      const recurse = (): never => recurse()
      return recurse()
    })
    expect(linesOf(markdownToTiptapJson('one\ntwo'))).toEqual(['one', 'two'])
    expect(markdownToTiptapJson('**bold**').content?.[0]?.content?.[0]?.marks).toEqual([
      { type: 'bold' },
    ])
  })

  test('any other parser error becomes plain text as well', () => {
    vi.spyOn(MarkdownManager.prototype, 'parse').mockImplementationOnce(() => {
      throw new TypeError('broken')
    })
    expect(linesOf(markdownToTiptapJson('one\n**two**'))).toEqual(['one', '**two**'])
    // The one fault this file expects: logged, and cleared before the check after each test.
    expect(parserFaults()).toHaveLength(1)
    logged.warn.mockClear()
  })

  test('a long spaced rule and ordinary nesting are read by the parser', () => {
    const markdown = `${'- '.repeat(150)}-\n\n> > > - 1. deep enough\n\n${'* '.repeat(120)}*`
    const doc = markdownToTiptapJson(markdown)
    expect(doc.content?.map((node) => node.type)).toEqual([
      'horizontalRule',
      'blockquote',
      'horizontalRule',
    ])
  })
})

describe('documents people write convert exactly as the parser reads them', () => {
  /** The parser's own result for `markdown`, and proof that it is what the caller gets. */
  function expectParserResult(markdown: string): JSONContent {
    const parse = vi.spyOn(MarkdownManager.prototype, 'parse')
    const doc = markdownToTiptapJson(markdown)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(parse).toHaveBeenCalledWith(markdown)
    expect(doc).toBe(parse.mock.results[0]!.value)
    parse.mockRestore()
    return doc
  }
  const cellsOf = (doc: JSONContent) =>
    nodesOf(doc).filter((node) => node.type === 'tableCell' || node.type === 'tableHeader').length
  const fullTable = (
    columns: number,
    rows: number,
    cell = (r: number, c: number) => `r${r}c${c}`
  ) =>
    [
      `| ${Array.from({ length: columns }, (_, c) => `Column ${c}`).join(' | ')} |`,
      `|${' --- |'.repeat(columns)}`,
      ...Array.from(
        { length: rows },
        (_, r) => `| ${Array.from({ length: columns }, (_, c) => cell(r, c)).join(' | ')} |`
      ),
    ].join('\n')

  test('a table with every cell written, however large', () => {
    const doc = expectParserResult(fullTable(12, 2_000))
    expect(cellsOf(doc)).toBe(12 * 2_001)
  })

  test('a wide table with every cell written', () => {
    const doc = expectParserResult(fullTable(200, 60))
    expect(cellsOf(doc)).toBe(200 * 61)
  })

  test('a table of empty cells written with one pipe each', () => {
    const markdown = ['|a'.repeat(40), '|-'.repeat(40), ...Array<string>(500).fill('|'.repeat(41))]
    expect(cellsOf(expectParserResult(markdown.join('\n')))).toBe(40 * 501)
  })

  test('a table without outer pipes', () => {
    const markdown = ['a|b|c', '-|-|-', ...Array<string>(3_000).fill('1|2|3')].join('\n')
    expect(cellsOf(expectParserResult(markdown))).toBe(3 * 3_001)
  })

  test('a table whose rows leave cells out', () => {
    const markdown = [
      `|${' Feature |'.repeat(10)}`,
      `|${' --- |'.repeat(10)}`,
      ...Array.from({ length: 90 }, (_, r) => `| Row ${r} |`),
    ].join('\n')
    expect(cellsOf(expectParserResult(markdown))).toBe(10 * 91)
  })

  test('a table whose rows have no pipes at all', () => {
    const markdown = ['| a | b | c |', '|---|---|---|', 'one', 'two', 'three'].join('\n')
    expect(cellsOf(expectParserResult(markdown))).toBe(3 * 4)
  })

  test('tables in quotes and list items', () => {
    const table = fullTable(6, 30)
    const quoted = table.replace(/^/gm, '> ')
    const listed = `- item\n\n${table.replace(/^/gm, '  ')}\n- [ ] task\n${table.replace(/^/gm, '  ')}`
    expect(cellsOf(expectParserResult(quoted))).toBe(6 * 31)
    expect(cellsOf(expectParserResult(listed))).toBeGreaterThanOrEqual(6 * 31)
  })

  test('a reference link with a long address used throughout an article', () => {
    const address = `https://example.com/docs/${'segment/'.repeat(40)}`
    const markdown = `${Array.from({ length: 200 }, (_, i) => `Step ${i}: see [the guide][g] and ![shot][s].`).join('\n\n')}\n\n[g]: ${address}\n[s]: ${address}image.png "A title"`
    const doc = expectParserResult(markdown)
    expect(nodesOf(doc).filter((node) => node.type === 'image')).toHaveLength(200)
  })

  test('a long article of every kind of block', () => {
    const section = (i: number) =>
      [
        `## Section ${i}`,
        `A paragraph with **bold**, *italic*, \`code\`, a [link](https://example.com/${i}) and https://example.com/auto/${i}.`,
        `- one\n- two\n  - nested\n    - deeper\n- [ ] task\n- [x] done`,
        `1. first\n2. second`,
        `> quoted\n> > twice`,
        '```ts\nconst table = "| a | b |\\n|---|---|"\n```',
        fullTable(5, 8),
        `![image ${i}](https://example.com/${i}.png)`,
        '---',
      ].join('\n\n')
    const markdown = Array.from({ length: 250 }, (_, i) => section(i)).join('\n\n')
    expect(markdown.length).toBeGreaterThan(150_000)
    const doc = expectParserResult(markdown)
    expect(cellsOf(doc)).toBe(250 * 5 * 9)
  })

  test('an empty body', () => {
    expect(expectParserResult('')).toEqual({ type: 'doc', content: [] })
  })
})
