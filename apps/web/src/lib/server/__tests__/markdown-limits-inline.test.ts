import { describe, expect, test, vi } from 'vitest'
import { markdownAsPlainDoc } from '../markdown-budget'
import { markdownToTiptapJson } from '../markdown-tiptap'
import { measureRereading, rereadingLimit } from '../markdown-tokenizers'
import { failOnParserFault } from './markdown-fault-log'

vi.mock('@/lib/server/logger', async () => (await import('./markdown-fault-log')).loggerModule())

// Plain text is expected here of a limit, never of a fault in the code.
failOnParserFault()

const NBSP = '\u00a0'

describe('HTML tags', () => {
  // The server keeps a tag as its own text, so a heading tells a parsed document from a plain one.
  test.each(['<b>', '<b>a', '<b>a</i>', '<br>', '<a href="x">'])('%# stops at its limit', (tag) => {
    const markdown = `# Title\n\nx ${tag.repeat(16_000)}`
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
  })

  test('count toward the parser budget', () => {
    const charged = (tags: number) =>
      measureRereading(() => markdownToTiptapJson('<b>'.repeat(tags)))
    expect(charged(2_000)).toBeGreaterThan(3 * charged(1_000))
    expect(charged(2_000)).toBeLessThan(4.5 * charged(1_000))
  })

  test('are counted inside emphasis, quotes and lists too', () => {
    for (const wrap of [
      (tags: string) => `**x ${tags} x**`,
      (tags: string) => `> x ${tags}`,
      (tags: string) => `- [ ] x ${tags}`,
      (tags: string) => `- x ${tags}`,
      (tags: string) => `| a |\n| --- |\n| x ${tags} |`,
    ]) {
      const markdown = wrap('<b>'.repeat(12_000))
      expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
    }
  })

  test('stay within the limit in ordinary documents', () => {
    const breaks = '# Title\n\n' + 'A line of an address<br>'.repeat(500)
    const closed = '# Title\n\n' + 'some <b>bold</b> and <i>italic</i> text '.repeat(500)
    const images =
      '# Title\n\n' + Array<string>(300).fill('<img src="https://e.co/i.png"> caption').join('\n\n')
    for (const markdown of [breaks, closed, images]) {
      expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeLessThan(
        rereadingLimit(markdown.length) / 10
      )
      expect(markdownToTiptapJson(markdown)).not.toEqual(markdownAsPlainDoc(markdown))
    }
  })
})

describe('whitespace limits', () => {
  test('list parsing stops at its limit', () => {
    const markdown = `${'- '.repeat(90)}a\n${'\n'.repeat(2_000)}${' '.repeat(182)}b`
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
  })

  test('link parsing stops at its limit', () => {
    const gap = NBSP.repeat(101)
    for (const markdown of [
      `[a](${gap}b`,
      `[a](${' '.repeat(101)}b`,
      `[a](b${NBSP.repeat(1_001)}c`,
      `![a](${gap}b`,
      `text [x](y) and \`](\` [a](${gap}b`,
      `> [a](\n${`> ${NBSP.repeat(60)}\n`.repeat(2)}> b`,
    ]) {
      expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
    }
  })

  test('blank lines and gaps people write parse as before', () => {
    const screen = `${' '.repeat(200)}\n`.repeat(40)
    for (const markdown of [
      `- a\n${'\n'.repeat(60)}  b\n\n- c`,
      `\`\`\`\na\n${'\n'.repeat(500)}b\n\`\`\``,
      `\`\`\`\na\n${screen}b\n\`\`\`\n\nafter`,
      `[a](  https://example.com  ) and ${NBSP.repeat(300)} [b](c "t")`,
    ]) {
      expect(markdownToTiptapJson(markdown)).not.toEqual(markdownAsPlainDoc(markdown))
    }
  })
})

describe('inline parsing limits', () => {
  test.each(['`a`', '\\*', '<b>x</b>', '*a'])('%# stops at its limit', (piece) => {
    const markdown = `# Title\n\nx ${piece.repeat(Math.floor(200_000 / piece.length))}`
    expect(markdownToTiptapJson(markdown)).toEqual(markdownAsPlainDoc(markdown))
  })

  test('a post of links, code and escapes uses a small part of the limit', () => {
    const markdown = 'a [link](https://e.co), `code`, a \\* and *more* words. '.repeat(180)
    expect(measureRereading(() => markdownToTiptapJson(markdown))).toBeLessThan(
      rereadingLimit(markdown.length) / 4
    )
  })
})

test('a post of pasted code with many pointers is still parsed', () => {
  let code = '# Crash\n\n'
  for (let i = 0; code.length < 6_000; i++) {
    code += `char *p${i} = *q; int **r = &p${i}; foo(*p${i});\n`
  }
  expect(markdownToTiptapJson(code)).not.toEqual(markdownAsPlainDoc(code))
})
