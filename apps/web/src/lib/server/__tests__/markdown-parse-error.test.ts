/** Preserve the original text and log a warning if parsing fails. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

import { MarkdownManager } from '@tiptap/markdown'
import type { JSONContent } from '@tiptap/core'
import {
  commentMarkdownToTiptapJson,
  githubMarkdownToTiptapJson,
  markdownToTiptapJson,
  noteMarkdownToTiptapJson,
} from '../markdown-tiptap'
import { markdownAsPlainDoc } from '../markdown-budget'
import { PARSER_FAULT_MESSAGE, logged } from './markdown-fault-log'

/** The parser library the manager uses: one for the whole process. */
const library = new MarkdownManager({ extensions: [] }).instance as unknown as {
  Lexer: { prototype: { blockTokens: (src: string) => unknown } }
}

const THROWN_ON = ['> 1. \nx', '>1. \n]', '> 1.　\nb']

const ENTRY_POINTS = [
  ['a post', markdownToTiptapJson],
  ['a comment', commentMarkdownToTiptapJson],
  ['a note', noteMarkdownToTiptapJson],
  ['an issue tracker body', githubMarkdownToTiptapJson],
] as const

function typesOf(doc: JSONContent): string[] {
  return (doc.content ?? []).map((node) => node.type ?? '')
}

beforeEach(() => {
  logged.warn.mockClear()
  logged.error.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('parser fallback', () => {
  describe.each(ENTRY_POINTS)('as %s', (_name, parse) => {
    test.each(THROWN_ON)('case %# is kept as plain text', (markdown) => {
      expect(parse(markdown)).toEqual(markdownAsPlainDoc(markdown))
    })
  })

  test('is logged as a warning with its length and the kind of error, never its text', () => {
    const markdown = '> 1. \nsomething nobody else should read'

    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))

    expect(logged.warn).toHaveBeenCalledTimes(1)
    expect(logged.error).not.toHaveBeenCalled()
    const [fields, message] = logged.warn.mock.calls[0] as [Record<string, unknown>, string]
    expect(fields).toEqual({ markdown_length: markdown.length, error_name: 'TypeError' })
    expect(message).toBe(PARSER_FAULT_MESSAGE)
    expect(JSON.stringify([fields, message])).not.toContain('nobody')
  })

  test('a note keeps its mentions', () => {
    const doc = noteMarkdownToTiptapJson('> 1. \nfor [@ id="principal_1" label="Ada"] to read')

    expect(typesOf(doc)).toEqual(['paragraph'])
    expect(doc.content?.[0]?.content).toEqual([
      { type: 'text', text: '> 1.' },
      { type: 'hardBreak' },
      { type: 'text', text: 'for ' },
      { type: 'mention', attrs: { id: 'principal_1', label: 'Ada' } },
      { type: 'text', text: ' to read' },
    ])
  })

  test.each([
    ['an error of any kind', () => new Error('with the text: release notes'), 'Error'],
    ['an error of a kind of its own', () => new SyntaxError('release notes'), 'SyntaxError'],
    ['something that is no error', () => 'release notes', 'string'],
  ])('%s is kept as plain text too, and its message is not logged', (_name, thrown, kind) => {
    const markdown = '# Release notes\n\nSome *emphasis*.'
    vi.spyOn(library.Lexer.prototype, 'blockTokens').mockImplementation(() => {
      throw thrown()
    })

    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))

    expect(logged.error).not.toHaveBeenCalled()
    expect(logged.warn.mock.calls).toEqual([
      [{ markdown_length: markdown.length, error_name: kind }, PARSER_FAULT_MESSAGE],
    ])
    expect(JSON.stringify(logged.warn.mock.calls).toLowerCase()).not.toContain('release')
  })

  test('valid markdown is parsed without a warning', () => {
    expect(typesOf(markdownToTiptapJson('> 1. a\nx'))).toEqual(['blockquote'])
    expect(typesOf(markdownToTiptapJson('> 1.\nx'))).toEqual(['blockquote'])
    expect(logged.error).not.toHaveBeenCalled()
    expect(logged.warn).not.toHaveBeenCalled()
  })
})
