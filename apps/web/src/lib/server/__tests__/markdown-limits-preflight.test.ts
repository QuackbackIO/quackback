/** Preserve the source when the initial check fails. */
import { expect, test, vi } from 'vitest'

vi.mock('../markdown-budget', async (original) => ({
  ...(await original<typeof import('../markdown-budget')>()),
  markdownFitsParser: () => {
    throw new TypeError('boom')
  },
}))

import { commentMarkdownToTiptapJson, markdownToTiptapJson } from '../markdown-tiptap'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

test('markdown is kept as plain text if the initial check throws', () => {
  const plain = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '# Title' }] }],
  }
  expect(markdownToTiptapJson('# Title')).toEqual(plain)
  expect(commentMarkdownToTiptapJson('# Title')).toEqual(plain)
})
