import { describe, it, expect } from 'vitest'
import type { TiptapContent } from '@/lib/server/db'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { plainText } from '@/lib/shared/heading-ids'
import {
  headingTargets,
  parseArticleMarkdown,
  reconcileCodeBlocks,
  resolveFragment,
} from '../review-markdown'

describe('document fragment references', () => {
  it('maps escaped Unicode, explicit IDs and duplicate IDs to the help-center document', () => {
    const targets = headingTargets(
      markdownToTiptapJson('## Crème brûlée\n\n## Manual {#pick}\n\n## Crème brûlée\n\n## 你好')
    )
    expect(resolveFragment(targets, '#' + encodeURIComponent('crème-brûlée'))).toBe('#cr-me-br-l-e')
    expect(resolveFragment(targets, '#pick')).toBe('#manual-pick')
    expect(resolveFragment(targets, '#crème-brûlée-1')).toBe('#cr-me-br-l-e-1')
    expect(resolveFragment(targets, '#manual-pick')).toBe('#manual-pick')
    // No ASCII slug exists for this heading in the published view.
    expect(() => resolveFragment(targets, '#你好')).toThrow(
      expect.objectContaining({ code: 'IMPORT_LINK' })
    )
  })
})

describe('imported code blocks', () => {
  it.each([
    ['quoted', '> ~~~txt\n> \talpha\n>   beta\n> ~~~', '\talpha\n  beta'],
    ['Windows line endings', '1. First\r\n\r\n   ```\r\n   a\r\n   \tb\r\n   ```', 'a\n\tb'],
    ['leading tabs in a list', '- Example\n\n  ```ts\n  \tconst x = 1\n  ```', '\tconst x = 1'],
    ['container markers on the fence', '> - ```\n>   \tvalue\n>   ```', '\tvalue'],
    ['empty code', '- ```\n  ```', ''],
    ['inline backticks', '   ````md\n   ```\n   \ttext\n   ```\n   ````', '```\n\ttext\n```'],
    [
      'multiple tab stops',
      '   ~~~\n   \t\tvalue    with\tspans\n   ~~~',
      '\t\tvalue    with\tspans',
    ],
  ])('preserves code with %s', (_, source, expected) => {
    const doc = parseArticleMarkdown(source)
    const blocks: string[] = []
    function visit(node: TiptapContent) {
      if (node.type === 'codeBlock') blocks.push(plainText(node))
      for (const child of node.content ?? []) visit(child)
    }
    visit(doc)
    expect(blocks).toEqual([expected])
  })

  it.each([[], ['another'], ['first', 'second'], ['fir\nst']])(
    'rejects any difference beyond horizontal spacing, case %#',
    (...values: string[]) => {
      const doc: TiptapContent = {
        type: 'doc',
        content: values.map((text) => ({ type: 'codeBlock', content: [{ type: 'text', text }] })),
      }
      expect(() => reconcileCodeBlocks(doc, ['first'])).toThrow(
        expect.objectContaining({ code: 'IMPORT_CODE' })
      )
    }
  )
})
