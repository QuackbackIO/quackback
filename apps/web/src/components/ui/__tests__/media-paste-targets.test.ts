// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { buildExtensions } from '../rich-text-editor'
import { createMediaPasteTargets } from '../media-paste-targets'

function prepare() {
  const targets = createMediaPasteTargets()
  const editor = new Editor({
    extensions: buildExtensions(
      { images: true, slashMenu: false, emojiPicker: false },
      { placeholder: '' }
    ),
    content: '<p>Start target keep me</p>',
    onTransaction: targets.onTransaction,
  })
  const paste = () => targets.capture(editor.view)
  const imageType = editor.schema.nodes.resizableImage ?? editor.schema.nodes.image
  const image = (src: string) => imageType.create({ src })
  const content = () =>
    editor.state.doc.firstChild?.children.map((node) => node.text ?? node.attrs.src)
  return { editor, targets, paste, image, content }
}

describe('pasting media while editing a draft', () => {
  let testEditor: ReturnType<typeof prepare>
  beforeEach(() => {
    testEditor = prepare()
  })
  afterEach(() => testEditor.editor.destroy())

  it('follows a drop point through deletions without replacing selected text', () => {
    const { editor, targets, image, content } = testEditor
    editor.commands.setTextSelection({ from: 7, to: 13 })
    const pending = targets.capture(editor.view, 21)
    editor.commands.deleteRange({ from: 1, to: 7 })
    pending.insert(image('/drop.png'))
    pending.release()
    expect(content()).toEqual(['target keep me', '/drop.png'])
  })

  it.each(['<strong>Docs</strong>', '<a href="https://example.com/docs">Docs</a>'])(
    'does not apply formatting to a file dropped on the caret inside %s',
    (html) => {
      const { editor, targets, image } = testEditor
      editor.commands.setContent(`<p>${html}</p>`)
      editor.commands.setTextSelection(3)
      expect(editor.state.doc.nodeAt(3)?.marks).toHaveLength(1)
      const pending = targets.capture(editor.view, 3)
      pending.insert(image('/drop.png'))
      pending.release()
      const dropped = editor.state.doc.nodeAt(3)
      expect(dropped?.attrs.src).toBe('/drop.png')
      expect(dropped?.marks).toHaveLength(0)
      expect(editor.state.doc.textContent).toBe('Docs')
    }
  )

  it('keeps two dropped files in order when the second finishes first', () => {
    const { editor, targets, image, content } = testEditor
    const first = targets.capture(editor.view, 7)
    const second = targets.capture(editor.view, 7)
    editor.commands.insertContentAt(1, 'Before ')
    second.insert(image('/two.png'))
    second.release()
    first.insert(image('/one.png'))
    first.release()
    expect(content()).toEqual(['Before Start ', '/one.png', '/two.png', 'target keep me'])
  })

  it('maps the paste past earlier edits without consuming a newer selection', () => {
    const { editor, paste, image, content } = testEditor
    editor.commands.setTextSelection(7)
    const pending = paste()
    editor.commands.insertContentAt(1, 'First ')
    editor.commands.setTextSelection({ from: 20, to: 27 })
    pending.insert(image('/one.png'))
    pending.release()
    expect(content()).toEqual(['First Start ', '/one.png', 'target keep me'])
    const { from, to } = editor.state.selection
    expect(editor.state.doc.textBetween(from, to)).toBe('keep me')
  })

  it('replaces the original selection once when the second file finishes first', () => {
    const { editor, paste, image, content } = testEditor
    editor.commands.setTextSelection({ from: 7, to: 13 })
    const first = paste()
    const second = paste()
    second.insert(image('/second.png'))
    second.release()
    first.insert(image('/first.png'))
    first.release()
    expect(content()).toEqual(['Start ', '/first.png', '/second.png', ' keep me'])
  })

  it('keeps text typed over a selection during the upload', () => {
    const { editor, paste, image, content } = testEditor
    editor.commands.setTextSelection({ from: 7, to: 13 })
    const pending = paste()
    editor.commands.insertContent('edited')
    pending.insert(image('/one.png'))
    pending.release()
    expect(content()).toEqual(['Start ', '/one.png', 'edited keep me'])
  })

  it.each([
    { at: 'end', types: ['video', 'video'], order: [0, 1] },
    { at: 'end', types: ['video', 'image'], order: [0, 1] },
    { at: 'start', types: ['video', 'video'], order: [1, 0] },
    { at: 'start', types: ['image', 'video'], order: [1, 0] },
  ])('keeps $types in paste order at the $at of the paragraph', ({ at, types, order }) => {
    const { editor, paste, image } = testEditor
    editor.commands.setTextSelection(at === 'start' ? 1 : editor.state.doc.content.size - 1)
    const pending = [paste(), paste()]
    const sources = types.map((type, i) => `/file-${i}.${type === 'video' ? 'mp4' : 'png'}`)
    for (const i of order) {
      const node =
        types[i] === 'video'
          ? editor.schema.nodes.video.create({ src: sources[i] })
          : image(sources[i])
      pending[i].insert(node)
      pending[i].release()
    }
    const saved: string[] = []
    editor.state.doc.descendants((node) => {
      if (node.attrs.src) saved.push(node.attrs.src)
    })
    expect(saved).toEqual(sources)
    expect(editor.state.doc.textContent).toBe('Start target keep me')
  })

  it('discards a pending insert when the host switches drafts', () => {
    const { editor, targets, paste, image, content } = testEditor
    const pending = paste()
    targets.clear()
    editor.commands.setContent('<p>New draft</p>')
    pending.insert(image('/old.png'))
    pending.release()
    expect(content()).toEqual(['New draft'])
  })
})
