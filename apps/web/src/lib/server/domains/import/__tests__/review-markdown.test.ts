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
    [
      'a line separator in a task',
      '1. List\n\n   ```\n   - [ ] Send\u2028it\n   ```',
      '- [ ] Send\u2028it',
    ],
    [
      'a paragraph separator in a quoted task',
      '> ```\n> - [ ] Send\u2029it\n> ```',
      '- [ ] Send\u2029it',
    ],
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

  it.each([
    ['- ', '\t', '~~~'],
    ['+  ', '    ', '```'],
    ['1. ', '      ', '````'],
    ['10. ', '      ', '```'],
    ['10.   ', '\t\t', '~~~'],
    ['1)    ', '\t\t', '~~~'],
    ['999.    ', '\t \t', '```'],
    ['  * ', ' \t ', '~~~'],
  ])(
    'aligns a full fenced block without changing list items for marker %j, case %#',
    (marker, prefix, fence) => {
      const lines = ['\talpha', '  beta', '', 'γ']
      const code = [fence + 'ts', ...lines, fence + fence[0]!]
        .map((line) => prefix + line)
        .join('\r\n')
      const doc = parseArticleMarkdown(
        marker + 'First\r\n\r\n' + code + '\r\n\r\n' + marker + 'Second'
      )
      expect(doc.content).toHaveLength(1)
      const items = doc.content![0]!.content!
      expect(items).toHaveLength(2)
      expect(items[0]!.content).toMatchObject([
        { type: 'paragraph', content: [{ text: 'First' }] },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ text: lines.join('\n') }] },
      ])
      expect(plainText(items[1]!)).toBe('Second')
    }
  )

  it.each([
    ['- Example\n\n\t~~~text\n  code\n\t~~~', [['Example', 'code']]],
    [
      '- First\n\n\t~~~text\n\tcode\n\t~~~\n\n\tAfter text\n\n- Second',
      [['First', 'code', 'After text'], ['Second']],
    ],
  ])('keeps a bullet fence indented by a tab, case %#', (source, expected) => {
    const items = parseArticleMarkdown(source).content![0]!.content!
    expect(items.map((item) => item.content!.map((block) => plainText(block).trim()))).toEqual(
      expected
    )
    expect(items[0]!.content![1]).toMatchObject({
      type: 'codeBlock',
      attrs: { language: 'text' },
      content: [{ text: 'code' }],
    })
  })

  it.each([
    '1. Example\n\n  - Child\n\n      ~~~text\n      code\n      ~~~',
    '1. Example\n\n  > ~~~text\n  > quoted\n  > ~~~',
  ])('rejects missing blocks or a changed list depth, case %#', (source) => {
    expect(() => parseArticleMarkdown(source)).toThrow(
      expect.objectContaining({ code: 'IMPORT_CODE' })
    )
  })

  it.each(['', '\tExtra text\n\n'])(
    'keeps paragraphs around a working ordered fence, case %#',
    (extra) => {
      const doc = parseArticleMarkdown(
        '1. First\n\n' + extra + '\t~~~text\n\tcode\n\t~~~\n\n\tAfter text\n\n1. Second'
      )
      const items = doc.content![0]!.content!
      expect(items).toHaveLength(2)
      expect(items[0]!.content!.map(plainText)).toEqual([
        'First',
        ...(extra ? ['Extra text'] : []),
        'code',
        'After text',
      ])
      expect(plainText(items[1]!)).toBe('Second')
    }
  )

  it('keeps whitespace beyond the list indent on blank lines', () => {
    const doc = parseArticleMarkdown('- Example\n\n\t~~~text\n\tstart\n  \n        \n\tend\n\t~~~')
    const code = doc.content![0]!.content![0]!.content![1]!
    expect(code.type).toBe('codeBlock')
    expect(plainText(code)).toBe('start\n\n    \nend')
  })

  it('rejects identical text at the wrong list depth', () => {
    const doc: TiptapContent = {
      type: 'doc',
      content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'same' }] }],
    }
    expect(() => reconcileCodeBlocks(doc, [{ value: 'same', listDepth: 1 }])).toThrow(
      expect.objectContaining({ code: 'IMPORT_CODE' })
    )
  })

  it.each([[], ['another'], ['first', 'second'], ['fir\nst']])(
    'rejects any difference beyond horizontal spacing, case %#',
    (...values: string[]) => {
      const doc: TiptapContent = {
        type: 'doc',
        content: values.map((text) => ({ type: 'codeBlock', content: [{ type: 'text', text }] })),
      }
      expect(() => reconcileCodeBlocks(doc, [{ value: 'first', listDepth: 0 }])).toThrow(
        expect.objectContaining({ code: 'IMPORT_CODE' })
      )
    }
  )
})
