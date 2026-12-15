/**
 * The deadline on one parse of markdown, and on one write of a document as
 * markdown. Every test here tells the time by a clock of its own, so none
 * depends on how fast or how busy the machine is.
 */
import { afterEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import {
  WRITE_DEADLINE_MS,
  deadlineMs,
  markdownToTiptapJson,
  markdownToTiptapJsonBy,
  projectContentJsonToMarkdown,
} from '../markdown-tiptap'
import { markdownAsPlainDoc } from '../markdown-budget'
import {
  DEADLINE_MS,
  DeadlineError,
  RereadingLimitError,
  countManagerReading,
  measureRereading,
  withRereadingLimit,
  type Deadline,
  type DeadlineClock,
} from '../markdown-tokenizers'
import { MAX_MARKDOWN_LENGTH, MAX_PARSED_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'
import { failOnParserFault, logged } from './markdown-fault-log'

type ExtensionFunction = (this: unknown, ...args: unknown[]) => unknown

/** The parser library the manager uses: one for the whole process. */
const library = new MarkdownManager({ extensions: [] }).instance as unknown as {
  defaults: {
    extensions: Record<'block' | 'inline' | 'startBlock' | 'startInline', ExtensionFunction[]>
  }
  Lexer: {
    rules: { block: { gfm: Record<string, RegExp> }; inline: { gfm: Record<string, RegExp> } }
    prototype: { lex: (this: unknown, src: string) => unknown }
  }
}

/** The two methods a manager turns the parser's tokens into a document with. */
interface TokenReader {
  parseTokens(tokens: unknown[], emptyParagraphs?: boolean): unknown[]
  parseInlineTokens(tokens: unknown[]): unknown[]
}

/** A clock that is `step` milliseconds later each time it is read, on both of its faces. */
function steppingClock(step: number): DeadlineClock & { reads: number } {
  const clock = {
    reads: 0,
    now: () => ++clock.reads * step,
    cpu: () => clock.reads * step,
  }
  return clock
}

/** A deadline that has passed by the first check after the start. */
function late(): Deadline {
  let reads = 0
  return { ms: DEADLINE_MS, clock: { now: () => (reads++ === 0 ? 0 : 10 * DEADLINE_MS) } }
}

function typesOf(doc: JSONContent): string[] {
  return (doc.content ?? []).map((node) => node.type ?? '')
}

const WRITING = [
  '# Release notes\n\n',
  'Some *emphasis*, some **strong** text and a [link](https://e.co).\n\n',
  '- one\n- two\n\n',
  '- [ ] a task\n\n',
  '1. first\n2. second\n\n',
  '> A quote\n\n',
  '| a | b |\n|---|---|\n| c | <u>d</u> |\n\n',
].join('')

// Markdown kept as plain text because something threw that should not have
// is logged as a fault: a document stopped at its deadline never is.
failOnParserFault()

afterEach(() => {
  vi.restoreAllMocks()
  expect(logged.error).not.toHaveBeenCalled()
})

describe('how long a parse may take', () => {
  test('is the same up to the longest markdown a writer may send, and twice that at the longest the parser reads', () => {
    expect(deadlineMs(0)).toBe(DEADLINE_MS)
    expect(deadlineMs(5_000)).toBe(DEADLINE_MS)
    expect(deadlineMs(MAX_MARKDOWN_LENGTH)).toBe(DEADLINE_MS)
    expect(deadlineMs(MAX_PARSED_MARKDOWN_LENGTH)).toBe(2 * DEADLINE_MS)
    expect(WRITE_DEADLINE_MS).toBe(4 * DEADLINE_MS)
  })
})

describe('a parse that passes its deadline', () => {
  test('is stopped, and the markdown is kept as plain text', () => {
    // Each look at the clock is a millisecond, so the deadline is a count of looks.
    const markdown = WRITING.repeat(40)
    const clock = steppingClock(1)

    const doc = markdownToTiptapJsonBy(markdown, clock)

    expect(doc).toEqual(markdownAsPlainDoc(markdown))
    // Stopped at the deadline: a look or two past it, and the processor clock read once.
    expect(clock.reads).toBeGreaterThan(DEADLINE_MS)
    expect(clock.reads).toBeLessThan(DEADLINE_MS + 10)
  })

  test('is logged with its length and never its text', () => {
    const markdown = WRITING.repeat(40)

    markdownToTiptapJsonBy(markdown, steppingClock(1))

    expect(logged.warn).toHaveBeenCalledTimes(1)
    const [fields, message] = logged.warn.mock.calls[0] as [Record<string, unknown>, string]
    expect(fields).toEqual({ markdown_length: markdown.length, deadline_ms: DEADLINE_MS })
    expect(JSON.stringify([fields, message])).not.toContain('Release')
  })

  test('the same markdown inside its deadline is parsed, and nothing is logged', () => {
    const markdown = WRITING.repeat(40)
    // A thousandth of a millisecond a look: the parse is over long before the deadline.
    const doc = markdownToTiptapJsonBy(markdown, steppingClock(0.001))

    expect(typesOf(doc).slice(0, 4)).toEqual(['heading', 'paragraph', 'bulletList', 'taskList'])
    expect(logged.warn).not.toHaveBeenCalled()
  })

  test('markdown longer than a writer may send has longer in proportion', () => {
    const unit = 'Some words on a line of text, and some more of them after.\n\n'
    const markdown = unit.repeat(Math.ceil((MAX_MARKDOWN_LENGTH * 1.5) / unit.length))
    const clock = steppingClock(1)

    markdownToTiptapJsonBy(markdown, clock)

    const allowed = deadlineMs(markdown.length)
    expect(allowed).toBeGreaterThan(1.4 * DEADLINE_MS)
    expect(clock.reads).toBeGreaterThan(allowed)
    expect(clock.reads).toBeLessThan(allowed + 10)
    expect(logged.warn.mock.calls[0]?.[0]).toEqual({
      markdown_length: markdown.length,
      deadline_ms: allowed,
    })
  })

  test('time spent waiting for the processor does not count', () => {
    // The clock on the wall is past the deadline at every look. The processor's says a millisecond was used.
    let wall = 0
    const clock: DeadlineClock = { now: () => (wall += 10 * DEADLINE_MS), cpu: () => 1 }

    const doc = markdownToTiptapJsonBy(WRITING, clock)

    expect(typesOf(doc)).toContain('heading')
    expect(logged.warn).not.toHaveBeenCalled()
  })

  test('the processor clock is read only when the time is up, and then not until what was left could have been used', () => {
    let wall = 0
    let cpuReads = 0
    const clock: DeadlineClock = {
      // A millisecond a look.
      now: () => ++wall,
      // Half of the time that passed was this parse's.
      cpu: () => (cpuReads++, wall / 2),
    }

    const doc = markdownToTiptapJsonBy(WRITING.repeat(40), clock)

    // Read at the start, and when the time was first up, at half the
    // deadline used. Then each time half of what was left then could have
    // been used: a dozen reads, where the clock on the wall was read 2,000 times.
    expect(doc).toEqual(markdownAsPlainDoc(WRITING.repeat(40)))
    expect(cpuReads).toBeGreaterThanOrEqual(3)
    expect(cpuReads).toBeLessThan(16)
    expect(wall).toBeGreaterThan(2 * DEADLINE_MS)
    expect(wall).toBeLessThan(2 * DEADLINE_MS + 10)
  })

  test('where the runtime has no processor clock, the time alone decides', () => {
    let wall = 0
    const clock: DeadlineClock = { now: () => ++wall }

    const doc = markdownToTiptapJsonBy(WRITING.repeat(40), clock)

    expect(doc).toEqual(markdownAsPlainDoc(WRITING.repeat(40)))
    expect(wall).toBeLessThan(DEADLINE_MS + 10)
  })

  test("the runtime's own clocks are the ones every caller goes by", () => {
    // Both of the runtime's clocks say two seconds pass between looks.
    let at = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (at += 2 * DEADLINE_MS))
    const micro = () => ({ user: at * 1_000, system: 0 })
    vi.spyOn(process, 'cpuUsage').mockImplementation(micro as never)
    if (typeof process.threadCpuUsage === 'function') {
      vi.spyOn(process, 'threadCpuUsage').mockImplementation(micro as never)
    }

    const doc = markdownToTiptapJson(WRITING)

    expect(doc).toEqual(markdownAsPlainDoc(WRITING))
    expect(logged.warn).toHaveBeenCalledTimes(1)
  })
})

describe('where the deadline is checked', () => {
  /** Run `call` inside a parse whose deadline has passed. */
  const pastDeadline = (call: () => unknown) => () => withRereadingLimit(Infinity, call, late())

  test.each(['block', 'inline', 'startBlock', 'startInline'] as const)(
    'at every %s function the parser holds for an extension, the stock ones too',
    (kind) => {
      // Importing the conversion registered the extensions it parses with.
      const held = library.defaults.extensions[kind]
      // Ordered lists, task lists and tables are read as blocks, and underlines as text.
      expect(held.length).toBeGreaterThanOrEqual(kind === 'block' || kind === 'startBlock' ? 3 : 1)

      const before = [...held]
      for (let at = 0; at < held.length; at++) {
        // Read from the list inside the parse: that is where the parser reads it.
        expect(pastDeadline(() => held[at]!.call({}, 'a', []))).toThrow(DeadlineError)
      }
      // And the parser's lists are left as they were found.
      expect(held).toEqual(before)
      for (const extension of held) expect(() => extension.call({}, 'a', [])).not.toThrow()
    }
  )

  test.each([
    ['block', 'paragraph'],
    ['block', 'blockquote'],
    ['block', 'table'],
    ['block', 'html'],
    ['block', 'lheading'],
    ['inline', 'link'],
    ['inline', 'tag'],
    ['inline', 'text'],
    ['inline', '_backpedal'],
    ['inline', 'emStrongRDelimAst'],
    ['inline', 'emStrongRDelimUnd'],
    ['inline', 'delRDelim'],
    ['inline', 'reflinkSearch'],
    ['inline', 'anyPunctuation'],
    ['inline', 'blockSkip'],
  ] as const)('at every try of a rule that is counted: %s %s', (level, name) => {
    const rule = library.Lexer.rules[level].gfm[name]!
    expect(pastDeadline(() => rule.exec('a'))).toThrow(DeadlineError)
    expect(() => rule.exec('a')).not.toThrow()
  })

  test.each([
    ['the blocks of a document', (reader: TokenReader) => reader.parseTokens([], true)],
    ['the blocks inside another', (reader: TokenReader) => reader.parseTokens([])],
    ['a run of text', (reader: TokenReader) => reader.parseInlineTokens([])],
  ])(
    'where the manager makes a document of %s, though there is nothing there to count',
    (_name, read) => {
      const manager = new MarkdownManager({ extensions: [] })
      countManagerReading(manager)
      const reader = manager as unknown as TokenReader

      expect(pastDeadline(() => read(reader))).toThrow(DeadlineError)
      expect(read(reader)).toEqual([])
    }
  )

  describe('once the parser has split the markdown into tokens', () => {
    /**
     * A clock by which the deadline passes at the `nth` look after the
     * parser's rules are done with the markdown: every look before that is
     * inside the deadline. From there only the manager is left to run.
     */
    function lateAfterLexing(nth: number): DeadlineClock {
      let looksSince = -1
      const lex = library.Lexer.prototype.lex
      vi.spyOn(library.Lexer.prototype, 'lex').mockImplementation(function (this: unknown, src) {
        const tokens = lex.call(this, src)
        looksSince = 0
        return tokens
      })
      return {
        now: () => (looksSince >= 0 && ++looksSince >= nth ? 10 * DEADLINE_MS : 0),
      }
    }

    test.each([
      ['writing of every kind', WRITING],
      // No text in it: the blocks of the document are all the manager reads.
      ['a rule alone', '---'],
      ['a fence alone', '```\na\n```'],
    ])('the manager is stopped at its first step: %s', (_name, markdown) => {
      const doc = markdownToTiptapJsonBy(markdown, lateAfterLexing(1))

      expect(doc).toEqual(markdownAsPlainDoc(markdown))
      expect(logged.warn).toHaveBeenCalledTimes(1)
    })

    test.each([
      ['emphasis', '*a*'],
      ['text in a list item', '- *a*'],
      ['text in a table', '| *a* |\n|---|\n| b |'],
    ])('and at a run of text after it: %s', (_name, markdown) => {
      // The document's blocks are looked at inside the deadline, and the text in them after it.
      const doc = markdownToTiptapJsonBy(markdown, lateAfterLexing(2))

      expect(doc).toEqual(markdownAsPlainDoc(markdown))
      expect(logged.warn).toHaveBeenCalledTimes(1)
    })

    test('inside the deadline the same markdown is parsed', () => {
      for (const markdown of [WRITING, '---', '```\na\n```', '*a*', '- *a*']) {
        const doc = markdownToTiptapJsonBy(markdown, lateAfterLexing(Infinity))
        expect(doc).not.toEqual(markdownAsPlainDoc(markdown))
        vi.restoreAllMocks()
      }
      expect(logged.warn).not.toHaveBeenCalled()
    })
  })

  test('checks the deadline across blocks', () => {
    // A millisecond a look, and a few looks for each paragraph: its
    // tokenizers, where each could start, its rule and its text.
    const markdown = 'a\n\n'.repeat(400)
    const clock = steppingClock(1)

    expect(markdownToTiptapJsonBy(markdown, clock)).toEqual(markdownAsPlainDoc(markdown))
    expect(clock.reads).toBeLessThan(DEADLINE_MS + 10)
  })

  test('once passed, it stops the parse again at every check after, whatever the clock says then', () => {
    let wall = 0
    const clock: DeadlineClock = { now: () => wall }
    const rule = library.Lexer.rules.block.gfm.paragraph!
    const caught: unknown[] = []

    withRereadingLimit(
      Infinity,
      () => {
        rule.exec('a')
        wall = 10 * DEADLINE_MS
        for (let i = 0; i < 3; i++) {
          try {
            rule.exec('a')
          } catch (error) {
            caught.push(error)
          }
          // The clock goes back to the start: code that caught the error is not let carry on.
          wall = 0
        }
      },
      { ms: DEADLINE_MS, clock }
    )

    expect(caught).toHaveLength(3)
    for (const error of caught) expect(error).toBeInstanceOf(DeadlineError)
  })

  test('it is a limit like the other: what catches one catches both', () => {
    expect(new DeadlineError()).toBeInstanceOf(RereadingLimitError)
    expect(new RereadingLimitError()).not.toBeInstanceOf(DeadlineError)
  })

  test('a measurement has no deadline, and neither has a parse inside one', () => {
    const rule = library.Lexer.rules.block.gfm.paragraph!
    let reread = -1
    expect(() => {
      reread = measureRereading(() => withRereadingLimit(Infinity, () => rule.exec('a'), late()))
    }).not.toThrow()
    expect(reread).toBe(0)
  })
})

describe('a write that passes its deadline', () => {
  const doc = (): JSONContent => markdownToTiptapJson(WRITING.repeat(100))

  test('is stopped, logged, and the document keeps the markdown it came with', () => {
    const clock = steppingClock(1)

    const written = projectContentJsonToMarkdown(doc(), 'the markdown it came with', '', clock)

    expect(written).toBe('the markdown it came with')
    expect(clock.reads).toBeGreaterThan(WRITE_DEADLINE_MS)
    expect(clock.reads).toBeLessThan(WRITE_DEADLINE_MS + 10)
    expect(logged.warn).toHaveBeenCalledTimes(1)
    expect(logged.warn.mock.calls[0]?.[0]).toEqual({ deadline_ms: WRITE_DEADLINE_MS })
  })

  test('with no markdown to keep, it keeps its text', () => {
    const written = projectContentJsonToMarkdown(doc(), '', '', steppingClock(1))

    expect(written.startsWith('Release notes\n')).toBe(true)
    expect(written).not.toContain('#')
  })

  test('the same document inside its deadline is written as markdown, and nothing is logged', () => {
    const written = projectContentJsonToMarkdown(doc(), 'kept', '', steppingClock(0.001))

    expect(written.startsWith('# Release notes\n')).toBe(true)
    expect(logged.warn).not.toHaveBeenCalled()
  })

  test('is checked at every node the manager writes', () => {
    let checks = 0
    const clock: DeadlineClock = { now: () => (checks++, 0) }

    const written = projectContentJsonToMarkdown(markdownToTiptapJson('a\n\nb\n\nc'), '', '', clock)

    expect(written).toBe('a\n\nb\n\nc')
    // Once at the start, then the document, its three paragraphs and their three texts.
    expect(checks).toBe(8)
  })
})
