// @vitest-environment happy-dom
/**
 * A host can name the language an editor's text is written in. The writing
 * surface takes that language and its direction; the toolbar keeps the
 * page's own direction.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

const { RichTextEditor } = await import('../rich-text-editor')

afterEach(cleanup)

const surface = (container: HTMLElement) => container.querySelector('.ProseMirror')

describe('RichTextEditor language', () => {
  it('sets the language and direction on the writing surface only', async () => {
    const { container } = render(
      <RichTextEditor value="مرحبا" lang="ar" dir="rtl" toolbarPosition="bottom" />
    )
    await waitFor(() => expect(surface(container)).not.toBeNull())
    expect(surface(container)?.getAttribute('lang')).toBe('ar')
    expect(surface(container)?.getAttribute('dir')).toBe('rtl')
    expect((await screen.findByRole('button', { name: 'Undo' })).closest('[dir]')).toBeNull()
  })

  it('leaves the surface to the page when no language is given', async () => {
    const { container } = render(<RichTextEditor value="Hello" />)
    await waitFor(() => expect(surface(container)).not.toBeNull())
    expect(surface(container)?.hasAttribute('lang')).toBe(false)
    expect(surface(container)?.hasAttribute('dir')).toBe(false)
  })
})
