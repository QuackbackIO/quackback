/**
 * A table goes to the translation model as markdown, which pads every row to
 * the widest cell of each column. One that would be padded to many times its
 * size is carried through whole instead.
 */
import { describe, expect, it } from 'vitest'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { prepareTranslationText, restoreTranslationText } from '../translation-text'

describe('prepareTranslationText: tables', () => {
  it('sends an ordinary table to the model as a table', () => {
    const body = markdownToTiptapJson('Intro\n\n| Plan | Seats |\n| --- | --- |\n| Pro | 5 |')
    const prepared = prepareTranslationText(body)
    expect(prepared.markdown).toContain('| Plan | Seats |')
    expect(prepared.nodes.size).toBe(0)
  })

  it('carries one long cell over many short rows through whole, and puts it back', () => {
    // A post body under the 8,000 characters a reader may ask to have translated.
    const markdown = [
      'Intro',
      '',
      '|a|b',
      '|-|-',
      `|${'y'.repeat(3_900)}`,
      ...Array<string>(1_900).fill('x'),
    ].join('\n')
    expect(markdown.length).toBeLessThan(8_000)
    const body = markdownToTiptapJson(markdown)
    const table = body.content!.find((node) => node.type === 'table')!

    const prepared = prepareTranslationText(body)

    expect(prepared.markdown.length).toBeLessThan(200)
    expect(prepared.markdown).toContain('Intro')
    const restored = restoreTranslationText(
      prepared.markdown.replace('Intro', 'Einleitung'),
      prepared
    )
    expect(restored.contentJson.content!.find((node) => node.type === 'table')).toEqual(table)
    expect(JSON.stringify(restored.contentJson)).toContain('Einleitung')
  })

  it('carries lines many levels deep through whole, and puts them back', () => {
    // 7,900 characters, written back as markdown at about 800,000.
    const markdown = `Intro\n\n${'> '.repeat(100)}${'a\n'.repeat(3_800)}`
    expect(markdown.length).toBeLessThan(8_000)
    const body = markdownToTiptapJson(markdown)
    expect(body.content!.map((node) => node.type)).toEqual(['paragraph', 'blockquote'])

    const prepared = prepareTranslationText(body)

    expect(prepared.markdown.length).toBeLessThan(200)
    const restored = restoreTranslationText(prepared.markdown, prepared)
    expect(restored.contentJson).toEqual(body)
  })
})
