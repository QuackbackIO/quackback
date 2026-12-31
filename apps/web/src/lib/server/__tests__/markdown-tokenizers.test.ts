/** Count parser work independently of the runtime clock. */
import { afterEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import { markdownToTiptapJson, markdownToTiptapJsonBy } from '../markdown-tiptap'
import { markdownAsPlainDoc } from '../markdown-budget'
import { MAX_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'
import { emailHtmlToContent } from '../content/email-html-to-content'
import {
  FREE_REREADING,
  HEADING_READ_LIMIT,
  HTML_BLOCK_START,
  LINK_BY_RUNS,
  LINK_TITLE_ESCAPES,
  LINK_TITLE_OPEN,
  PARAGRAPH_TO_TABLE_START,
  REREADING_GROWS_TO,
  REREADING_PER_CHARACTER,
  TABLE_START,
  measureRereading,
  rereadingLimit,
  withRereadingLimit,
  type DeadlineClock,
} from '../markdown-tokenizers'
import { failOnParserFault } from './markdown-fault-log'

/** The parser library the manager uses: one for the whole process. */
const library = new MarkdownManager({ extensions: [] }).instance as unknown as {
  Lexer: {
    rules: { block: { gfm: Record<string, RegExp> }; inline: { gfm: Record<string, RegExp> } }
    prototype: { blockTokens: (src: string, ...rest: unknown[]) => unknown }
  }
  Tokenizer: {
    prototype: {
      emStrong: (src: string) => unknown
      link: (src: string) => unknown
      list: (src: string) => unknown
      blockquote: (src: string) => unknown
    }
  }
}

/** Observe rule calls without retaining their arguments. */
function watchingRule(
  rule: RegExp,
  seen: (text: string, found: RegExpExecArray | null) => void,
  run: () => void
): void {
  const exec = RegExp.prototype.exec
  RegExp.prototype.exec = function (this: RegExp, text: string) {
    const found = exec.call(this, text)
    if (this === rule) seen(text, found)
    return found
  }
  try {
    run()
  } finally {
    RegExp.prototype.exec = exec
  }
}

/** A clock by which no deadline passes: what stops a parse told the time by it is a limit. */
const NO_DEADLINE: DeadlineClock = { now: () => 0 }

/**
 * `length` characters of the alphabet of base64url, the same each time: a
 * key, a token or an encoded file pasted into a document.
 */
function base64url(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  let state = 1
  let out = ''
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    out += alphabet[state >>> 26]
  }
  return out
}

function typesOf(doc: JSONContent): string[] {
  return (doc.content ?? []).map((node) => node.type ?? '')
}

function textOf(node: JSONContent): string {
  return node.text ?? (node.content ?? []).map(textOf).join('')
}

// Markdown is kept as plain text when anything at all is thrown out of a
// parse, and what is no limit is logged as a fault. A test here that
// expects plain text expects it of a limit, not of a fault in the code.
failOnParserFault()

afterEach(() => {
  vi.restoreAllMocks()
})

/** Check that the parser enforces its budget. */
describe('the limit is attached to the parser', () => {
  test('link parsing stops at its spacing limit', () => {
    // Under a heading, which only a document that was not parsed keeps as text.
    const markdown = `# A heading\n\n[a](${'\u00a0'.repeat(101)}b`
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
    expect(markdownToTiptapJson('# A heading').content?.[0]?.type).toBe('heading')
  })
})

describe('what the tokenizers read', () => {
  /** Characters handed to `split` while `markdown` is parsed. */
  function charactersSplit(markdown: string): { doc: JSONContent; split: number } {
    let split = 0
    const original = String.prototype.split
    const spy = vi.spyOn(String.prototype, 'split').mockImplementation(function (
      this: string,
      ...args: unknown[]
    ) {
      split += this.length
      return original.apply(this, args as never)
    } as never)
    try {
      return { doc: markdownToTiptapJson(markdown), split }
    } finally {
      spy.mockRestore()
    }
  }

  test.each([
    ['paragraphs', 'a\n\n'.repeat(800)],
    ['rules', '---\n'.repeat(600)],
    ['headings', '# a\n'.repeat(600)],
    ['task lists apart', '- [ ] a\n\n'.repeat(300)],
    ['task lists under text', 'a\n- [ ] b\n\n'.repeat(250)],
    ['indented task lists ended by text', '  - [ ] a\n x\n'.repeat(200)],
  ])('%s stay within the block reading limit', (_name, markdown) => {
    const { doc, split } = charactersSplit(markdown)
    expect(doc.content!.length).toBeGreaterThan(190)
    expect(split).toBeLessThan(20 * markdown.length)
  })

  test.each([
    ['brackets', '['.repeat(3_000)],
    ['angle brackets', '<a '.repeat(1_000)],
    ['code marks', '`a '.repeat(1_000)],
  ])('case conversion stays bounded around %s', (_name, markdown) => {
    let lowered = 0
    const original = String.prototype.toLowerCase
    const spy = vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (
      this: string
    ) {
      lowered += this.length
      return original.call(this)
    })
    const doc = markdownToTiptapJson(markdown)
    spy.mockRestore()
    expect(textOf(doc).length).toBeGreaterThan(markdown.length / 2)
    expect(lowered).toBeLessThan(20 * markdown.length)
  })

  test('underlined text is still read, in either case and beside other tags', () => {
    const marksOf = (markdown: string) =>
      markdownToTiptapJson(markdown).content![0]!.content!.map((node) => [
        node.text,
        ...(node.marks ?? []).map((mark) => mark.type),
      ])
    expect(marksOf('a <u>b</u> c')).toEqual([['a '], ['b', 'underline'], [' c']])
    expect(marksOf('<U>b</U>')).toEqual([['b', 'underline']])
    expect(marksOf('1 < 2 and <u>*b*</u>')).toEqual([['1 < 2 and '], ['b', 'italic', 'underline']])
  })

  test('reads each table once', () => {
    const markdown = 'a|b\n-|-\n***\n'.repeat(200) + '`|`|b\n-|-\n'
    const blockTokens = vi.spyOn(library.Lexer.prototype, 'blockTokens')

    const doc = markdownToTiptapJson(markdown)

    // Once for the document and once for the table with the code span.
    expect(blockTokens.mock.calls.length).toBeLessThanOrEqual(4)
    expect(typesOf(doc).filter((type) => type === 'table')).toHaveLength(201)
    expect(typesOf(doc).filter((type) => type === 'horizontalRule')).toHaveLength(200)
  })

  test('bounds tag searches within a paragraph', () => {
    const markdown = 'some_name and '.repeat(5_000)
    const indexOf = String.prototype.indexOf
    let searched = 0
    String.prototype.indexOf = function (this: string, ...args: [string, number?]) {
      if (args[0] === '<') searched += this.length
      return indexOf.apply(this, args)
    }
    let doc!: JSONContent
    try {
      doc = markdownToTiptapJson(markdown)
    } finally {
      String.prototype.indexOf = indexOf
    }

    expect(typesOf(doc)).toEqual(['paragraph'])
    expect(searched).toBeLessThan(markdown.length * 10)
  })

  test('text stops before a tag of its own accord, wherever one starts', () => {
    // What the underline tokenizer relies on to give no start of its own.
    const text = library.Lexer.rules.inline.gfm.text!
    for (const [source, taken] of [
      ['ab<u>c</u>', 'ab'],
      ['a <u>', 'a '],
      ['a<', 'a'],
      ['a  \n<u>b</u>', 'a'],
      ['name@<u>', 'n'],
      ['www<u>', 'www'],
      ['a_b<u>', 'a'],
      // Its first character is taken whatever it is: a tag there was offered to the tokenizer first.
      ['<b<u>', '<b'],
      ['<<u>', '<'],
    ] as const) {
      expect(text.exec(source)?.[0]).toBe(taken)
    }
    const marksOf = (markdown: string) =>
      markdownToTiptapJson(markdown).content![0]!.content!.map((node) => [
        node.text,
        ...(node.marks ?? []).map((mark) => mark.type),
      ])
    expect(marksOf('ab<u>c</u>')).toEqual([['ab'], ['c', 'underline']])
    expect(marksOf('a_b<U>c</U>d')).toEqual([['a_b'], ['c', 'underline'], ['d']])
    expect(marksOf('<<u>c</u>')).toEqual([['<'], ['c', 'underline']])
    expect(marksOf('a  \n<u>c</u>')).toEqual([['a'], [undefined], ['c', 'underline']])
  })

  test('a pipe in a code span is one cell, in a table followed by text or by nothing', () => {
    for (const after of ['', '\n', '\n\nAfter', '\n\n\nAfter']) {
      const doc = markdownToTiptapJson(`| a | b |\n|---|---|\n| \`x|y\` | 2 |\n| 3 | 4 |${after}`)
      const rows = doc.content![0]!.content!
      expect(rows.map((row) => row.content!.map(textOf))).toEqual([
        ['a', 'b'],
        ['x|y', '2'],
        ['3', '4'],
      ])
      expect(typesOf(doc)).toEqual(after.trim() ? ['table', 'paragraph'] : ['table'])
    }
  })

  test('a line that ends a table is kept when a later line has a pipe in a code span', () => {
    const doc = markdownToTiptapJson('a|b\n-|-\n1|2\n# Heading\ntext `x|y` text')
    expect(typesOf(doc)).toEqual(['table', 'heading', 'paragraph'])
  })

  test('a task list reads the same whatever follows it', () => {
    const list = '- [ ] one\n  more\n\n  still one\n- [x] two\n  - [ ] nested\n'
    const alone = markdownToTiptapJson(list).content![0]
    expect(alone!.type).toBe('taskList')
    for (const after of [
      'after',
      '\nafter',
      '# after',
      '- bullet',
      '\n- [ ] another list',
      ' \n\nx',
    ]) {
      const doc = markdownToTiptapJson(list + after)
      expect(doc.content![0]).toEqual(alone)
      expect(doc.content!.length).toBeGreaterThan(1)
    }
  })
})

describe('parser read limits', () => {
  test('emphasis parsing stops at its limit and keeps the text', () => {
    for (const opener of ['*a ', '_a ', '~a ', '**a ']) {
      const markdown = opener.repeat(Math.floor(10_000 / opener.length))
      const emphasis = vi.spyOn(library.Tokenizer.prototype, 'emStrong')

      const doc = markdownToTiptapJson(markdown)

      expect(textOf(doc)).toBe(markdown.trimEnd())
      if (opener !== '~a ') expect(emphasis.mock.calls.length).toBeLessThan(1_000)
      expect(typesOf(doc)).toEqual(['paragraph'])
      emphasis.mockRestore()
    }
  })

  test('bounds heading checks inside list items', () => {
    const markdown = '- a\n' + 'b\n'.repeat(1_500)
    let read = 0
    let doc!: JSONContent
    watchingRule(
      library.Lexer.rules.block.gfm.lheading!,
      (text) => (read += text.length),
      () => (doc = markdownToTiptapJson(markdown))
    )

    expect(typesOf(doc)).toEqual(['bulletList'])
    expect(textOf(doc)).toBe(markdown.slice(2).trimEnd())
    expect(read).toBeLessThan(20 * markdown.length)
  })

  test('list parsing stops at its limit', () => {
    const markdown = '- a\n' + 'b\n'.repeat(20_000)
    const doc = markdownToTiptapJson(markdown)
    // Plain text: the lines that fit as a paragraph, the rest in one block.
    expect(typesOf(doc)).toEqual(['paragraph', 'codeBlock'])
    expect(textOf(doc).replace(/\n/g, '').length).toBe(markdown.replace(/\n/g, '').length)
  })

  test('link parsing stops at its limit and keeps the text', () => {
    const markdown = '[a]('.repeat(16_000)
    const link = vi.spyOn(library.Tokenizer.prototype, 'link')
    const doc = markdownToTiptapJson(markdown)
    expect(link.mock.calls.length).toBeLessThan(12_000)
    expect(textOf(doc)).toBe(markdown)
  })

  test.each([
    ['underscores', '_'],
    ['address characters', 'a.b-c+d'],
  ])('address parsing stops at its limit for %s', (_name, unit) => {
    const markdown = unit.repeat(Math.floor(65_536 / unit.length)) + '@'
    let tried = 0
    let doc!: JSONContent
    watchingRule(
      library.Lexer.rules.inline.gfm.text!,
      () => tried++,
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(tried).toBeLessThan(10_000)
    expect(textOf(doc)).toBe(markdown)
  })

  test.each([
    ['a paragraph', (run: string) => run],
    ['a heading', (run: string) => `# ${run}`],
    ['a table cell', (run: string) => `|a|\n|-|\n|${run}|`],
    ['a quote', (run: string) => `> ${run}`],
    ['a list item', (run: string) => `- ${run}`],
    ['a task item', (run: string) => `- [ ] ${run}`],
  ])(
    'inline parsing stops at its limit in %s and keeps the original text intact',
    (_name, around) => {
      const markdown = around('a_'.repeat(32_768))
      let tried = 0
      let doc!: JSONContent
      watchingRule(
        library.Lexer.rules.inline.gfm.text!,
        () => tried++,
        () => (doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE))
      )
      expect(tried).toBeLessThan(5_000)
      expect(doc).toEqual(markdownAsPlainDoc(markdown))
    }
  )

  test.each([
    ['an underscore and a letter', '_a'],
    ['names with underscores', 'snake_case_name_'],
    ['letters and exclamation marks', 'a!'],
    ['words and the start of a web address', 'ahttp'],
  ])('text parsing stops at its limit for %s', (_name, unit) => {
    const markdown = unit.repeat(Math.floor(65_536 / unit.length))
    let tried = 0
    let doc!: JSONContent
    watchingRule(
      library.Lexer.rules.inline.gfm.text!,
      () => tried++,
      () => (doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE))
    )
    expect(tried).toBeLessThan(5_000)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('names with underscores among words, and one long name, are read for a fraction of the limit', () => {
    const line =
      'Set max_retry_count and the retry_backoff_ms of the http_client, then call run_all.\n'
    const writing = line.repeat(Math.floor(200_000 / line.length))
    // A key of a kind people paste: letters, digits, hyphens and underscores, with no space in it.
    const key = 'eyJhbGciOiJIUzI1NiJ9_'.repeat(100)
    const markdown = `${writing}\n${key}\n`
    let doc!: JSONContent
    const reread = measureRereading(() => (doc = markdownToTiptapJson(markdown)))

    expect(typesOf(doc)).toEqual(['paragraph', 'paragraph'])
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 20)
  })

  test('a long key of letters, digits, hyphens and underscores in a document is still read as markdown', () => {
    const markdown = `# Title\n\nSome *emphasis*.\n\n${base64url(120_000)}\n\n- one\n- two\n`

    const doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE)

    expect(typesOf(doc)).toEqual(['heading', 'paragraph', 'paragraph', 'bulletList'])
  })

  test('counts address characters against the budget', () => {
    const run = 2_000
    const markdown = `# Title\n\n${'a.b-c+d'.repeat(run / 7).padEnd(run, 'a')}@`
    let doc!: JSONContent
    const reread = measureRereading(() => (doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE)))

    expect(typesOf(doc)).toEqual(['heading', 'paragraph'])
    expect(reread).toBeGreaterThan(0.9 * ((run * run) / 2))
    expect(reread).toBeLessThan(1.1 * ((run * run) / 2))
  })

  test('a run that starts where the text before it ended is not charged', () => {
    const word = ` !${'a'.repeat(62)}`
    const markdown = `# Title\n\n${word.repeat(Math.floor(100_000 / word.length))}`
    let doc!: JSONContent
    const reread = measureRereading(() => (doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE)))

    expect(typesOf(doc)).toEqual(['heading', 'paragraph'])
    expect(reread).toBeLessThan(markdown.length / 20)
  })

  test('an email whose text is a long run of address characters before an @ is never handed to the parser', () => {
    const run = 'a.b-c+d'.repeat(20_000) + '@'
    let tried = 0
    let content!: ReturnType<typeof emailHtmlToContent>
    watchingRule(
      library.Lexer.rules.inline.gfm.text!,
      () => tried++,
      () => (content = emailHtmlToContent(`<p>${run}</p>`))
    )
    // The email conversion reads the text itself. The parser's text rule,
    // which the two tests above count, is not tried at all.
    expect(tried).toBe(0)
    expect(JSON.stringify(content)).toContain(run.slice(0, 1_000))
  })

  test('URL parsing stops at its limit', () => {
    const markdown = `http://a.b/${'.'.repeat(64_000)}`
    let tried = 0
    let doc!: JSONContent
    watchingRule(
      library.Lexer.rules.inline.gfm._backpedal!,
      () => tried++,
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(tried).toBeLessThan(8_000)
    expect(textOf(doc)).toBe(markdown)
  })

  test.each([
    ['with a pipe in a code span after each', 'a\n-|-\n`|`\n', 1_000],
    ['with text after each', 'a\n-|-\nb\n', 3_000],
  ])(
    'table parsing stops at its limit for %s',
    (_name, lines, times) => {
      const markdown = lines.repeat(times)
      let read = 0
      let doc!: JSONContent
      watchingRule(
        library.Lexer.rules.block.gfm.table!,
        (_text, found) => (read += found ? found[0].length : 0),
        () => (doc = markdownToTiptapJson(markdown))
      )
      expect(read).toBeLessThan(40 * markdown.length + 1_000_000)
      expect(textOf(doc).replace(/\s/g, '')).toBe(markdown.replace(/\s/g, ''))
    },
    120_000
  )

  /**
   * Characters the stock underline tokenizer reads while `markdown` is
   * parsed, looking for the closing tag. It looks with a rule of its own,
   * known here by its source.
   */
  function underlineRead(markdown: string): { doc: JSONContent; read: number } {
    const exec = RegExp.prototype.exec
    let read = 0
    RegExp.prototype.exec = function (this: RegExp, text: string) {
      const from = this.lastIndex
      const found = exec.call(this, text)
      if (this.source.endsWith('|<\\/u>')) read += (found ? this.lastIndex : text.length) - from
      return found
    }
    try {
      return { doc: markdownToTiptapJson(markdown), read }
    } finally {
      RegExp.prototype.exec = exec
    }
  }

  test.each([
    ['in a row', '<u>a '.repeat(6_000)],
    ['with a code span after each', '<u>`a` '.repeat(4_000)],
    ['one inside the other', '<u>'.repeat(4_000) + 'a' + '</u>'.repeat(4_000)],
    ['with a closing tag in a code span at the end', '<u>a '.repeat(6_000) + '`</u>`'],
  ])('underline parsing stops at its limit for %s', (_name, markdown) => {
    const { doc, read } = underlineRead(markdown)
    expect(read).toBeLessThan(rereadingLimit(markdown.length) + markdown.length)
    expect(textOf(doc).replace(/\s/g, '')).toBe(markdown.replace(/\s/g, ''))
  })

  test('a paragraph of many underlines is read as before, far inside the limit', () => {
    const markdown = 'some <u>underlined</u> text and `code` '.repeat(1_500)
    const { doc, read } = underlineRead(markdown)
    expect(typesOf(doc)).toEqual(['paragraph'])
    expect(
      doc.content![0].content!.filter((node) => node.marks?.[0]?.type === 'underline')
    ).toHaveLength(1_500)
    expect(read).toBe(1_500 * 'underlined</u>'.length)
    expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeLessThan(
      rereadingLimit(markdown.length) / 4
    )
  })

  /** Calls of `trim` while `markdown` is parsed: the stock task list tokenizer makes one for each line it looks at. */
  function linesLookedAt(markdown: string): { doc: JSONContent; looks: number } {
    const trim = String.prototype.trim
    let looks = 0
    String.prototype.trim = function (this: string) {
      looks++
      return trim.call(this)
    }
    try {
      return { doc: markdownToTiptapJson(markdown), looks }
    } finally {
      String.prototype.trim = trim
    }
  }

  test.each([
    ['empty', '\n'],
    ['of spaces', '  \n'],
  ])(
    'task list lookahead stays within its limit for %s and preserves the original text',
    (_name, blank) => {
      const markdown = '- [ ] a\n' + blank.repeat(4_000) + '  x\n'
      const { doc, looks } = linesLookedAt(markdown)
      expect(looks).toBeLessThan(100_000)
      expect(typesOf(doc)).not.toContain('taskList')
      expect(textOf(doc).replace(/\s/g, '')).toBe('-[]ax')
    }
  )

  test('a task item with blank lines inside it is read as before', () => {
    const markdown = ('- [ ] a\n' + '\n'.repeat(40) + '  x\n\n').repeat(50)
    const { doc, looks } = linesLookedAt(markdown)
    // As before, with the empty paragraph the last blank line leaves.
    expect(typesOf(doc)).toEqual([...Array<string>(50).fill('taskList'), 'paragraph'])
    expect(textOf(doc)).toBe('ax'.repeat(50))
    expect(looks).toBeLessThan(100_000)
  })

  test('a document that is all tables stays far inside the limit', () => {
    const table = '| a | b | c |\n|---|---|---|\n' + '| one | `x|y` | three |\n'.repeat(40)
    const markdown = `${table}\n`.repeat(60)
    let doc!: JSONContent
    const reread = measureRereading(() => {
      doc = markdownToTiptapJson(markdown)
    })
    expect(typesOf(doc).filter((type) => type === 'table')).toHaveLength(60)
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 3)
  })

  test('a paragraph of many links, and of many brackets that are not links, is read as before', () => {
    const links = Array.from({ length: 600 }, (_, i) => `[link ${i}](https://example.com/${i})`)
    let doc!: JSONContent
    const forLinks = measureRereading(() => {
      doc = markdownToTiptapJson(links.join('\n'))
    })
    expect(doc.content).toHaveLength(1)
    expect(
      doc.content![0]!.content!.filter((node) => node.marks?.[0]?.type === 'link')
    ).toHaveLength(600)
    expect(forLinks).toBeLessThan(rereadingLimit(0) / 20)

    const log = Array.from({ length: 600 }, (_, i) => `[INFO] request ${i} took 12ms [cache miss]`)
    let logged!: JSONContent
    const forLog = measureRereading(() => {
      logged = markdownToTiptapJson(log.join('\n'))
    })
    expect(textOf(logged)).toBe(log.join('\n'))
    expect(forLog).toBeLessThan(rereadingLimit(0) / 2)
  })

  test('a heading written as text over a line of = or - is still one', () => {
    expect(markdownToTiptapJson('Title\n===\n\nBody').content).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'Body' }] },
    ])
    expect(typesOf(markdownToTiptapJson('Two\nlines\n---\nBody'))).toEqual(['heading', 'paragraph'])
    // Not under a blank line.
    expect(typesOf(markdownToTiptapJson('Title\n\n==='))).toEqual(['paragraph', 'paragraph'])
  })

  test('writing people do stays far inside the limit', () => {
    const markdown = [
      '# Release notes',
      '',
      'Some *emphasis*, some **strong** text, a snake_case_name and ~~struck~~ words. '.repeat(30),
      '',
      ...Array.from({ length: 300 }, (_, i) => `- item ${i} with _emphasis_\n  and a second line`),
      '',
      '| a | b |\n|---|---|\n' + '| `x|y` | *z* |\n'.repeat(100),
    ].join('\n')
    let doc!: JSONContent
    const reread = measureRereading(() => {
      doc = markdownToTiptapJson(markdown)
    })
    expect(typesOf(doc)).toEqual(['heading', 'paragraph', 'bulletList', 'table'])
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 20)
  })

  test('the parser is left as it was found, whether the parse ends or throws', () => {
    const { block, inline } = library.Lexer.rules
    const rules = [
      block.gfm.lheading,
      block.gfm.table,
      inline.gfm.link,
      inline.gfm._backpedal,
      inline.gfm.emStrongRDelimAst,
      inline.gfm.emStrongRDelimUnd,
      inline.gfm.delRDelim,
    ]
    const touched = () => rules.filter((rule) => Object.hasOwn(rule!, 'exec')).length

    expect(withRereadingLimit(1_000, touched)).toBe(rules.length)
    expect(touched()).toBe(0)
    expect(() =>
      withRereadingLimit(1_000, () => {
        throw new Error('stop')
      })
    ).toThrow('stop')
    expect(touched()).toBe(0)
    markdownToTiptapJson('*a '.repeat(3_000))
    expect(touched()).toBe(0)
  })
})

/** Simulate a missing match independently of the runtime. */
describe('missing rule matches', () => {
  /** Run `run` with `rules` finding nothing in text over `longest` characters. Returns how often they were tried on such text. */
  function givingUpOn(rules: (RegExp | null)[], longest: number, run: () => void): number {
    const exec = RegExp.prototype.exec
    let tried = 0
    RegExp.prototype.exec = function (this: RegExp, text: string) {
      if (rules.includes(this) && text.length > longest) {
        tried++
        return null
      }
      return exec.call(this, text)
    }
    try {
      run()
    } finally {
      RegExp.prototype.exec = exec
    }
    return tried
  }
  const rules = library.Lexer.rules.block.gfm

  test.each([
    ['the paragraph rule', [rules.paragraph!, PARAGRAPH_TO_TABLE_START], 'b\n'.repeat(3_000)],
    [
      'the paragraph rule, after a heading',
      [rules.paragraph!, PARAGRAPH_TO_TABLE_START],
      `# a\n${'b\n'.repeat(3_000)}`,
    ],
    ['the quote rule', [rules.blockquote!], `> a\n${'b\n'.repeat(3_000)}`],
    ['the quote rule, on quoted lines', [rules.blockquote!], '   > a\n'.repeat(1_000)],
    ['the table rule', [rules.table!], `a|b\n-|-\n${'c|d\n'.repeat(1_500)}`],
    ['the table rule, with no rows', [rules.table!], `${'a'.repeat(3_000)}|b\n -|-`],
    ['the HTML rule', [rules.html!], `${'<p>\n'.repeat(40)}${'\n'.repeat(1_500)}tail text`],
    [
      'the HTML rule, on a closing tag',
      [rules.html!],
      `${'</div>\n'.repeat(40)}${'\n'.repeat(1_500)}a`,
    ],
    [
      'the HTML rule, on a tag of no kind',
      [rules.html!],
      `${'<a>\n'.repeat(40)}${'\n'.repeat(1_500)}a`,
    ],
    ['the HTML rule, on a comment', [rules.html!], `<!-- a\n${'b\n'.repeat(1_500)}`],
  ])('%s finding nothing where it has a match stops the parse', (_name, giveUp, markdown) => {
    let doc!: JSONContent
    const tried = givingUpOn(giveUp, 1_000, () => (doc = markdownToTiptapJson(markdown)))
    expect(tried).toBe(1)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('the HTML rule finding nothing where it has a match in a list item stops the parse', () => {
    const markdown = `- a\n${'  <p>\n'.repeat(40)}${'\n'.repeat(1_500)}  c`
    let doc!: JSONContent
    const tried = givingUpOn([rules.html!], 1_000, () => (doc = markdownToTiptapJson(markdown)))
    // Once on the list, where it has no match, and once on the first tag inside the item.
    expect(tried).toBe(2)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('a rule that finds nothing where it has no match is left alone', () => {
    const markdown = '# a\n\n- b\n\n```\nd\n```\n\n> e\n\nf\n\n| g |\n|---|\n\n---'
    expect(typesOf(markdownToTiptapJson(markdown))).toEqual([
      'heading',
      'bulletList',
      'codeBlock',
      'blockquote',
      'paragraph',
      'table',
      'horizontalRule',
    ])
  })

  test('the HTML rule finding nothing in a line that only starts with a tag is left alone', () => {
    // A tag with text after it on its line starts a paragraph, not a block of HTML.
    const lines = ['<span>a</span> b', '<a href="c">d</a> e', '<b>f', '< g', '<1>', '</span> h']
    for (const line of lines) {
      const markdown = `${line}\n${'i\n'.repeat(1_500)}`
      let tried = 0
      let doc!: JSONContent
      watchingRule(
        rules.html!,
        (text, found) => (tried += text.length > 1_000 && !found ? 1 : 0),
        () => (doc = markdownToTiptapJson(markdown))
      )
      expect(tried).toBe(1)
      expect(typesOf(doc)).toEqual(['paragraph'])
    }
  })

  test('the start of a block of HTML is told from the HTML rule with its ends taken off', () => {
    expect(HTML_BLOCK_START).not.toBeNull()
    const blocks = [
      '<p>',
      '</div>\n\na',
      ' <hr/>',
      '<a>\nb',
      '</a>',
      '<!-- a',
      '<?a',
      '<!A b',
      '<![CDATA[',
      '<pre>\na',
    ]
    const others = ['<span>a</span> b', '<a>b', 'a <p>', '    <p>', '< p>', '<1>', '']
    for (const text of blocks) {
      expect(rules.html!.test(text)).toBe(true)
      expect(HTML_BLOCK_START!.test(text)).toBe(true)
    }
    for (const text of others) {
      expect(rules.html!.test(text)).toBe(false)
      expect(HTML_BLOCK_START!.test(text)).toBe(false)
    }
  })

  /** A small generator of repeatable numbers. */
  function numbers(seed: number): () => number {
    let state = seed
    return () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const LINES = [
    'a',
    'a b',
    'a|b',
    '|a|b|',
    ' a',
    '  a | b',
    '    a',
    '\ta',
    '',
    ' ',
    '   ',
    '\t',
    '-',
    '--',
    '---',
    '-|-',
    '|-|-|',
    '| - | - |',
    ':-:|-:',
    '|:-',
    ' -|-',
    '   -|-',
    '    -|-',
    '- | -',
    '-|- x',
    '-|-  ',
    '|',
    '||',
    '| |',
    '=',
    '===',
    '# a',
    '#a',
    '> a',
    '>',
    '- a',
    '* a',
    '1. a',
    '1) a',
    '2. a',
    '```',
    '~~~',
    '<div>',
    '<b>',
    '</p>',
    '<!-- a',
    '* * *',
    '_ _ _',
    '\\|-',
    'a\r',
    '-|-\r',
    '\u2028',
    '-\u00a0|-',
  ]
  function document(next: () => number): string {
    const count = 1 + Math.floor(next() * 6)
    const lines = Array.from({ length: count }, () => LINES[Math.floor(next() * LINES.length)]!)
    return lines.join('\n') + (next() < 0.3 ? '\n' : '')
  }

  test('the first two lines tell that the table rule has a match, on 20,000 generated texts', () => {
    const next = numbers(1)
    let tables = 0
    for (let i = 0; i < 20_000; i++) {
      const text = document(next)
      const found = rules.table!.exec(text) !== null
      if (found) tables++
      if (TABLE_START.test(text) !== found) {
        throw new Error(
          `table rule ${found ? 'matches' : 'does not match'}: ${JSON.stringify(text)}`
        )
      }
    }
    expect(tables).toBeGreaterThan(500)
  })

  test('the paragraph rule that tells a table from its first two lines takes the same paragraph, on 20,000 generated texts', () => {
    expect(PARAGRAPH_TO_TABLE_START).not.toBeNull()
    const next = numbers(2)
    let stopped = 0
    for (let i = 0; i < 20_000; i++) {
      const text = document(next)
      const theirs = rules.paragraph!.exec(text)
      const ours = PARAGRAPH_TO_TABLE_START!.exec(text)
      if (theirs && theirs[0].length < text.trimEnd().length) stopped++
      if (theirs?.[0] !== ours?.[0] || theirs?.[1] !== ours?.[1] || theirs?.index !== ours?.index) {
        throw new Error(`paragraphs differ: ${JSON.stringify(text)}`)
      }
    }
    expect(stopped).toBeGreaterThan(2_000)
  })

  test('text over a line of = is a heading up to the limit, and a paragraph past it', () => {
    const heading = `${'b'.repeat(HEADING_READ_LIMIT)}\n===\n`
    expect(typesOf(markdownToTiptapJson(heading))).toEqual(['heading'])

    const markdown = `${'b\n'.repeat(HEADING_READ_LIMIT / 2)}b\n===\n`
    let tried = 0
    let doc!: JSONContent
    watchingRule(
      rules.lheading!,
      (text) => (tried += text.length > HEADING_READ_LIMIT ? 1 : 0),
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(tried).toBe(0)
    expect(typesOf(doc)).toEqual(['paragraph'])
    expect(textOf(doc).replace(/\s/g, '')).toBe(markdown.replace(/\s/g, ''))
  })

  test('bounds heading candidates within list items', () => {
    const markdown = `- a\n${'  b\n'.repeat(15_000)}  > q\n  ===\n`
    let slow = 0
    let doc!: JSONContent
    watchingRule(
      rules.lheading!,
      (text) => (slow += text.length > 11_000 ? 1 : 0),
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(slow).toBe(0)
    expect(textOf(doc).replace(/\s/g, '')).toBe(markdown.replace(/\s/g, ''))
  })

  test('skips heading checks past the limit', () => {
    const markdown = `- a\n${'b\n'.repeat(HEADING_READ_LIMIT)}===\n`
    let tried = 0
    let near = 0
    watchingRule(
      rules.lheading!,
      (text) => {
        if (text.length > HEADING_READ_LIMIT + '\n===\n'.length) tried++
        else near++
      },
      () => markdownToTiptapJson(markdown)
    )
    expect(tried).toBe(0)
    // The lines within the limit of the line of = are read, as a heading would be.
    expect(near).toBeGreaterThan(0)
  })
})

describe('what the quote and table rules read', () => {
  const rules = library.Lexer.rules.block.gfm

  test('the table rule is asked once about the same text', () => {
    let asked = 0
    let doc!: JSONContent
    watchingRule(
      rules.table!,
      () => asked++,
      () => (doc = markdownToTiptapJson('| a | b |\n|---|---|\n| c | d |'))
    )
    // The tokenizer here asks where the table ends, and the parser then asks the same.
    expect(asked).toBe(1)
    expect(typesOf(doc)).toEqual(['table'])
  })

  test('nested quote parsing stops at its limit', () => {
    const markdown = '> > a\nb\n'.repeat(1_300)
    let read = 0
    let doc!: JSONContent
    watchingRule(
      rules.blockquote!,
      (_text, found) => (read += found ? found[0].length : 0),
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(read).toBeLessThan(3_000_000)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('quote parsing stops at its line limit', () => {
    const markdown = `${'> '.repeat(8)}a\n${'b\n'.repeat(70_000)}`
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
  })

  test('long quotes people write stay far inside the limit', () => {
    const quoted = '> > > Some *emphasis* and a [link](https://e.co) on a line of quoted text.\n'
    const markdown = `${quoted.repeat(40)}\n`.repeat(70)
    expect(markdown.length).toBeGreaterThan(200_000)
    const reread = measureRereading(() => markdownToTiptapJson(markdown))
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 4)
    expect(typesOf(markdownToTiptapJson(markdown.trimEnd()))).toEqual(
      Array<string>(70).fill('blockquote')
    )
  })

  test('the allowance grows with the markdown up to a length, and no further', () => {
    expect(rereadingLimit(10_000)).toBe(FREE_REREADING + 10_000 * REREADING_PER_CHARACTER)
    expect(rereadingLimit(REREADING_GROWS_TO)).toBe(
      FREE_REREADING + REREADING_GROWS_TO * REREADING_PER_CHARACTER
    )
    expect(rereadingLimit(400_000)).toBe(rereadingLimit(REREADING_GROWS_TO))
  })

  test('a long document of tables, with pipes in code spans, stays far inside the limit', () => {
    const table = '| a | b | c |\n|---|---|---|\n' + '| one | `x|y` | three |\n'.repeat(40)
    const markdown = `${table}\n`.repeat(400)
    expect(markdown.length).toBeGreaterThan(390_000)
    const reread = measureRereading(() => markdownToTiptapJson(markdown))
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 2)
    expect(typesOf(markdownToTiptapJson(markdown.trimEnd()))).toEqual(
      Array<string>(400).fill('table')
    )
  })
})

describe('a numbered list that does not line up', () => {
  /** A list whose first item is indented by `indent`, and whose second has `lines` lines under it. */
  const list = (indent: number, lines: number) =>
    `${' '.repeat(indent)}1. a\n2. b\n${' c\n'.repeat(lines)}`

  test('counts every space that lining it up adds', () => {
    // The second item and each line under it move by the whole indent.
    expect(measureRereading(() => markdownToTiptapJson(list(1_000, 500)))).toBeGreaterThanOrEqual(
      1_000 * 501
    )
  })

  test.each([
    ['numbered lists', (depth: number) => `${' '.repeat(depth * 3)}1. s\n`],
    ['bullets', (depth: number) => `${' '.repeat(depth * 3)}- s\n`],
    ['task lists', (depth: number) => `${' '.repeat(depth * 3)}- [ ] s\n`],
    ['quotes', (depth: number) => `${' '.repeat(depth * 3)}> s\n`],
    ['lists on one line', (depth: number) => (depth === 1 ? `   ${'- 1. '.repeat(5)}s\n` : '')],
  ])('counts those spaces again for each level a line is inside: %s', (_name, level) => {
    const nested = Array.from({ length: 10 }, (_, i) => level(i + 1)).join('')
    const markdown = `${' '.repeat(100)}1. a\n2. b\n${nested}${' c\n'.repeat(200)}`
    // Each of the 200 lines is inside the second item and ten more.
    expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeGreaterThanOrEqual(
      100 * 200 * 11
    )
  })

  test.each([
    ['numbered lists', '1. s', ' word. c'],
    ['numbered lists', '1. s', ' - c'],
    ['bullets', '- s', ' word. c'],
    ['bullets', '- s', ' - c'],
  ])(
    'a line further left does not end the levels it is inside: %s, %s, %s',
    (_name, item, line) => {
      const nested = Array.from({ length: 10 }, (_, i) => `${' '.repeat(i * 3 + 3)}${item}\n`).join(
        ''
      )
      const markdown = `${' '.repeat(100)}1. a\n2. b\n${nested}${line}\n${' c\n'.repeat(200)}`
      expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeGreaterThanOrEqual(
        100 * 200 * 11
      )
    }
  )

  test.each([
    ['on the numbered line', '2. - 1. > b', 4],
    ['at one column, as the first line under an item loses its indent', '2. b\n   - s\n   - s', 3],
  ])('counts the levels that start %s', (_name, levels, depth) => {
    const markdown = `${' '.repeat(100)}1. a\n${levels}\n${' c\n'.repeat(200)}`
    expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeGreaterThanOrEqual(
      100 * 200 * depth
    )
  })

  /**
   * The spaces in the text that `parse` hands to every nested read, and in the
   * source it keeps of every nested numbered list.
   */
  function spacesCopied(parse: () => unknown): number {
    type Block = { type?: string; raw?: string; items?: { tokens?: Block[] }[] }
    const prototype = library.Lexer.prototype
    const { blockTokens } = prototype
    const read = new Set<Block>()
    let copied = 0
    let depth = 0
    const count = (text: string) => (copied += text.split(' ').length - 1)
    const countNested = (list: Block): void => {
      for (const block of (list.items ?? []).flatMap((item) => item.tokens ?? [])) {
        // The numbered list tokenizer builds a nested list itself, without a nested read.
        if (block.type !== 'list' || read.has(block)) continue
        count(block.raw!)
        countNested(block)
      }
    }
    prototype.blockTokens = function (src, ...rest) {
      if (depth > 0) count(src)
      depth++
      try {
        const blocks = blockTokens.call(this, src, ...rest) as Block[]
        for (const block of blocks) {
          if (read.has(block)) continue
          read.add(block)
          countNested(block)
        }
        return blocks
      } finally {
        depth--
      }
    }
    try {
      parse()
    } finally {
      prototype.blockTokens = blockTokens
    }
    return copied
  }

  test('never counts fewer spaces than are copied, however lines are nested', () => {
    let seed = 1
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    const pick = <T>(from: readonly T[]): T => from[below(from.length)]!
    const MARKERS = [
      '1. ',
      '2. ',
      'a. ',
      'word. ',
      '- ',
      '* ',
      '> ',
      '- [ ] ',
      '- 1. ',
      '-    ',
      '',
    ]
    const line = (indent: number, marker: string) => `${' '.repeat(indent)}${marker}c`
    /** Levels nested deeper and deeper, a few lines further left, then lines of one kind; and again. */
    const randomLines = (): string =>
      Array.from({ length: 1 + below(2) }, () => {
        const nested = below(3) ? pick(MARKERS) : null
        const step = 2 + below(3)
        const levels = 2 + below(8)
        const after = below(2) ? '' : pick(MARKERS)
        return [
          ...Array.from({ length: levels }, (_, i) => line(i * step + 1, nested ?? pick(MARKERS))),
          ...Array.from({ length: below(3) }, () => line(1 + below(levels * step), pick(MARKERS))),
          ...Array.from({ length: below(12) }, () => line(1 + below(3), after)),
        ].join('\n')
      }).join('\n')

    let copying = 0
    for (let i = 0; i < 400; i++) {
      const rest = randomLines()
      const read = (indent: number) => {
        const markdown = `${' '.repeat(indent)}1. a\n2. b\n${rest}`
        let counted = 0
        const copied = spacesCopied(() => {
          counted = measureRereading(() => markdownToTiptapJson(markdown))
        })
        return { copied, counted }
      }
      // Both read the same lists: the first item's indent only sets how far the rest is moved.
      const near = read(60)
      const far = read(1_060)
      const copied = far.copied - near.copied
      if (copied > 0) copying++
      expect(far.counted - near.counted, rest).toBeGreaterThanOrEqual(copied)
    }
    expect(copying).toBeGreaterThan(200)
  })

  test('keeps the text and adds no spaces when lining it up costs too much', () => {
    const markdown = list(10_000, 3_000)
    const repeat = vi.spyOn(String.prototype, 'repeat')
    const doc = markdownToTiptapJson(markdown)
    const added = repeat.mock.calls.some(([count]) => count === 10_000)
    repeat.mockRestore()
    expect(added).toBe(false)
    expect(typesOf(doc)).not.toContain('orderedList')
    expect(textOf(doc).replace(/\s/g, '')).toBe(markdown.replace(/\s/g, ''))
  })

  test('a long list with its numbers aligned on the right stays far inside the limit', () => {
    const markdown = Array.from(
      { length: 2_000 },
      (_, i) => `${i + 1}`.padStart(4) + '. item'
    ).join('\n')
    const reread = measureRereading(() => markdownToTiptapJson(markdown))
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 10)
    expect(markdownToTiptapJson(markdown).content![0].content).toHaveLength(2_000)
  })
})

describe('text that goes on after a quote ending with a list', () => {
  test.each([
    ['letters', '> a. x\nc', 'x\nc'],
    ['letters and a bracket', '> A) x\nc', 'x\nc'],
    ['an empty item', '> 1. \n> b\nc', 'b\nc'],
    ['the top of a table', '> a. x | y\n| - | - |', 'x | y\n| - | - |'],
  ])('is read as part of the list: %s', (_name, markdown, text) => {
    const [quote, ...after] = markdownToTiptapJson(markdown).content!
    expect(after).toEqual([])
    expect(quote!.type).toBe('blockquote')
    expect(quote!.content!.map((node) => node.type)).toEqual(['orderedList'])
    expect(textOf(quote!)).toBe(text)
  })

  test('is read in a quote inside a quote', () => {
    const [quote] = markdownToTiptapJson('> > a. x\nc').content!
    expect(quote!.content![0]!.type).toBe('blockquote')
    expect(textOf(quote!)).toBe('x\nc')
  })

  test.each([
    '> X. a\nb\n> X. c\nd',
    '> X. a\nb\n>\n> c',
    '> X. a\n>    X. b\nc\n> d\ne',
    '> > X. a\nb\n> c',
  ])('stops at the next line of the quote, as with a number: %j', (markdown) => {
    const read = (marker: string) =>
      markdownToTiptapJson(markdown.replaceAll('X', marker)).content!.map(
        function shape(node): unknown {
          return node.text ?? [node.type, ...(node.content ?? []).map(shape)]
        }
      )
    expect(read('a')).toEqual(read('1'))
  })

  test('is counted against the budget each time', () => {
    const still: DeadlineClock = { now: () => 0 }
    const read = (quotes: number) =>
      markdownToTiptapJsonBy('> a. x\nc\n'.repeat(quotes), still).content![0]!.type
    expect(read(1_000)).toBe('blockquote')
    expect(read(4_000)).toBe('paragraph')
  })

  test('costs a checklist nothing', () => {
    const markdown = '- [ ] \n  a note under an empty task\n'.repeat(50)
    const rules = library.Tokenizer.prototype
    const stock = rules.list
    const cost = measureRereading(() => markdownToTiptapJson(markdown))
    const withStockRule = measureRereading(() => {
      rules.list = stock
      markdownToTiptapJson(markdown)
    })
    expect(cost).toBe(withStockRule)
  })

  const AFTER = [
    ['text', 'Do not ship this.'],
    ['a heading', '## Heading'],
    ['a code fence', '```\ncode\n```\n\nafter'],
    ['a link', '[docs](https://e.co)'],
    ['a quote', '> second'],
    ['a list', '- one\n- two'],
    ['a lettered list', 'a. one\nb. two'],
    ['a table', '| a | b |\n| - | - |\n| c | d |'],
  ] as const
  const MARKERS = [
    ['letters', ['a.', 'b.', 'c.', 'd.']],
    ['numbers', ['1.', '2.', '3.', '4.']],
    ['bullets', ['-', '-', '-', '-']],
    ['letters and bullets', ['a.', '-', 'b.', '-']],
  ] as const

  describe.each(MARKERS)('what follows wrapped items is kept whole: %s', (_name, markers) => {
    test.each(AFTER)('%s', (_after, after) => {
      const own = markdownToTiptapJson(after).content!
      for (const [first, rest] of [
        ['> ', '> '],
        ['> > ', '> > '],
        ['- > ', '  > '],
      ] as const) {
        for (let items = 1; items <= markers.length; items++) {
          const lines = markers
            .slice(0, items)
            .map((marker, i) => `${marker} item ${i}\nruns on ${i}`)
          const quote = first + lines.join(`\n${rest}`)
          for (const end of ['', `\n${rest.trimEnd()}`]) {
            // Whole and in place: as when each is read alone.
            const before = markdownToTiptapJson(quote + end).content!
            // Bullets after a quote in a bulleted item go on with that list: compare the text.
            const read = markdownToTiptapJson(`${quote}${end}\n\n${after}`).content!
            if (first === '- > ' && after.startsWith('- ')) {
              expect(textOf({ content: read })).toBe(textOf({ content: [...before, ...own] }))
            } else expect(read, quote + end).toEqual([...before, ...own])
          }
        }
      }
    })
  })

  test.each(['a.', '1.', '-'])(
    'text right after a line of only `>` is kept whole: %s',
    (marker) => {
      const item = `> ${marker} item\nruns on\n`
      const { content } = markdownToTiptapJson(`${item.repeat(3)}>\nDo not ship this.`)
      expect(content!.map((node) => node.type)).toEqual(['blockquote', 'paragraph'])
      expect(textOf(content![1]!)).toBe('Do not ship this.')
    }
  )

  // With two spaces or a tab after its `>`, such a line is not empty to the quote in it.
  test.each([
    ['two spaces', '>  '],
    ['a tab', '>\t'],
  ])('text after an empty line of the outer quote is not quoted: %s', (_name, empty) => {
    for (const quote of ['>> Can you ship on Friday?', '>> a. Friday\n>> b. Monday']) {
      const { content } = markdownToTiptapJson(`${quote}\n${empty}\nNo, we need another week.`)
      expect(content, quote).toEqual([
        ...markdownToTiptapJson(quote).content!,
        ...markdownToTiptapJson('No, we need another week.').content!,
      ])
    }
  })

  test('text after two such lines is not quoted when a list came first', () => {
    const { content } = markdownToTiptapJson('>  \n2. item\n>>> quoted\n>  \n>\t\nNot quoted.')
    expect(content!.map((node) => node.type)).toEqual(['blockquote', 'paragraph'])
    expect(textOf(content![1]!)).toBe('Not quoted.')
  })

  test('a line of the outer quote that opens a code block is not an empty one', () => {
    const { content } = markdownToTiptapJson('> >  a\n>```\nb')
    expect(content!.map((node) => node.type)).toEqual(['blockquote', 'blockquote', 'paragraph'])
    expect(content![1]!.content!.map((node) => node.type)).toEqual(['codeBlock'])
    expect(textOf(content![2]!)).toBe('b')
  })

  test('text after a quote read again after a list is kept', () => {
    const { content } = markdownToTiptapJson('> 1. item\nruns on\n> > ```js\nDo not ship this.')
    expect(content!.map((node) => node.type)).toEqual(['blockquote', 'paragraph'])
    expect(textOf(content![1]!)).toBe('Do not ship this.')
  })

  test('a checklist in the quote does not change where the quote ends', () => {
    const { content } = markdownToTiptapJson(
      '> - [ ] \n>   a note\n> 1. item\nruns on\n> 2. item\nruns on\n\nDo not ship this.'
    )
    expect(textOf(content!.at(-1)!)).toBe('Do not ship this.')
    expect(content).toHaveLength(2)
  })

  test('blank lines after the quote are kept as after any other', () => {
    const after = (quote: string) => markdownToTiptapJson(`${quote}\n\n\n\nafter`).content!.slice(1)
    expect(after('> 1. a\nb')).toEqual(after('> a'))
  })

  test('no letter is lost or read twice, however quotes and lists are mixed', () => {
    let seed = 1
    const below = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return Math.floor((seed / 2 ** 32) * n)
    }
    const pick = (from: readonly string[]): string => from[below(from.length)]!
    const STARTS = ['> ', '> ', '>', '> > ', '- > ', '1. > ', '  > ', '', '', '  ']
    const MARKS = ['a. ', 'b) ', '1. ', '2. ', '- ', '* ', '- [ ] ', '# ', '```', '', '']
    // Every word is in the text once. A word after a fence is its language.
    const wordsIn = (node: JSONContent): string =>
      `${node.attrs?.language ?? ''} ${node.text ?? ''}${(node.content ?? []).map(wordsIn).join('')} `
    const documents = [
      '>1. w1z\n>>```w2z\n>w3z\n> w4z\nw5z',
      ...Array.from({ length: 1_500 }, () =>
        Array.from({ length: 3 + below(10) }, (_, i) =>
          below(8) ? `${pick(STARTS)}${pick(MARKS)}w${i}z` : ''
        ).join('\n')
      ),
    ]
    for (const markdown of documents) {
      const words = wordsIn(markdownToTiptapJson(markdown)).match(/[a-z\d]*\dz/g) ?? []
      expect(words, markdown).toEqual(markdown.match(/w\d+z/g) ?? [])
    }
  })

  describe("puts the library's own rules back", () => {
    const { list, blockquote } = library.Tokenizer.prototype
    const { blockTokens } = library.Lexer.prototype
    const inPlace = () => ({
      list: library.Tokenizer.prototype.list,
      blockquote: library.Tokenizer.prototype.blockquote,
      blockTokens: library.Lexer.prototype.blockTokens,
    })
    const stock = { list, blockquote, blockTokens }
    /** Whether each is the very same function. */
    const same = (rules: ReturnType<typeof inPlace>, others: ReturnType<typeof inPlace>) =>
      Object.entries(rules).map(([name, rule]) => rule === others[name as keyof typeof others])
    const ALL = [true, true, true]
    const NONE = [false, false, false]
    const fail = () => {
      throw new Error('stopped')
    }

    test('after an error inside a parse', () => {
      let during = stock
      const parse = () => {
        during = inPlace()
        fail()
      }
      expect(() => withRereadingLimit(1_000, parse)).toThrow('stopped')
      expect(same(during, stock)).toEqual(NONE)
      expect(same(inPlace(), stock)).toEqual(ALL)
    })

    test('after a parse inside a parse, and not before', () => {
      withRereadingLimit(1_000, () => {
        const during = inPlace()
        expect(same(during, stock)).toEqual(NONE)
        withRereadingLimit(1_000, () => {})
        expect(same(inPlace(), during)).toEqual(ALL)
        expect(() => withRereadingLimit(1_000, fail)).toThrow('stopped')
        expect(same(inPlace(), during)).toEqual(ALL)
      })
      expect(same(inPlace(), stock)).toEqual(ALL)
    })
  })
})

describe('code under a numbered item', () => {
  /** The code blocks in a document, in order. */
  const codeOf = (doc: JSONContent): string[] =>
    doc.type === 'codeBlock' ? [textOf(doc)] : (doc.content ?? []).flatMap(codeOf)
  const trimmed = (code: string) => code.split('\n').map((line) => line.trim())

  test.each([
    ['', '```', '1. a', 3],
    [' in tildes', '~~~', '1. a', 3],
    [' under a bullet', '```', '1. a\n   - b', 5],
    [' under a nested item', '```', '1. a\n   1. b', 6],
    [' under an item that does not line up', '```', '   9. z\n  10. a', 6],
  ])('numbered lines in a fence%s stay in the code', (_name, fence, first, column) => {
    const code = ['run', '1. one', '', '  2. two', 'a. three']
    const block = [fence, ...code, fence].map((line) => ' '.repeat(column) + line)
    const doc = markdownToTiptapJson([first, ...block, '99. last'].join('\n'))
    expect(codeOf(doc).map(trimmed)).toEqual([code.map((line) => line.trim())])
    expect(textOf(doc.content![0].content!.at(-1)!)).toBe('last')
  })

  test('a numbered line further left than the text of the item ends an unclosed fence', () => {
    const doc = markdownToTiptapJson('1. a\n   ```\n   1. one\n2. b')
    expect(codeOf(doc).map(trimmed)).toEqual([['1. one']])
    expect(doc.content![0].content).toHaveLength(2)
  })

  test.each([
    ['a quote', '> c'],
    ['text', 'c'],
    ['a heading', '# c'],
  ])('%s that ends the list after such a fence is kept', (_name, after) => {
    const doc = markdownToTiptapJson(`1. a\n   \`\`\`\n\n   1. b\n${after}\n1. d`)
    expect(codeOf(doc).map(trimmed)).toEqual([['', '1. b']])
    expect(textOf(doc).replace(/\s/g, '')).toBe('a1.bcd')
  })

  test('a list that such a fence ends early is not read to the end of the document', () => {
    const trim = vi.spyOn(String.prototype, 'trim')
    markdownToTiptapJson('1. a\n   ```\n\n   1. b\n> c\n'.repeat(300))
    const looks = trim.mock.calls.length
    trim.mockRestore()
    expect(looks).toBeLessThan(300 * 300)
  })

  test('a character for private use in the code is kept', () => {
    const doc = markdownToTiptapJson('1. a\n   ```\n   1. \ue000\ue001\n   ```\n2. b')
    expect(codeOf(doc).map(trimmed)).toEqual([['1. \ue000\ue001']])
  })

  const CODE = 'run\n1. one\n  2. two\n- three\n    four'
  /** A list of two items, with a fenced block of `CODE` under the first at `column`. */
  const list = (first: string, column: number, fence = '```') => {
    const block = [fence, ...CODE.split('\n'), fence].map((line) => ' '.repeat(column) + line)
    return [first, ...block, '99. last'].join('\n')
  }

  test.each([
    ['at the text of the item', '1. a\n', 3],
    ['with no blank line above', '1. a', 3],
    ['under a number of two digits', '10. a\n', 4],
    ['a space deeper', '1. a\n', 4],
    ['three spaces deeper', '1. a\n', 6],
    ['under a bullet', '1. a\n   - b\n', 5],
    ['three spaces deeper than a bullet', '1. a\n   - b\n', 8],
    ['under a nested item', '1. a\n   1. b\n', 6],
  ])('is kept as it was written %s', (_name, first, column) => {
    for (const fence of ['```', '~~~']) {
      const doc = markdownToTiptapJson(list(first, column, fence))
      expect(codeOf(doc)).toEqual([CODE])
      expect(doc.content).toHaveLength(1)
      expect(doc.content![0].content).toHaveLength(2)
    }
  })

  test('a fence under a bullet, with only a blank line in it, stays under the bullet', () => {
    const doc = markdownToTiptapJson('1. a\n   - b\n      ~~~\n\n      ~~~')
    const bullet = doc.content![0].content![0].content![1].content![0]
    expect(typesOf(bullet)).toContain('codeBlock')
  })

  test('code after the item with such a bullet loses its whole indent', () => {
    const doc = markdownToTiptapJson('1. a\n  - b\n2. c\n   ~~~\n   # d\n   ~~~')
    expect(codeOf(doc)).toEqual(['# d'])
  })

  test('code in a fence left of the text of its item keeps its own indent', () => {
    const doc = markdownToTiptapJson('12. a\n\n   ~~~\n     b\n   ~~~')
    expect(codeOf(doc)).toEqual(['  b'])
  })

  test('a fence four spaces deeper than the text above it is indented code', () => {
    const doc = markdownToTiptapJson('1. a\n\n   b\n\n       ```\n       x\n       ```')
    expect(codeOf(doc)).toEqual(['```\nx\n```'])
  })

  test('numbered lines are read as items when no character is free to hide them', () => {
    const all = Array.from({ length: 0xfeff - 0xe000 }, (_, i) => String.fromCharCode(0xe000 + i))
    const markdown = `1. a ${all.join('')}\n   \`\`\`\n      1. b\n   2. c\n   \`\`\`\n2. d`
    const words = textOf(markdownToTiptapJson(markdown)).replaceAll(/\s/g, '')
    expect(words).toBe(`a${all.join('')}bcd`)
  })

  /** The words of a document, each with the first word of the list item it is right under. */
  const parents = (doc: JSONContent): Record<string, string> => {
    const found: Record<string, string> = {}
    const visit = (node: JSONContent, item: string, above: string) => {
      const own = node.type === 'listItem' ? textOf(node).trim()[0]! : item
      const outer = node.type === 'listItem' ? item : above
      for (const word of node.text?.match(/\w+/g) ?? []) found[word] = word === own ? outer : own
      for (const child of node.content ?? []) visit(child, own, outer)
    }
    visit(doc, '', '')
    return found
  }

  test.each([
    ['under a wide number', '10. a\n   - b\n     - c\n11. d', { a: '', b: 'a', c: 'b', d: '' }],
    ['two spaces in', '1. a\n  - b\n    - c\n2. d', { a: '', b: 'a', c: 'b', d: '' }],
    ['after a deeper one', '13. a\n      - b\n   - c\n     - d', { a: '', b: 'a', c: 'a', d: 'c' }],
    ['with text under it', '10. a\n   - b\n\n     c\n11. d', { a: '', b: 'a', c: 'b', d: '' }],
    [
      'with code under it',
      '10. a\n   - b\n     ```\n     c\n     ```\n11. d',
      { a: '', b: 'a', c: 'b', d: '' },
    ],
  ])('what is under a bullet left of the text of its item stays there: %s', (_name, md, under) => {
    expect(parents(markdownToTiptapJson(md))).toEqual(under)
  })

  test('code above such a bullet is still kept as it was written', () => {
    const doc = markdownToTiptapJson('1. a\n   ```\n   run\n   ```\n  - b\n    - c\n2. d')
    expect(codeOf(doc)).toEqual(['run'])
    expect(parents(doc)).toEqual({ a: '', run: 'a', b: 'a', c: 'b', d: '' })
  })

  test('text under a bullet indented with a tab stays under it', () => {
    const doc = markdownToTiptapJson('   10. a\n\t- b\n\n        c')
    const bullet = doc.content![0].content![0].content![1].content![0]
    expect(bullet.content!.map((block) => textOf(block).trim())).toEqual(['b', 'c'])
  })
})

describe("a link's title", () => {
  const rule = library.Lexer.rules.inline.gfm.link!

  /** The link marks in a document, in order. */
  function linksOf(doc: JSONContent): Array<Record<string, unknown>> {
    const marks = (node: JSONContent): Array<Record<string, unknown>> => [
      ...(node.marks ?? []).filter((mark) => mark.type === 'link').map((mark) => mark.attrs ?? {}),
      ...(node.content ?? []).flatMap(marks),
    ]
    return marks(doc)
  }

  test.each([
    ['in brackets', '(', ')'],
    ['in double quotes', '"', '"'],
    ['in single quotes', "'", "'"],
  ])(
    '%s may hold backslashes up to the limit, and is not a title past it',
    (_name, open, close) => {
      const within = 'x\\'.repeat(LINK_TITLE_ESCAPES)
      const [link] = linksOf(markdownToTiptapJson(`[a](https://e.co ${open}${within}x${close})`))
      expect(link).toMatchObject({ href: 'https://e.co', title: `${within}x` })

      const past = `[a](https://e.co ${open}${within}x\\x${close})`
      const doc = markdownToTiptapJson(past)
      expect(textOf(doc)).toBe(past)
      expect(linksOf(doc).filter((mark) => mark.title)).toEqual([])
    }
  )

  test.each([
    ['in brackets', '(', ')'],
    ['in double quotes', '"', '"'],
    ['in single quotes', "'", "'"],
  ])('%s is a title at any length', (_name, open, close) => {
    const title = 'Some words. '.repeat(10_000)
    const [link] = linksOf(markdownToTiptapJson(`[a](https://e.co ${open}${title}${close})`))
    expect(link).toMatchObject({ href: 'https://e.co', title })
  })

  test('counts title text against the budget', () => {
    const untitled = measureRereading(() => markdownToTiptapJson('[a](b c) '.repeat(100)))
    const unclosed = measureRereading(() => markdownToTiptapJson('[a](b (c '.repeat(100)))
    expect(unclosed - untitled).toBeGreaterThan(10_000)
    expect(unclosed - untitled).toBeLessThan(15_000)
    // One that closes costs what it holds, whatever follows it.
    const closed = measureRereading(() => markdownToTiptapJson('[a](b (c) d '.repeat(100)))
    expect(closed - untitled).toBeLessThan(1_000)
    // A mark after a backslash does not close it.
    const escaped = measureRereading(() => markdownToTiptapJson('[a](b (c\\) '.repeat(100)))
    expect(escaped - untitled).toBeGreaterThan(10_000)
  })

  test('title parsing stops at its limit', () => {
    const markdown = `${'[]( ('.repeat(1_600)}\n\n`.repeat(25).trimEnd()
    let tried = 0
    let doc!: JSONContent
    watchingRule(
      LINK_BY_RUNS!,
      () => tried++,
      () => (doc = markdownToTiptapJson(markdown))
    )
    expect(tried).toBeLessThan(12_000)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('text with no mark that could open a title is not read to find one', () => {
    let looked = 0
    const countLooks = (markdown: string): number => {
      looked = 0
      watchingRule(
        LINK_TITLE_OPEN!,
        () => looked++,
        () => markdownToTiptapJson(markdown)
      )
      return looked
    }
    expect(countLooks('[a]('.repeat(1_000))).toBe(0)
    expect(countLooks('[a](b) and [c](d), e. '.repeat(100))).toBe(0)
    // Past the last such mark there is nothing to look for.
    expect(countLooks(`[a](b (c) d ${'[a]('.repeat(1_000)}`)).toBe(1)
  })

  test('where a title opens is told from the link rule cut short', () => {
    expect(LINK_TITLE_OPEN).not.toBeNull()
    const opens = [
      '[a](b "',
      "[a](b '",
      '[a](b (',
      '![a](<b c>\n(',
      '[]( (',
      '[a [b] c](d\t"e',
      '[a\\]](b (',
    ]
    const others = ['[a](b)', '[a](b c', '[a] (b "', '[a](b"', 'a [b](c "', '[a](b\n\n(']
    for (const text of opens) expect(LINK_TITLE_OPEN!.test(text)).toBe(true)
    for (const text of others) expect(LINK_TITLE_OPEN!.test(text)).toBe(false)
  })

  test('bounds the input to the title rule', () => {
    const markdown = '[a](b ('.repeat(5_000)
    let whole = 0
    let longest = 0
    let doc!: JSONContent
    const exec = RegExp.prototype.exec
    RegExp.prototype.exec = function (this: RegExp, text: string) {
      // The parser's own rule, as the engine runs it: a title is read to the end of the text.
      if (this.source === rule.source && text.startsWith('[a]')) whole++
      if (this === LINK_BY_RUNS && text.startsWith('[a]')) {
        longest = Math.max(longest, text.length)
      }
      return exec.call(this, text)
    }
    try {
      doc = markdownToTiptapJson(markdown)
    } finally {
      RegExp.prototype.exec = exec
    }
    expect(whole).toBe(0)
    expect(longest).toBe(markdown.length)
    expect(textOf(doc)).toBe(markdown)
  })

  test('a long address is still a link, and a long image address an image', () => {
    const address = `https://e.co/${'x'.repeat(100_000)}`
    expect(linksOf(markdownToTiptapJson(`[a](${address})`))).toMatchObject([{ href: address }])
    expect(
      linksOf(markdownToTiptapJson(`[a](${address} "A title")`)).map((link) => link.title)
    ).toEqual(['A title'])
    const image = `data:image/png;base64,${'A'.repeat(100_000)}`
    expect(JSON.stringify(markdownToTiptapJson(`![b](${image})`))).toContain(image)
  })

  test('the rule reading a title in runs finds what the rule reading it in characters does', () => {
    expect(LINK_BY_RUNS).not.toBeNull()
    expect(LINK_BY_RUNS!.source).not.toBe(rule.source)
    const PIECES = [
      '[a]',
      '[',
      ']',
      '(',
      ')',
      '](',
      '[a](b',
      '[a](<b c>',
      ' ',
      '  ',
      '\n',
      '\t',
      '"',
      "'",
      '\\',
      '\\)',
      '\\"',
      "\\'",
      'x',
      'b c',
      '`',
      '!',
      '<',
      '>',
      '[a](b "c")',
      "[a](b 'c')",
      '[a](b (c))',
    ]
    let state = 7
    const next = (): number => {
      state = (Math.imul(state, 1103515245) + 12345) | 0
      return (state >>> 8) / 0x1000000
    }
    let links = 0
    let titles = 0
    for (let i = 0; i < 40_000; i++) {
      let text = next() < 0.8 ? '[a](b ' + ['(', '"', "'", ''][Math.floor(next() * 4)] : ''
      for (let pieces = Math.floor(next() * 10); pieces > 0; pieces--) {
        text += PIECES[Math.floor(next() * PIECES.length)]
      }
      const theirs = rule.exec(text)
      const ours = LINK_BY_RUNS!.exec(text)
      if (theirs) links++
      if (theirs?.[3]) titles++
      if (JSON.stringify(theirs) !== JSON.stringify(ours) || theirs?.index !== ours?.index) {
        throw new Error(`links differ: ${JSON.stringify(text)}`)
      }
    }
    expect(links).toBeGreaterThan(2_000)
    expect(titles).toBeGreaterThan(500)
  })
})

/** Every character the engine calls a space but for the space, the tab and the line end, which the parser calls one too. */
const OTHER_SPACES: Array<[string, string]> = [
  ['a no-break space', '\u00a0'],
  ['a vertical tab', '\u000b'],
  ['a form feed', '\u000c'],
  ['an ogham space', '\u1680'],
  ['an en quad', '\u2000'],
  ['an em quad', '\u2001'],
  ['an en space', '\u2002'],
  ['an em space', '\u2003'],
  ['a third of an em', '\u2004'],
  ['a quarter of an em', '\u2005'],
  ['a sixth of an em', '\u2006'],
  ['a figure space', '\u2007'],
  ['a punctuation space', '\u2008'],
  ['a thin space', '\u2009'],
  ['a hair space', '\u200a'],
  ['a line separator', '\u2028'],
  ['a paragraph separator', '\u2029'],
  ['a narrow no-break space', '\u202f'],
  ['a mathematical space', '\u205f'],
  ['a wide space', '\u3000'],
  ['a byte order mark', '\ufeff'],
]

describe('lines of spaces the parser reads as text', () => {
  /**
   * What is read to find a task list while `markdown` is parsed: the lines
   * `trim` is called on, and the characters handed to `match` with a rule
   * that starts at a task item's bullet, as the stock `start` does.
   */
  function taskListReads(markdown: string): { doc: JSONContent; looks: number; matched: number } {
    const trim = String.prototype.trim
    const match = String.prototype.match
    let looks = 0
    let matched = 0
    String.prototype.trim = function (this: string) {
      looks++
      return trim.call(this)
    }
    String.prototype.match = function (this: string, rule: unknown) {
      if (rule instanceof RegExp && rule.source.startsWith('^\\s*[-+*]\\s+\\[')) {
        matched += this.length
      }
      return match.call(this, rule as RegExp)
    } as typeof match
    try {
      return { doc: markdownToTiptapJson(markdown), looks, matched }
    } finally {
      String.prototype.trim = trim
      String.prototype.match = match
    }
  }

  test('the class is every space but the three the parser knows', () => {
    const all = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code))
    const others = all.filter((char) => /\s/.test(char) && !/[ \t\n\r]/.test(char))
    expect(OTHER_SPACES.map(([, space]) => space).sort()).toEqual(others.sort())
  })

  test.each(OTHER_SPACES)(
    'preserves paragraphs and bounds task list checks for %s',
    (_name, space) => {
      const markdown = `a\n\n${`${space}\n\n`.repeat(1_500)}a`
      const { doc, looks, matched } = taskListReads(markdown)

      expect(looks).toBeLessThan(20 * 1_500)
      expect(matched).toBeLessThan(20 * markdown.length)
      expect(typesOf(doc).every((type) => type === 'paragraph')).toBe(true)
      expect(doc.content!.length).toBeGreaterThanOrEqual(1_500)
      expect(textOf(doc).replace(/\s/g, '')).toBe('aa')
    }
  )

  test.each([
    ['in a list item', '- a\n\n', '  \u00a0\n\n', '  a'],
    ['in a numbered item', '1. a\n\n', '   \u00a0\n\n', '   a'],
    ['in a quote', '> a\n>\n', '> \u00a0\n>\n', '> a'],
    ['in a quote in a list item', '- > a\n  >\n', '  > \u00a0\n  >\n', '  > a'],
    ['with no blank line between', 'a\n', '\u00a0\n', 'a'],
    ['three to a line', 'a\n\n', '\u00a0\u00a0\u00a0\n\n', 'a'],
    ['before a task item', 'a\n\n', '\u00a0\n\n', '- [ ] a'],
  ])('bounds whitespace checks %s', (_name, first, unit, last) => {
    const markdown = first + unit.repeat(1_500) + last
    const { doc, looks, matched } = taskListReads(markdown)

    expect(looks).toBeLessThan(20 * 1_500)
    expect(matched).toBeLessThan(20 * markdown.length)
    expect(textOf(doc).replace(/[\s>-]|\[ \]|\d\./g, '')).toBe('aa')
  })

  test('blank lines before a task list are still part of it, and leave no empty paragraph', () => {
    const list = {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: false },
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }],
        },
      ],
    }
    const a = { type: 'paragraph', content: [{ type: 'text', text: 'a' }] }
    expect(markdownToTiptapJson('a\n\n\n\n- [ ] x').content).toEqual([a, list])
    expect(markdownToTiptapJson('a\n \n\t\n   \n- [ ] x').content).toEqual([a, list])
    expect(markdownToTiptapJson('a\n- [ ] x').content).toEqual([a, list])
    expect(markdownToTiptapJson('\n\n\n- [ ] x').content).toEqual([list])
    expect(markdownToTiptapJson('- [ ] x').content).toEqual([list])
  })

  test('a line of a no-break space before a task list is the text it is before any other list', () => {
    for (const [task, bullet] of [
      ['\u00a0\n- [ ] x', '\u00a0\n- x'],
      ['a\n\n\u00a0\n\n- [ ] x', 'a\n\n\u00a0\n\n- x'],
      ['a\n\u00a0\n- [ ] x', 'a\n\u00a0\n- x'],
    ] as const) {
      const before = (markdown: string) => {
        const content = markdownToTiptapJson(markdown).content!
        return { list: content.at(-1)!.type, before: content.slice(0, -1) }
      }
      expect(before(task).list).toBe('taskList')
      expect(before(bullet).list).toBe('bulletList')
      expect(before(task).before).toEqual(before(bullet).before)
    }
  })

  test('inside a task item such a line is still blank, as the stock tokenizer reads it', () => {
    const doc = markdownToTiptapJson('- [ ] x\n\u00a0\n  y\n- [ ] z')
    expect(typesOf(doc)).toEqual(['taskList'])
    expect(doc.content![0]!.content).toHaveLength(2)
    expect(textOf(doc).replace(/\s/g, '')).toBe('xyz')
  })
})

describe('inline tag limits', () => {
  test.each([
    ['processing instructions', 'a ', '<?'],
    ['comments', 'a ', '<!--'],
    ['declarations', 'a ', '<!A '],
    ['processing instructions in a heading', '# ', '<?'],
    ['processing instructions in a quote', '> a ', '<?'],
    ['processing instructions in a list item', '- a ', '<?'],
    ['processing instructions in a table', '|a|\n|-|\n|', '<?'],
    ['processing instructions, a line each', 'a\n', '<?\n'],
  ])('parsing %s stops at its limit', (_name, first, opener) => {
    const markdown = first + opener.repeat(Math.floor(40_000 / opener.length))

    expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeGreaterThan(
      rereadingLimit(markdown.length)
    )
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
  })

  test('tags that close, and a few that do not, are read as before', () => {
    const markdown = '# Notes\n\nSee <?php echo 1 ?> and <!-- a note --> and <!DOCTYPE html> here.'
    const doc = markdownToTiptapJson(markdown)
    expect(typesOf(doc)).toEqual(['heading', 'paragraph'])
    expect(textOf(doc)).toContain('See ')
    expect(textOf(doc)).toContain(' here.')

    const open = '# Notes\n\n' + 'Less than <? or <!-- or <!A is text. '.repeat(200)
    let unclosed!: JSONContent
    const reread = measureRereading(() => (unclosed = markdownToTiptapJson(open)))
    expect(typesOf(unclosed)).toEqual(['heading', 'paragraph'])
    expect(textOf(unclosed).trimEnd()).toBe(open.replace('# ', '').replace('\n\n', '').trimEnd())
    expect(reread).toBeLessThan(rereadingLimit(open.length) / 4)
  })
})

describe('blank lines inside a task list', () => {
  /** Lines copied with `slice` while `markdown` is parsed: the stock tokenizer copies the lines left in the list at each blank line. */
  function linesCopied(markdown: string): { doc: JSONContent; copied: number } {
    const slice = Array.prototype.slice
    let copied = 0
    Array.prototype.slice = function (this: unknown[], ...args: number[]) {
      const from = args[0] ?? 0
      if (args.length === 1 && from > 0) copied += Math.max(0, this.length - from)
      return slice.apply(this, args as [number])
    } as typeof slice
    try {
      return { doc: markdownToTiptapJson(markdown), copied }
    } finally {
      Array.prototype.slice = slice
    }
  }

  test.each([
    ['one item, lines of text two blank lines apart', '- [ ] a\n', '\n\n  b\n', 12_000],
    ['one item, lines of text a blank line apart', '- [ ] a\n', '\n  b\n', 16_000],
    ['many items, each with two lines of text', '', '- [ ] a\n\n  b\n\n  c\n', 8_000],
    ['many items, each with a line two blank lines under it', '', '- [ ] a\n\n\n  b\n', 10_000],
    [
      'items thirty deep, then lines of text two blank lines apart',
      Array.from({ length: 30 }, (_, depth) => `${' '.repeat(depth * 2)}- [ ] a\n`).join(''),
      `\n\n${' '.repeat(62)}b\n`,
      3_000,
    ],
    ['an item in a list item', '- a\n  - [ ] a\n', '\n\n    b\n', 12_000],
  ])('%s stay within the line copy limit', (_name, first, unit, count) => {
    const markdown = first + unit.repeat(count)
    const { doc, copied } = linesCopied(markdown)

    expect(copied).toBeLessThan(2_000_000)
    expect(doc).toEqual(markdownAsPlainDoc(markdown))
  })

  test('a task list of items with text under them is read as before', () => {
    const markdown = '- [ ] an item\n\n  Text under it.\n\n  More text under it.\n'.repeat(150)
    let doc!: JSONContent
    const reread = measureRereading(() => (doc = markdownToTiptapJson(markdown)))

    expect(typesOf(doc)).toEqual(['taskList'])
    expect(doc.content![0]!.content).toHaveLength(150)
    expect(doc.content![0]!.content![0]!.content!.map((node) => node.type)).toEqual([
      'paragraph',
      'paragraph',
      'paragraph',
    ])
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 10)
  })

  test.each([
    [
      'a nested checklist with a note under the deepest item',
      '- [ ] Launch\n  - [ ] Website\n    - [x] Copy\n\n      Signed off by marketing on Monday.\n',
    ],
    [
      'a checklist with two notes under each item',
      '- [ ] Review the onboarding copy for the new plan\n\n  Check the wording against the pricing page first.\n\n  Then ask the design team for a second look.\n\n',
    ],
    [
      'short tasks with a short note under each',
      '- [ ] Fix login bug\n\n  Needs a repro first.\n\n',
    ],
  ])('%s, as long as a writer may send, is still a task list', (_name, unit) => {
    const markdown = unit
      .repeat(Math.ceil(MAX_MARKDOWN_LENGTH / unit.length))
      .slice(0, MAX_MARKDOWN_LENGTH)
    const doc = markdownToTiptapJsonBy(markdown, NO_DEADLINE)
    // A measurement is not stopped at the limit: how near the parse above came to it.
    const reread = measureRereading(() => markdownToTiptapJsonBy(markdown, NO_DEADLINE))

    expect(new Set(typesOf(doc))).toEqual(new Set(['taskList']))
    // With room to spare: half as long again is read too.
    expect(reread).toBeLessThan(rereadingLimit(markdown.length) / 2)
  })

  test('nested task lists with blank lines in them are read as before', () => {
    const markdown = '- [ ] one\n\n  - [ ] two\n\n    - [x] three\n\n      text\n\n'.repeat(40)
    const doc = markdownToTiptapJson(markdown)
    expect(typesOf(doc).filter((type) => type === 'taskList')).toHaveLength(40)
    expect(textOf(doc)).toBe('onetwothreetext'.repeat(40))
  })
})
