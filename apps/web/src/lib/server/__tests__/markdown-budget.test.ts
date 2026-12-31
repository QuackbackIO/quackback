import { describe, expect, test, vi } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import {
  FREE_STORED_SIZE,
  FREE_TABLE_CELLS,
  MAX_LINE_NESTING,
  MAX_NESTED_LINES,
  MAX_QUOTE_COPYING,
  MAX_QUOTE_REREADING,
  STORED_SIZE_PER_CHARACTER,
  exceedsStoredSize,
  markdownAsPlainDoc,
  markdownFitsParser,
  measureWritten,
  scanMarkdown,
  storedSizeLimit,
  tableCellLimit,
  writesTooLarge,
} from '../markdown-budget'
import { markdownToTiptapJson, tiptapJsonToMarkdown } from '../markdown-tiptap'
import { MAX_TIPTAP_NODES, sanitizeTiptapContent } from '../sanitize-tiptap'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

function nodesOf(doc: JSONContent): JSONContent[] {
  const all: JSONContent[] = []
  const pending = [doc]
  for (let node = pending.pop(); node; node = pending.pop()) {
    all.push(node)
    for (const child of [...(node.content ?? [])].reverse()) pending.push(child)
  }
  return all
}

/** The cells the parser built in tables of two or more columns. */
function wideTableCells(doc: JSONContent): number {
  let cells = 0
  for (const table of nodesOf(doc).filter((node) => node.type === 'table')) {
    const rows = table.content ?? []
    if ((rows[0]?.content?.length ?? 0) < 2) continue
    for (const row of rows) cells += row.content?.length ?? 0
  }
  return cells
}

describe('scanMarkdown: table cells', () => {
  const cells = (markdown: string) => scanMarkdown(markdown).tableCells

  test('counts the columns of the divider for the header and every row', () => {
    expect(cells('| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |')).toBe(3 * 3)
    expect(cells('a|b\n-|-\n1|2')).toBe(2 * 2)
  })

  test('counts a row with no pipes, or with fewer cells, at the full width', () => {
    expect(cells('|a|b|c|d|\n|-|-|-|-|\nx\n|y')).toBe(4 * 3)
  })

  test('ends a table at an empty line, and not at a line of tabs', () => {
    expect(cells('|a|b|\n|-|-|\nx\n\nx\nx\nx')).toBe(2 * 2)
    expect(cells('|a|b|\n|-|-|\nx\n   \nx')).toBe(2 * 2)
    expect(cells('|a|b|\n|-|-|\nx\n\t\nx')).toBe(2 * 4)
  })

  test('reads every kind of line end', () => {
    for (const end of ['\n', '\r', '\r\n']) {
      expect(cells(['|a|b|', '|-|-|', 'x', 'y'].join(end))).toBe(2 * 3)
    }
  })

  test('counts tables in quotes and list items', () => {
    expect(cells('> |a|b|\n> |-|-|\n> x')).toBe(2 * 2)
    expect(cells('- |a|b|\n  |-|-|\n  x')).toBe(2 * 2)
    expect(cells('1. > |a|b|\n   > |:-|-:|\n   > x')).toBe(2 * 2)
    // After a bullet the first pipe may be a border or not: counted as not.
    expect(cells('a | b\n- | -\n1 | 2')).toBe(2 * 2)
    expect(cells('- a\n- |-|-|\n  x')).toBe(3 * 2)
  })

  test('counts nothing where no line could be a divider', () => {
    expect(cells('a | b | c\nd | e | f\n\n- one\n- two\n\n---\n\n2026-12-11 | 10:30')).toBe(0)
    expect(cells('Heading\n-------\n\ntext - with | both')).toBe(0)
  })

  test('adds up every table in the document', () => {
    const table = '|a|b|\n|-|-|\n|1|2|'
    expect(cells(`${table}\n\n${table}\n\ntext\n\n${table}`)).toBe(3 * 2 * 2)
  })
})

describe('scanMarkdown: nesting', () => {
  const nesting = (markdown: string) => scanMarkdown(markdown).nesting

  test('counts quotes, bullets and numbers opened on one line', () => {
    expect(nesting('text\n> quote\n- item')).toBe(1)
    expect(nesting('> > - 1. * + text')).toBe(6)
    expect(nesting('>>>>text')).toBe(4)
    expect(nesting('  - a\n    - b\n      - c')).toBe(1)
  })

  test('does not count a mark that is not a list item', () => {
    expect(nesting('-not a list\n*emphasis*\n1.5 litres\n2026-12-11')).toBe(0)
  })

  test('stops just past the limit', () => {
    expect(nesting('>'.repeat(50_000))).toBe(MAX_LINE_NESTING + 1)
    expect(nesting(`${'- '.repeat(50_000)}a`)).toBe(MAX_LINE_NESTING + 1)
  })

  test('a long rule opens no lists, alone or in a quote', () => {
    expect(nesting(`${'- '.repeat(300)}-`)).toBe(0)
    expect(nesting(`> > ${'* '.repeat(300)}*`)).toBe(2)
    expect(nesting(`${'- '.repeat(300)}a`)).toBe(MAX_LINE_NESTING + 1)
    expect(nesting(`${'>'.repeat(300)} - - -`)).toBe(MAX_LINE_NESTING + 1)
  })
})

describe('markdownFitsParser', () => {
  test('a table that writes its cells fits at any size', () => {
    const row = '|x'.repeat(50)
    const markdown = [row, '|-'.repeat(50), ...Array<string>(5_000).fill(row)].join('\n')
    expect(scanMarkdown(markdown).tableCells).toBe(50 * 5_001)
    expect(markdownFitsParser(markdown)).toBe(true)
  })

  test('the limit is one cell for each character, and a fixed number more', () => {
    const table = (rows: number) =>
      ['|a'.repeat(100), '|-'.repeat(100), ...Array<string>(rows).fill('x')].join('\n')
    const fits = (rows: number) => markdownFitsParser(table(rows))
    const most = Math.floor((tableCellLimit(table(0).length) - 100) / 98)
    expect(tableCellLimit(10_000)).toBe(10_000 + FREE_TABLE_CELLS)
    expect(fits(most)).toBe(true)
    expect(fits(most + 1)).toBe(false)
  })

  test('nesting fits up to the limit', () => {
    expect(markdownFitsParser(`${'> '.repeat(MAX_LINE_NESTING)}a`)).toBe(true)
    expect(markdownFitsParser(`${'> '.repeat(MAX_LINE_NESTING + 1)}a`)).toBe(false)
  })
})

describe('the scan never counts fewer cells than the parser builds', () => {
  // Lines that start, continue, end or sit near a table, in every container.
  const BODIES = [
    '|a|b|c',
    'a|b',
    '| a | b | c | d |',
    '|-|-|-|',
    '-|-',
    ':-:|--|-:',
    '|-',
    '- | -',
    '| --- | --- | --- | --- |',
    ':-',
    '|:-|',
    'x',
    '|x',
    'x|y|z|w|v',
    '\\|x',
    '',
    ' ',
    '\t',
    '# h',
    '---',
    '```',
    '<div>',
    '* * *',
    'text',
    '[a]: http://b',
    'a |b|c',
    '=',
  ]
  const PREFIXES = [
    '',
    '',
    '',
    '> ',
    '>',
    '>> ',
    '  ',
    '    ',
    '\t',
    '- ',
    '1. ',
    '> - ',
    '- [ ] ',
    '   ',
  ]
  const ENDS = ['\n', '\n', '\n', '\r', '\r\n']

  /** A small repeatable generator (mulberry32), so a failure can be reproduced from its seed. */
  function random(seed: number): () => number {
    let state = seed
    return () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function generate(seed: number): string {
    const next = random(seed)
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
    // One prefix for most of the document, as a quote or list item has, with some lines straying.
    const usual = pick(PREFIXES)
    let markdown = ''
    const lines = 3 + Math.floor(next() * 14)
    for (let i = 0; i < lines; i++) {
      markdown += (next() < 0.7 ? usual : pick(PREFIXES)) + pick(BODIES) + pick(ENDS)
    }
    return markdown
  }

  test('on 4,000 generated documents', { timeout: 240_000 }, () => {
    const parse = vi.spyOn(MarkdownManager.prototype, 'parse')
    let tables = 0
    for (let seed = 1; seed <= 4_000; seed++) {
      const markdown = generate(seed)
      const counted = scanMarkdown(markdown).tableCells
      const built = wideTableCells(markdownToTiptapJson(markdown))
      if (built > 0) tables++
      if (built > counted) {
        throw new Error(
          `seed ${seed}: counted ${counted} cells, parser built ${built}: ${JSON.stringify(markdown)}`
        )
      }
    }
    // Every document was small enough to be parsed, and plenty held a table.
    expect(parse).toHaveBeenCalledTimes(4_000)
    expect(tables).toBeGreaterThan(300)
    parse.mockRestore()
  })
})

describe('exceedsStoredSize', () => {
  test('measures a document close to its JSON length', () => {
    const doc = markdownToTiptapJson(
      '# Title\n\nSome **bold** text with a [link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- one\n- two'
    )
    const written = JSON.stringify(doc).length
    expect(exceedsStoredSize(doc, written * 1.25)).toBe(false)
    expect(exceedsStoredSize(doc, written * 0.75)).toBe(true)
  })

  test('counts an address shared by many links once for each', () => {
    const href = 'h'.repeat(10_000)
    const text = { type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href } }] }
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: Array(100).fill(text) }] }
    expect(exceedsStoredSize(doc, 100 * 10_000)).toBe(true)
    expect(exceedsStoredSize(doc, 101 * 10_100)).toBe(false)
  })

  test('the densest ordinary markdown is well within the limit', () => {
    const dense = [
      ['|a'.repeat(30), '|-'.repeat(30), ...Array<string>(300).fill('|'.repeat(31))].join('\n'),
      ['|a|b', '|-|-', ...Array<string>(2_000).fill('x')].join('\n'),
      '-\n'.repeat(3_000),
      '#\n'.repeat(3_000),
      '- [ ]\n'.repeat(2_000),
      '>'.repeat(MAX_LINE_NESTING),
      '`a` '.repeat(2_000),
      '[a](b) '.repeat(1_500),
      'a@b.co '.repeat(1_500),
      '![](a) '.repeat(1_500),
    ]
    for (const markdown of dense) {
      const doc = markdownToTiptapJson(markdown)
      const perCharacter = JSON.stringify(doc).length / markdown.length
      expect(perCharacter).toBeLessThan(STORED_SIZE_PER_CHARACTER * 0.6)
      expect(exceedsStoredSize(doc, storedSizeLimit(markdown.length) / 2)).toBe(false)
    }
    expect(storedSizeLimit(10_000)).toBe(10_000 * STORED_SIZE_PER_CHARACTER + FREE_STORED_SIZE)
  })
})

describe('measureWritten', () => {
  const longCellOverShortRows = (width: number, rows: number) =>
    ['|a|b', '|-|-', `|${'y'.repeat(width)}`, ...Array<string>(rows).fill('x')].join('\n')
  const cell = (content: JSONContent[]): JSONContent => ({ type: 'tableCell', content })
  const textCell = (text: string) =>
    cell([{ type: 'paragraph', content: [{ type: 'text', text }] }])

  /** The measure of `doc` against what the serializer really writes for it. */
  const closeToWritten = (doc: JSONContent) => {
    const written = tiptapJsonToMarkdown(doc).length
    expect(measureWritten(doc).written).toBeGreaterThan(written * 0.8)
    expect(measureWritten(doc).written).toBeLessThan(written * 2.5)
  }

  test('measures a table close to the markdown it is written as', () => {
    closeToWritten(markdownToTiptapJson(longCellOverShortRows(400, 60)))
    closeToWritten(
      markdownToTiptapJson(
        ['|a|b|c|', '|-|-|-|', ...Array<string>(50).fill('|one|two|three|')].join('\n')
      )
    )
  })

  test('counts rows that hold fewer cells, or none, at the full width', () => {
    const table = {
      type: 'table',
      content: [
        { type: 'tableRow', content: [textCell('y'.repeat(1_000)), textCell('z'.repeat(500))] },
        ...Array<JSONContent>(99).fill({ type: 'tableRow' }),
      ],
    }
    // Each cell is its text in a paragraph in a cell: eight more, and three between cells.
    expect(measureWritten(table).written).toBe(101 * (2 + 1_008 + 3 + 508 + 3))
  })

  test('counts line breaks and empty paragraphs in a cell, each written as a tag', () => {
    const rows = Array<JSONContent>(100).fill({ type: 'tableRow' })
    for (const content of [
      [{ type: 'paragraph', content: Array<JSONContent>(500).fill({ type: 'hardBreak' }) }],
      Array<JSONContent>(500).fill({ type: 'paragraph' }),
    ]) {
      const table = {
        type: 'table',
        content: [{ type: 'tableRow', content: [cell(content)] }, ...rows],
      }
      closeToWritten({ type: 'doc', content: [table] })
    }
  })

  test('counts a link address and an image address in a cell', () => {
    const doc = markdownToTiptapJson(
      `| a |\n|---|\n| [x](https://example.com/${'p'.repeat(200)}) |\n| ![](https://example.com/${'q'.repeat(300)}) |`
    )
    expect(measureWritten(doc).written).toBeGreaterThan(4 * 300)
  })

  test('a table inside a cell is padded again with the table around it', () => {
    const nested = (levels: number): JSONContent => {
      let inner: JSONContent = {
        type: 'paragraph',
        content: [{ type: 'text', text: 'y'.repeat(200) }],
      }
      for (let level = 0; level < levels; level++) {
        inner = {
          type: 'table',
          content: [
            { type: 'tableRow', content: [cell([inner])] },
            ...Array<JSONContent>(19).fill({ type: 'tableRow', content: [textCell('x')] }),
          ],
        }
      }
      return { type: 'doc', content: [inner] }
    }
    const written = tiptapJsonToMarkdown(nested(4)).length
    expect(written).toBeGreaterThan(40 * measureWritten(nested(4)).held)
    closeToWritten(nested(1))
    closeToWritten(nested(4))
    expect(writesTooLarge(nested(4))).toBe(false)
    expect(writesTooLarge(nested(6))).toBe(true)
    expect(writesTooLarge(nested(8))).toBe(true)
  })

  test('counts the marks every level of quote or list writes before each line', () => {
    for (const mark of ['> ', '- ']) {
      const doc = markdownToTiptapJson(mark.repeat(60) + 'a\n'.repeat(1_000))
      expect(JSON.stringify(doc).length).toBeLessThan(10_000)
      closeToWritten(doc)
      expect(measureWritten(doc).written).toBeGreaterThan(100_000)
    }
  })

  test('measures prose and shallow lists as about what they hold', () => {
    const doc = markdownToTiptapJson(
      `${'Some words in a paragraph. '.repeat(40)}\n\n${'- an item\n  - a nested item\n'.repeat(200)}`
    )
    const { held, written } = measureWritten(doc)
    expect(written).toBeLessThan(2 * held)
    closeToWritten(doc)
  })

  test('is total on a malformed document, and measures what follows a hole in it', () => {
    const odd = { type: 'table', content: [{ type: 'tableRow', content: 'no' }, null, 7] }
    expect(measureWritten({ type: 'doc', content: [odd] } as never).written).toBeLessThan(100)
    expect(measureWritten({ type: 'doc', content: 'no' } as never)).toEqual({ held: 4, written: 4 })
    expect(measureWritten(null as never)).toEqual({ held: 0, written: 0 })

    const padded = markdownToTiptapJson(longCellOverShortRows(4_000, 120))
    expect(writesTooLarge(padded)).toBe(true)
    expect(writesTooLarge({ type: 'doc', content: [...padded.content!, null] } as never)).toBe(true)
    expect(writesTooLarge({ type: 'doc', content: [null, ...padded.content!] } as never)).toBe(true)
  })

  test('a document nested too deeply to measure counts as too large', () => {
    let deep: JSONContent = { type: 'paragraph' }
    for (let level = 0; level < 200_000; level++) deep = { type: 'blockquote', content: [deep] }
    expect(writesTooLarge({ type: 'doc', content: [deep] })).toBe(true)
  })
})

describe('writesTooLarge', () => {
  const table = (width: number, rows: number) =>
    markdownToTiptapJson(
      ['|a|b', '|-|-', `|${'y'.repeat(width)}`, ...Array<string>(rows).fill('x')].join('\n')
    )

  test('a table of even rows is never too large, however large', () => {
    const row = `|${' cell |'.repeat(10)}`
    const markdown = [row, `|${' --- |'.repeat(10)}`, ...Array<string>(20_000).fill(row)]
    expect(writesTooLarge(markdownToTiptapJson(markdown.join('\n')))).toBe(false)
  })

  test('one long cell may pad a table up to the fixed allowance', () => {
    expect(writesTooLarge(table(1_000, 200))).toBe(false)
    expect(writesTooLarge(table(1_000, 400))).toBe(true)
    expect(writesTooLarge(table(5_000, 2_400))).toBe(true)
  })

  test('lines many levels deep may be written up to the fixed allowance', () => {
    expect(writesTooLarge(markdownToTiptapJson('> '.repeat(20) + 'a\n'.repeat(2_000)))).toBe(false)
    expect(writesTooLarge(markdownToTiptapJson('> '.repeat(100) + 'a\n'.repeat(2_000)))).toBe(true)
  })
})

describe('markdownAsPlainDoc', () => {
  test('makes a paragraph of each block of lines and a line break of each line', () => {
    expect(markdownAsPlainDoc('# One  \n  two\n\n\n|three|\r\n\t\nfour\rfive')).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '# One' },
            { type: 'hardBreak' },
            { type: 'text', text: '  two' },
          ],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '|three|' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'four' },
            { type: 'hardBreak' },
            { type: 'text', text: 'five' },
          ],
        },
      ],
    })
  })

  test('is empty for blank markdown', () => {
    expect(markdownAsPlainDoc(' \n\t\n')).toEqual({ type: 'doc', content: [] })
  })

  test('holds the lines past the node limit in one last block, so sanitizing drops nothing', () => {
    const lines = Array.from({ length: 6_000 }, (_, i) => `line ${i}`)
    const markdown = lines.join('\n\n')
    const doc = markdownAsPlainDoc(markdown)
    expect(nodesOf(doc).length).toBeLessThanOrEqual(MAX_TIPTAP_NODES)
    expect(nodesOf(doc).length).toBeGreaterThan(MAX_TIPTAP_NODES - 4)
    expect(sanitizeTiptapContent(doc)).toEqual(doc)
    const last = doc.content!.at(-1)!
    expect(last.type).toBe('codeBlock')
    const text = nodesOf(doc)
      .filter((node) => node.type === 'text')
      .flatMap((node) => node.text!.split('\n'))
      .filter((line) => line.length > 0)
    expect(text).toEqual(lines)
  })

  test('a single block longer than the node limit starts as a paragraph', () => {
    const lines = Array.from({ length: 4_000 }, (_, i) => `line ${i}`)
    const doc = markdownAsPlainDoc(lines.join('\n'))
    expect(doc.content!.map((node) => node.type)).toEqual(['paragraph', 'codeBlock'])
    expect(nodesOf(doc).length).toBeLessThanOrEqual(MAX_TIPTAP_NODES)
    expect(nodesOf(doc).length).toBeGreaterThan(MAX_TIPTAP_NODES - 4)
    expect(sanitizeTiptapContent(doc)).toEqual(doc)
    const text = nodesOf(doc)
      .filter((node) => node.type === 'text')
      .flatMap((node) => node.text!.split('\n'))
    expect(text).toEqual(lines)
  })

  test('a document that fits exactly has no last block', () => {
    // 2,499 one-line paragraphs of two nodes each, and the document: 4,999 nodes.
    const doc = markdownAsPlainDoc(Array<string>(2_499).fill('x').join('\n\n'))
    expect(nodesOf(doc)).toHaveLength(MAX_TIPTAP_NODES - 1)
    expect(doc.content!.every((node) => node.type === 'paragraph')).toBe(true)
  })

  test('is never much larger than the text it holds', () => {
    for (const markdown of ['x\n'.repeat(5_000), 'x\n\n'.repeat(5_000), 'x'.repeat(10_000)]) {
      const doc = markdownAsPlainDoc(markdown)
      expect(JSON.stringify(doc).length).toBeLessThan(32 * markdown.length + 256)
      expect(exceedsStoredSize(doc, storedSizeLimit(markdown.length))).toBe(false)
    }
  })
})

describe('scanMarkdown: lines inside quotes and list items', () => {
  const nested = (markdown: string) => scanMarkdown(markdown).nestedLines

  test('counts a line once for each level it opens', () => {
    expect(nested('a\nb\n\nc')).toBe(0)
    expect(nested('- a')).toBe(1)
    expect(nested('> > - a')).toBe(3)
    expect(nested('> a\n> b\n> c')).toBe(3)
  })

  test('counts a line with no marks of its own inside what the lines before it opened', () => {
    // Text that carries on from the item, and blank lines before text indented under it.
    expect(nested('- - - a\nb\nc')).toBe(9)
    expect(nested('- - - a\n\n\n      b')).toBe(12)
    expect(nested('> > a\nb')).toBe(4)
  })

  test('counts nothing for text at the margin after a blank line, and starts again at a marked line there', () => {
    expect(nested('- - - a\n\nb\nc\nd')).toBe(3 + 3)
    expect(nested('- - - a\n\n- b\nc')).toBe(3 + 3 + 1 + 1)
    expect(nested('> > a\n\n> b')).toBe(2 + 2 + 1)
  })

  test('markdown with more nested lines than the limit is kept from the parser', () => {
    const item = `${'- '.repeat(90)}a\n`
    const blank = (lines: number) => `${item}${'\n'.repeat(lines)}${' '.repeat(182)}b`
    const text = (lines: number) => `${item}${'b\n'.repeat(lines)}`
    const within = Math.floor(MAX_NESTED_LINES / 90) - 2
    for (const shape of [blank, text]) {
      expect(markdownFitsParser(shape(within))).toBe(true)
      expect(markdownFitsParser(shape(within + 3))).toBe(false)
      expect(markdownToTiptapJson(shape(within + 3))).toEqual(markdownAsPlainDoc(shape(within + 3)))
    }
  })

  test('a long document a few levels deep is far inside the limit', () => {
    const markdown = '> - 1. Some words on a line of nested text.\n'.repeat(20_000).trimEnd()
    expect(nested(markdown)).toBe(60_000)
    expect(nested(markdown)).toBeLessThan(MAX_NESTED_LINES / 5)
    // Lists written with indentation count once a line, however deep.
    expect(nested('- a\n  - b\n    - c\n      - d\n'.repeat(5_000))).toBeLessThan(21_000)
  })
})

describe('scanMarkdown: lines of text that carry a quote on', () => {
  const reread = (markdown: string) => scanMarkdown(markdown).quoteRereading
  const copied = (markdown: string) => scanMarkdown(markdown).quoteCopying

  test('under a quote in a quote, or a list in one, counts the characters around each, up to the nearest blank lines', () => {
    expect(reread('> > a\n> > b\n\nc')).toBe(0)
    expect(reread('a\nb\n> > c')).toBe(0)
    // One such line in a run of ten characters, then one in a run of fourteen.
    expect(reread('> > a\nb\nc\n\n> > d\n> > e\nf\n')).toBe(10 + 14)
    // Two in one run of sixteen.
    expect(reread('> > a\nb\n> > a\nb\n')).toBe(2 * 16)
    // A quote in a quote in a list item is one too.
    expect(reread('- > > a\n  b')).toBe(12)
    // So is a quoted line under one inside more quotes.
    expect(reread('> > a\n> b\n')).toBe(10)
    expect(reread('>>>a\n>>b\n>c\n')).toBe(2 * 12)
    expect(reread('> a\n> > b\n> > c\n')).toBe(0)
    // A line under that one is still inside both quotes.
    expect(reread('> > a\n> b\nc\n')).toBe(2 * 12)
    // A list in a quote, with or without text in its item, on that line or one above.
    expect(reread('> - a\nb\n')).toBe(8)
    expect(reread('> 1.\nb\n')).toBe(7)
    expect(reread('> - a\n> b\nc\n')).toBe(12)
    expect(reread('- > - a\n  b\n')).toBe(12)
    expect(reread('>> 1) a\n> b\n')).toBe(12)
  })

  test('under a quote that holds neither counts the lines around each', () => {
    // The parser reads none of these again. It copies the lines left in the quote.
    expect(reread('> a\nb\nc\n\n> d\n> e\nf\n')).toBe(0)
    expect(copied('> a\nb\nc\n\n> d\n> e\nf\n')).toBe(3 + 3)
    expect(copied('> a\nb\n> a\nb\n')).toBe(2 * 4)
    // A quote in a list item holds no list.
    expect(reread('- > a\n  b')).toBe(0)
    expect(copied('- > a\n  b')).toBe(2)
    expect(copied('> a\n> b\n\nc')).toBe(0)
    expect(copied('> > a\nb\n')).toBe(0)
  })

  test('applies the quote reading limit', () => {
    const units = [
      '> > a\nb\n',
      '> - a\nb\n',
      '> -\nb\n',
      '- > > a\n  b\n',
      '> > a\n> b\n',
      '>>a\n>b\n',
      '>\t>a\n>b\n',
    ]
    for (const unit of units) {
      const within = unit.repeat(Math.floor(Math.sqrt(MAX_QUOTE_REREADING / unit.length)) - 1)
      const past = unit.repeat(Math.floor(Math.sqrt(MAX_QUOTE_REREADING / unit.length)) + 2)
      expect(markdownFitsParser(within)).toBe(true)
      expect(markdownFitsParser(past)).toBe(false)
      expect(markdownToTiptapJson(past)).toEqual(markdownAsPlainDoc(past))
    }
  })

  test('applies the quote copying limit', () => {
    const units = [
      ['', '> a\nb\n'],
      ['', '> a\n> b\nc\nd\n'],
      // In a list item, which is one run of lines with the item's first.
      ['- a\n', '  > a\n  b\n'],
    ]
    for (const [first, unit] of units) {
      const lines = unit!.split('\n').length - 1
      const within = first + unit!.repeat(Math.floor(Math.sqrt(MAX_QUOTE_COPYING / lines)) - 1)
      const past = first + unit!.repeat(Math.floor(Math.sqrt(MAX_QUOTE_COPYING / lines)) + 2)
      expect(markdownFitsParser(within)).toBe(true)
      expect(markdownFitsParser(past)).toBe(false)
      expect(markdownToTiptapJson(past)).toEqual(markdownAsPlainDoc(past))
    }
  })

  test('replies written under quoted lines are read as quotes and replies', () => {
    const thread = '> How do I do the thing?\nYou do it like this.\n'
    for (const replies of [700, 4_000]) {
      const markdown = thread.repeat(replies)
      expect(reread(markdown)).toBe(0)
      expect(copied(markdown)).toBeLessThan(MAX_QUOTE_COPYING / 3)
      const doc = markdownToTiptapJson(markdown)
      expect(doc).not.toEqual(markdownAsPlainDoc(markdown))
      expect(doc.content?.map((node) => node.type)).toEqual(['blockquote'])
    }
  })

  test('replies written under quoted lines are far inside the limits', () => {
    const thread = '> Some words that were written before.\nAnd the reply to them.\n'
    expect(copied(thread.repeat(100))).toBeLessThan(MAX_QUOTE_COPYING / 1_000)
    // Under a quote of a quote they are read again.
    const deeper = `> ${thread}`
    expect(reread(deeper.repeat(100))).toBeLessThan(MAX_QUOTE_REREADING / 8)
    // With a blank line between them, as people write them, each is counted alone.
    expect(reread(`${deeper}\n`.repeat(3_000))).toBeLessThan(MAX_QUOTE_REREADING / 50)
    expect(copied(`${thread}\n`.repeat(3_000))).toBeLessThan(MAX_QUOTE_COPYING / 1_000)
    expect(markdownFitsParser(`${deeper}\n`.repeat(3_000))).toBe(true)
  })
})
