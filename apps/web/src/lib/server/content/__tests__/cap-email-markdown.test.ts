/**
 * The bound on how many lines of an incoming message are parsed into the rich
 * document.
 *
 * A body within the limit converts exactly as it would without one. A body
 * with more lines keeps its start and loses the rest, a fenced code block is
 * kept whole, one log line records the sizes, and the time a conversion takes
 * follows the limit rather than the number of lines in the message.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

type LogLine = { level: string; fields: Record<string, unknown>; msg: string }
const logLines: LogLine[] = []

vi.mock('@/lib/server/logger', () => {
  const record =
    (level: string) =>
    (first?: unknown, second?: unknown): void => {
      logLines.push({
        level,
        fields: typeof first === 'object' && first !== null ? { ...first } : {},
        msg: typeof first === 'string' ? first : typeof second === 'string' ? second : '',
      })
    }
  const makeLogger = (): Record<string, unknown> => ({
    trace: record('trace'),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    fatal: record('fatal'),
    child: () => makeLogger(),
  })
  return { logger: makeLogger(), createLogger: () => makeLogger() }
})

// The real parser, with what it was handed kept for inspection.
const parsedMarkdown: string[] = []

vi.mock('@/lib/server/markdown-tiptap', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/server/markdown-tiptap')>()
  return {
    ...real,
    markdownToTiptapJson: (markdown: string) => {
      parsedMarkdown.push(markdown)
      return real.markdownToTiptapJson(markdown)
    },
  }
})

import { capEmailMarkdown, MAX_INBOUND_MARKDOWN_LINES } from '../cap-email-markdown'
import { emailHtmlToContent } from '../email-html-to-content'
import { markdownToTiptapJson, tiptapJsonToText } from '@/lib/server/markdown-tiptap'

const FIRST = 'FIRST-LINE-MARKER'
const LAST = 'LAST-LINE-MARKER'

/** `count` one-line paragraphs: the first and last carry a marker. */
function paragraphs(count: number): string {
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const label = i === 0 ? FIRST : i === count - 1 ? LAST : `line ${i}`
    out.push(`<p>${label}</p>`)
  }
  return out.join('\n')
}

const limitLines = () => logLines.filter((line) => 'markdownLines' in line.fields)

beforeEach(() => {
  logLines.length = 0
  parsedMarkdown.length = 0
})

describe('capEmailMarkdown', () => {
  it('allows 2,500 lines', () => {
    expect(MAX_INBOUND_MARKDOWN_LINES).toBe(2500)
  })

  it('returns markdown within the limit as the same string', () => {
    const markdown = 'one\n\ntwo  \nthree\n\n- four\n- five\n'
    expect(capEmailMarkdown(markdown, 5)).toEqual({ markdown, lines: 5, truncated: false })
    expect(capEmailMarkdown('', 5)).toEqual({ markdown: '', lines: 0, truncated: false })
  })

  it('keeps the first lines and cuts at the start of the next one', () => {
    const markdown = 'one\n\ntwo\n\nthree\n\nfour\n'
    expect(capEmailMarkdown(markdown, 2)).toEqual({
      markdown: 'one\n\ntwo\n\n',
      lines: 4,
      truncated: true,
    })
  })

  it('does not count blank lines', () => {
    const markdown = 'one\n\n \t\n\r\n\ntwo\n\n\n\nthree'
    expect(capEmailMarkdown(markdown, 3).truncated).toBe(false)
    expect(capEmailMarkdown(markdown, 2).markdown).toBe('one\n\n \t\n\r\n\ntwo\n\n\n\n')
  })

  it('counts every line of a list, a quote and a line-broken block', () => {
    expect(capEmailMarkdown('- a\n- b\n- c\n', 2).markdown).toBe('- a\n- b\n')
    expect(capEmailMarkdown('> a\n> b\n> c\n', 2).markdown).toBe('> a\n> b\n')
    expect(capEmailMarkdown('a  \nb  \nc  \n', 2).markdown).toBe('a  \nb  \n')
  })

  it('counts a fenced code block as one line, whatever its length', () => {
    const code = Array.from({ length: 50 }, (_, i) => `row ${i}`).join('\n')
    const markdown = `before\n\n\`\`\`\n${code}\n\`\`\`\n\nafter\n\nlast\n`
    expect(capEmailMarkdown(markdown, 3)).toEqual({
      markdown: `before\n\n\`\`\`\n${code}\n\`\`\`\n\nafter\n\n`,
      lines: 4,
      truncated: true,
    })
  })

  it('counts lines again once a fence is closed', () => {
    const markdown = '```\ncode\n```\none\n\ntwo\n\nthree\n'
    expect(capEmailMarkdown(markdown, 2).markdown).toBe('```\ncode\n```\none\n\n')
  })

  it('closes a fence only on a matching line', () => {
    // A shorter run, a run of the other character and a run with text after
    // it are all still code, so the lines after them stay uncounted.
    const markdown = '````\n```\n~~~~\n```` not a close\na\nb\nc\n````\nafter\n'
    expect(capEmailMarkdown(markdown, 2)).toEqual({ markdown, lines: 2, truncated: false })
  })

  it('does not take a backtick line with a later backtick for a fence', () => {
    const markdown = '```a`b\none\ntwo\nthree\n'
    expect(capEmailMarkdown(markdown, 2).markdown).toBe('```a`b\none\n')
  })

  it('agrees with the parser about where a fence ends', () => {
    // The uncounted lines are exactly the ones the parser reads as code.
    const markdown = '~~~\ncode one\n```\ncode two\n~~~\n\nparagraph\n'
    const doc = markdownToTiptapJson(markdown)
    expect(doc.content?.map((node) => node.type)).toEqual(['codeBlock', 'paragraph'])
    expect(capEmailMarkdown(markdown, 10).lines).toBe(2)
  })
})

describe('emailHtmlToContent with the line limit', () => {
  it('converts a body within the limit as it would without one', () => {
    const html = paragraphs(200)
    const { text, contentJson } = emailHtmlToContent(html)
    expect(text).toContain(FIRST)
    expect(text).toContain(LAST)
    expect(text.split('\n').filter(Boolean)).toHaveLength(200)
    expect(tiptapJsonToText(contentJson!)).toBe(text)
    expect(limitLines()).toEqual([])
  })

  it('converts the start of a body with more lines than the limit', () => {
    const { text, contentJson } = emailHtmlToContent(paragraphs(MAX_INBOUND_MARKDOWN_LINES * 2))
    expect(contentJson).not.toBeNull()
    expect(text).toContain(FIRST)
    expect(text).not.toContain(LAST)
    // The parser is handed the first lines only.
    expect(parsedMarkdown).toHaveLength(1)
    expect(parsedMarkdown[0].split('\n').filter(Boolean)).toHaveLength(MAX_INBOUND_MARKDOWN_LINES)
    expect(parsedMarkdown[0]).not.toContain(LAST)
  })

  it('logs the line count once, and none of the content', () => {
    emailHtmlToContent(paragraphs(MAX_INBOUND_MARKDOWN_LINES * 2))

    const lines = limitLines()
    expect(lines).toHaveLength(1)
    expect(lines[0].level).toBe('info')
    expect(lines[0].fields).toEqual({
      markdownLines: MAX_INBOUND_MARKDOWN_LINES * 2,
      convertedLines: MAX_INBOUND_MARKDOWN_LINES,
    })
    expect(JSON.stringify([lines[0].fields, lines[0].msg])).not.toContain('MARKER')
  })

  it('keeps a long code block whole', () => {
    const rows = Array.from({ length: MAX_INBOUND_MARKDOWN_LINES * 2 }, (_, i) => `row ${i}`)
    const html = `<p>${FIRST}</p><pre><code>${rows.join('\n')}</code></pre><p>${LAST}</p>`
    const { text } = emailHtmlToContent(html)
    expect(text).toContain(FIRST)
    expect(text).toContain(`row ${rows.length - 1}`)
    expect(text).toContain(LAST)
    expect(limitLines()).toEqual([])
  })

  it('bounds conversion time by the limit, not by the number of lines', () => {
    // Ordinary one-line paragraphs, several times the limit. Converting all
    // of them takes several times the bound below; converting the capped body
    // does not.
    const html = paragraphs(MAX_INBOUND_MARKDOWN_LINES * 6)

    const started = performance.now()
    const { text } = emailHtmlToContent(html)
    const elapsedMs = performance.now() - started

    expect(text).toContain(FIRST)
    expect(elapsedMs).toBeLessThan(30_000)
  }, 300_000)
})
