/**
 * The longest markdown the parser reads. Its time follows the length of the
 * markdown, so past this the markdown is kept as plain text, as markdown it
 * cannot read is.
 */
import { describe, expect, test, vi } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import { markdownAsPlainDoc } from '../markdown-budget'
import { githubMarkdownToTiptapJson, markdownToTiptapJson } from '../markdown-tiptap'
import { MAX_MARKDOWN_LENGTH, MAX_PARSED_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

const HEAD = '# Title\n\n'
const LINE = 'Some words on a line of text.\n\n'
const ofLength = (length: number) =>
  (HEAD + LINE.repeat(Math.ceil(length / LINE.length))).slice(0, length)

describe('the longest markdown the parser reads', () => {
  test('markdown as long as the limit is parsed', () => {
    const markdown = ofLength(MAX_PARSED_MARKDOWN_LENGTH)
    const doc = markdownToTiptapJson(markdown)
    expect(doc.content?.[0]?.type).toBe('heading')
    expect(doc).not.toEqual(markdownAsPlainDoc(markdown))
  })

  test('one character more is stored as plain text, and the parser is not run', () => {
    const parse = vi.spyOn(MarkdownManager.prototype, 'parse')
    const markdown = ofLength(MAX_PARSED_MARKDOWN_LENGTH + 1)
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
    expect(githubMarkdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
    expect(parse).not.toHaveBeenCalled()
    parse.mockRestore()
  })

  test('a translation of the longest markdown a writer may send is still read', () => {
    expect(MAX_PARSED_MARKDOWN_LENGTH).toBeGreaterThanOrEqual(2 * MAX_MARKDOWN_LENGTH)
  })
})
