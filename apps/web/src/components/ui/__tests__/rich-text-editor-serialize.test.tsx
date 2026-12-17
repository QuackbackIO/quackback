// @vitest-environment happy-dom
/**
 * A keystroke serializes only what its host reads. onDocumentChange hands a
 * document that serializes on read, each format once. Serializations
 * are counted where they happen: the document's toJSON, the DOM serializer
 * behind HTML and the markdown manager.
 */
import { createRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DOMSerializer, Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Editor, JSONContent } from '@tiptap/react'
import { RichTextEditor, type EditorDocument, type RichTextEditorHandle } from '../rich-text-editor'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function mountedEditor(container: HTMLElement) {
  const dom = await waitFor(() => {
    const element = container.querySelector<HTMLElement>('.ProseMirror')
    expect(element).not.toBeNull()
    return element!
  })
  return { dom, editor: (dom as HTMLElement & { editor: Editor }).editor }
}

/** Counts whole-document serializations from here on. */
function countSerializations(editor: Editor) {
  const toJSON = vi.spyOn(ProseMirrorNode.prototype, 'toJSON')
  const html = vi.spyOn(DOMSerializer.prototype, 'serializeFragment')
  const markdown = vi.spyOn(editor.markdown!, 'serialize')
  return () => ({
    json: toJSON.mock.contexts.filter((node) => (node as ProseMirrorNode).type.name === 'doc')
      .length,
    // Nested content serializes through the same method with a target node.
    html: html.mock.calls.filter((call) => call[2] === undefined).length,
    markdown: markdown.mock.calls.length,
  })
}

const paragraph = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})

describe('RichTextEditor onDocumentChange', () => {
  it('serializes nothing while the host only keeps the document', async () => {
    const documents: EditorDocument[] = []
    const { container } = render(
      <RichTextEditor onDocumentChange={(document) => documents.push(document)} />
    )
    const { dom, editor } = await mountedEditor(container)
    const user = userEvent.setup()
    await user.click(dom)
    const counts = countSerializations(editor)

    await user.type(dom, 'hello')

    expect(documents).toHaveLength(5)
    expect(counts()).toEqual({ json: 0, html: 0, markdown: 0 })
  })

  it('serializes each format once, when it is read', async () => {
    const documents: EditorDocument[] = []
    const { container } = render(
      <RichTextEditor onDocumentChange={(document) => documents.push(document)} />
    )
    const { dom, editor } = await mountedEditor(container)
    const user = userEvent.setup()
    await user.click(dom)
    await user.type(dom, 'hello')
    const counts = countSerializations(editor)
    const latest = documents.at(-1)!

    expect(latest.markdown()).toBe('hello')
    expect(latest.markdown()).toBe('hello')
    expect(latest.json()).toEqual(paragraph('hello'))
    expect(latest.html()).toBe('<p>hello</p>')
    expect(latest.html()).toBe('<p>hello</p>')
    expect(counts()).toEqual({ json: 1, html: 1, markdown: 1 })
  })

  it('reads an earlier document as it was at that edit', async () => {
    const documents: EditorDocument[] = []
    const { container } = render(
      <RichTextEditor onDocumentChange={(document) => documents.push(document)} />
    )
    const { dom } = await mountedEditor(container)
    const user = userEvent.setup()
    await user.click(dom)
    await user.type(dom, 'hello')

    expect(documents[0]!.markdown()).toBe('h')
    expect(documents[1]!.json()).toEqual(paragraph('he'))
  })

  it('keeps a line of spaces when the host feeds the markdown it read back as the value', async () => {
    // The comment form's shape once a submit has been tried: each change reads
    // the markdown into the form, and the form hands it back as `value`.
    function EchoHost() {
      const [value, setValue] = useState('')
      return (
        <RichTextEditor
          value={value}
          onDocumentChange={(document) => setValue(document.markdown())}
        />
      )
    }
    const { container } = render(<EchoHost />)
    const { editor } = await mountedEditor(container)
    act(() => {
      editor.commands.insertContent('a ')
    })
    // Only the space is left, whose markdown is empty: applying '' as a new
    // value would clear the line the writer is on.
    act(() => {
      editor.commands.deleteRange({ from: 1, to: 2 })
    })

    expect(editor.getJSON().content?.[0]).toEqual(paragraph(' ').content[0])
  })

  it('keeps typing that overtakes a parent render while an attachment finishes', async () => {
    const sent: JSONContent[] = []
    const change = (document: EditorDocument) => sent.push(document.json())
    const { container, rerender } = render(<RichTextEditor value="" onDocumentChange={change} />)
    const { editor, dom } = await mountedEditor(container)
    const counts = countSerializations(editor)
    act(() => {
      editor.chain().insertContent('Here it is ').toggleBold().insertContent('b').run()
    })
    // The host already read its draft for a render. More text arrives before
    // React commits that render and the value synchronisation effect runs.
    const captured = sent.at(-1)!
    act(() => {
      editor.commands.insertContent('old')
    })
    const newest = sent.at(-1)!
    const selection = editor.state.selection.from
    const before = counts().json
    rerender(<RichTextEditor value={captured} onDocumentChange={change} />)
    expect(dom.textContent).toBe('Here it is bold')
    expect(dom.querySelector('strong')?.textContent).toBe('bold')
    expect(editor.state.selection.from).toBe(selection)
    expect(counts().json).toBe(before)
    rerender(<RichTextEditor value={newest} onDocumentChange={change} />)
    expect(counts().json).toBe(before)
    expect(sent).toHaveLength(2)

    // An actual replacement or reset from the host still takes effect.
    rerender(<RichTextEditor value={captured} onDocumentChange={change} />)
    expect(dom.textContent).toBe('Here it is b')
    rerender(<RichTextEditor value="" onDocumentChange={change} />)
    expect(editor.isEmpty).toBe(true)
  })

  it.each(['value', 'handle'])('restores a saved document after a %s reset without an earlier echo', async (via) => {
    const ref = createRef<RichTextEditorHandle>()
    const edits: EditorDocument[] = []
    const change = (document: EditorDocument) => edits.push(document)
    const renderEditor = (value: string | JSONContent) => (
      <RichTextEditor value={value} onDocumentChange={change} editorRef={ref} />
    )
    const { container, rerender } = render(renderEditor('start'))
    const { editor, dom } = await mountedEditor(container)
    act(() => {
      editor.commands.setContent(paragraph('restore me'))
    })
    // A host can keep the document and read it only to submit. If the request
    // fails, handing that same JSON back after a reset is an intentional restore.
    const saved = edits.at(-1)!.json()
    if (via === 'value') rerender(renderEditor(''))
    else act(() => { ref.current!.clear() })
    expect(editor.isEmpty).toBe(true)
    rerender(renderEditor(saved))
    expect(dom.textContent).toBe('restore me')
  })

  it('keeps the next keystroke when a markdown parent echoes a delayed deletion', async () => {
    const edits: string[] = []
    const change = (document: EditorDocument) => edits.push(document.markdown())
    const view = (value: string) => <RichTextEditor value={value} onDocumentChange={change} />
    const { container, rerender } = render(view('old'))
    const { editor, dom } = await mountedEditor(container)
    act(() => {
      editor.commands.clearContent()
    })
    expect(edits.at(-1)).toBe('')
    act(() => {
      editor.commands.insertContent('n')
    })
    rerender(view(''))
    expect(dom.textContent).toBe('n')
    rerender(view('n'))
    rerender(view(''))
    expect(editor.isEmpty).toBe(true)
  })

  it('honors a reset after a host reads both formats and echoes the latest JSON', async () => {
    const edits: JSONContent[] = []
    function change(document: EditorDocument) {
      edits.push(document.json())
      document.markdown()
    }
    const view = (value: string | JSONContent) => <RichTextEditor value={value} onDocumentChange={change} />
    const { container, rerender } = render(view('old'))
    const { editor } = await mountedEditor(container)
    act(() => {
      editor.commands.clearContent()
      editor.commands.insertContent('n')
    })
    rerender(view(edits.at(-1)!))
    rerender(view(''))
    expect(editor.isEmpty).toBe(true)
  })

  it('keeps typing across two delayed markdown renders in order', async () => {
    const edits: string[] = []
    const change = (document: EditorDocument) => edits.push(document.markdown())
    const view = (value: string) => <RichTextEditor value={value} onDocumentChange={change} />
    const { container, rerender } = render(view('old'))
    const { editor, dom } = await mountedEditor(container)
    act(() => {
      editor.commands.setContent(paragraph('oldx'))
      editor.commands.clearContent()
      editor.commands.insertContent('n')
    })
    expect(edits).toEqual(['oldx', '', 'n'])
    rerender(view('oldx'))
    rerender(view(''))
    expect(dom.textContent).toBe('n')
  })

  it('allows a host to restore an earlier edit after batching JSON updates', async () => {
    const edits: JSONContent[] = []
    const change = (document: EditorDocument) => edits.push(document.json())
    const view = (value: string | JSONContent) => <RichTextEditor value={value} onDocumentChange={change} />
    const { container, rerender } = render(view(''))
    const { editor, dom } = await mountedEditor(container)
    act(() => {
      editor.commands.insertContent('a')
      editor.commands.insertContent('b')
    })
    rerender(view(edits[1]!))
    expect(dom.textContent).toBe('ab')
    rerender(view(edits[0]!))
    expect(dom.textContent).toBe('a')
  })

  it('does not re-read the JSON its host feeds back as the value', async () => {
    function EchoHost() {
      const [value, setValue] = useState<JSONContent | string>('')
      return (
        <RichTextEditor value={value} onDocumentChange={(document) => setValue(document.json())} />
      )
    }
    const { container } = render(<EchoHost />)
    const { editor } = await mountedEditor(container)
    const counts = countSerializations(editor)

    // Each edit settles (the host re-renders and the value lands) before the next.
    for (const character of 'hello') {
      act(() => {
        editor.commands.insertContent(character)
      })
    }

    expect(editor.getText()).toBe('hello')
    expect(counts().json).toBe(5)
  })
})
