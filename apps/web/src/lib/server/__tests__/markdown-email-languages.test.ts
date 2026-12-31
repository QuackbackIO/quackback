/**
 * Markdown cannot write the code-block languages kept for the email
 * conversion, at any depth the parser reads.
 */
import { describe, it, expect, vi } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { markdownToTiptapJson } from '../markdown-tiptap'
import { MAX_LINE_NESTING, markdownFitsParser } from '../markdown-budget'
import { EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE } from '@/lib/shared/content-html'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

/** Every code block in `doc`, however deep, without recursion. */
function codeBlocks(doc: JSONContent): JSONContent[] {
  const found: JSONContent[] = []
  const pending: JSONContent[] = [doc]
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'codeBlock') found.push(node)
    for (const child of node.content ?? []) pending.push(child)
  }
  return found
}

describe.each([EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE])('a %s fence in markdown', (language) => {
  const fence = `\`\`\`${language}\nsee https://example.com/docs\n\`\`\``

  it('is a code block in no language at the deepest nesting the parser reads', () => {
    const quotes = '> '.repeat(MAX_LINE_NESTING)
    const markdown = fence
      .split('\n')
      .map((line) => quotes + line)
      .join('\n')
    expect(markdownFitsParser(markdown)).toBe(true)
    const doc = markdownToTiptapJson(markdown) as JSONContent
    expect(codeBlocks(doc).map((node) => node.attrs?.language)).toEqual([null])
  })
})
