import { describe, expect, it } from 'vitest'
import { editorContentJson } from '../changelog-editor-doc'

describe('editorContentJson', () => {
  it('opens a Markdown-only row with its text', () => {
    const doc = editorContentJson(null, 'Der Dunkelmodus ist **da**.')
    expect(JSON.stringify(doc)).toContain('Der Dunkelmodus ist ')
    expect(doc?.type).toBe('doc')
  })

  it('keeps a stored document as it is', () => {
    const stored = { type: 'doc', content: [{ type: 'paragraph' }] }
    expect(editorContentJson(stored, 'other text')).toBe(stored)
  })

  it('opens an entry with no text empty', () => {
    expect(editorContentJson(null, '')).toBeNull()
    expect(editorContentJson(undefined, '   ')).toBeNull()
  })
})
