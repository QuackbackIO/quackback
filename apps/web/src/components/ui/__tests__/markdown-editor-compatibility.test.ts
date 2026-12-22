// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import {
  commentMarkdownToTiptapJson,
  markdownToTiptapJson,
  noteMarkdownToTiptapJson,
  projectContentJsonToMarkdown,
} from '@/lib/server/markdown-tiptap'
import { buildExtensions } from '../rich-text-editor'

const href = 'https://docs.example.test/reference'
const target = 'principal_sample'
const mention = '[@ id="' + target + '" label="Avery"]'

describe('opening server Markdown in the editor', () => {
  it.each([
    ['linked code', '[Use `key_value` here](' + href + ')', 'Use key_value here', 'link'],
    ['bold code', '**`key_value`**', 'key_value', 'code'],
    ['struck code', '~~`key_value`~~', 'key_value', 'code'],
    ['mixed code', '**Try `key_value` now**', 'Try key_value now', 'code'],
    ['nested bold', '**Select **key_value** now**', 'Select key_value now', 'bold'],
    ['italic link', '*[key_value](' + href + ')*', 'key_value', 'link'],
  ])('preserves %s and produces valid text marks', (kind, markdown, text, mark) => {
    const editor = new Editor({
      extensions: buildExtensions({ codeBlocks: true, tables: true }, { placeholder: '' }),
    })
    try {
      for (const doc of [markdownToTiptapJson(markdown), commentMarkdownToTiptapJson(markdown)]) {
        editor.commands.setContent(doc, { errorOnInvalidContent: true })
        editor.state.doc.check()
        expect(editor.getText()).toBe(text)
        const span = editor
          .getJSON()
          .content?.[0]?.content?.find((n) => 'text' in n && n.text?.includes('key_value'))
        expect(span?.marks?.map((m) => m.type)).toContain(mark)
        if (mark === 'link')
          expect(span?.marks?.find((m) => m.type === 'link')?.attrs?.href).toBe(href)
        if (kind === 'italic link') expect(span?.marks?.map((m) => m.type)).toContain('italic')
        const next = markdownToTiptapJson(projectContentJsonToMarkdown(doc, ''))
        editor.commands.setContent(next, { errorOnInvalidContent: true })
        expect(editor.getText()).toBe(text)
      }
    } finally {
      editor.destroy()
    }
  })

  it('keeps a mention directive inside linked code literal and an ordinary mention active', () => {
    const doc = noteMarkdownToTiptapJson('[`' + mention + '`](' + href + ') and ' + mention)
    const editor = new Editor({
      extensions: buildExtensions({ codeBlocks: true }, { placeholder: '' }),
    })
    try {
      editor.commands.setContent(doc, { errorOnInvalidContent: true })
      const children = editor.getJSON().content?.[0]?.content ?? []
      expect(children.filter((n) => n.type === 'mention')).toHaveLength(1)
      expect(children.find((n) => n.type === 'mention')).toMatchObject({ attrs: { id: target } })
      expect(children[0]).toMatchObject({ text: mention })
      expect(children[0]?.marks?.find((m) => m.type === 'link')?.attrs?.href).toBe(href)
    } finally {
      editor.destroy()
    }
  })
})
