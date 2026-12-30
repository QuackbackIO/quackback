// @vitest-environment happy-dom
/**
 * A standalone Markdown image must leave the document editable. The editor's
 * image is inline, so an image placed directly in a block container makes
 * ProseMirror refuse later edits.
 */
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { Editor, JSONContent } from '@tiptap/react'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { RichTextEditor } from '../rich-text-editor'

afterEach(cleanup)

const src = 'https://cdn.example.com/a.png'
const features = {
  headings: true,
  images: true,
  codeBlocks: true,
  taskLists: true,
  blockquotes: true,
  tables: true,
  dividers: true,
}
const text = (value: string): JSONContent => ({
  type: 'paragraph',
  content: [{ type: 'text', text: value }],
})
const image: JSONContent = { type: 'image', attrs: { src } }
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })

async function open(value: JSONContent) {
  const onEdit = vi.fn()
  let replace!: (next: JSONContent) => void
  function Host() {
    const [current, setCurrent] = useState(value)
    replace = setCurrent
    return (
      <RichTextEditor
        value={current}
        features={features}
        onDocumentChange={(edited) => {
          onEdit(edited.json())
          setCurrent(edited.json())
        }}
      />
    )
  }
  const { container } = render(<Host />)
  const dom = await waitFor(() => {
    const element = container.querySelector<HTMLElement & { editor: Editor }>('.ProseMirror')
    expect(element).not.toBeNull()
    return element!
  })
  return { editor: dom.editor, onEdit, replace: (next: JSONContent) => act(() => replace(next)) }
}

function lineEnds(editor: Editor) {
  const ends: number[] = []
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock) ends.push(pos + 1 + node.content.size)
  })
  return ends
}

const markdown: [string, string][] = [
  ['between paragraphs', `Intro\n\n![a](${src})\n\nAfter`],
  ['at the end', `## Heading\n\nIntro\n\n![a](${src})`],
  ['before a closing list', `Intro\n\n![a](${src})\n\n- one\n- two`],
  ['in a list item', `1. Save\n\n   ![a](${src})\n\n2. Next`],
  ['as a whole list item', `- ![a](${src})\n- two`],
  ['in a quote', `> ![a](${src})\n\nAfter`],
  ['alone', `![a](${src})`],
]

const stored: [string, JSONContent][] = [
  ['between paragraphs', doc(text('Intro'), image, text('After'))],
  ['at the end', doc(text('Intro'), image)],
  [
    'in a table cell',
    doc({
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [image] }] }],
    }),
  ],
]

describe.each([
  ['converted Markdown', markdown.map(([name, md]) => [name, () => markdownToTiptapJson(md)])],
  ['a stored document', stored.map(([name, json]) => [name, () => json])],
] as [string, [string, () => JSONContent][]][])('editing %s with an image', (_source, cases) => {
  it.each(cases)('%s: every line takes text and Enter', async (_name, make) => {
    const first = await open(make())
    first.editor.state.doc.check()
    expect(first.onEdit).not.toHaveBeenCalled()
    const ends = lineEnds(first.editor)
    expect(ends.length).toBeGreaterThan(0)
    cleanup()
    for (const end of ends) {
      const typed = await open(make())
      act(() => typed.editor.view.dispatch(typed.editor.state.tr.insertText('typed', end)))
      expect(typed.editor.getText()).toContain('typed')
      expect(typed.onEdit).toHaveBeenCalled()
      expect(JSON.stringify(typed.onEdit.mock.lastCall![0])).toContain(src)
      typed.editor.state.doc.check()
      cleanup()

      const entered = await open(make())
      act(() => void entered.editor.chain().setTextSelection(end).enter().run())
      expect(entered.onEdit).toHaveBeenCalled()
      entered.editor.state.doc.check()
      cleanup()
    }
  })
})

it('repairs a document that replaces the open one', async () => {
  const { editor, replace } = await open(doc(text('First')))
  replace(doc({ type: 'blockquote', content: [text('Second'), image] }, text('Last')))
  expect(editor.getText()).toContain('Second')
  editor.state.doc.check()
})
