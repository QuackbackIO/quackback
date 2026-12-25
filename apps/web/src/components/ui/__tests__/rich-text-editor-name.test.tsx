// @vitest-environment happy-dom
/**
 * A host can give the writing surface an accessible name; a placeholder is
 * only a hint and is not one.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const { RichTextEditor } = await import('../rich-text-editor')

afterEach(cleanup)

describe('RichTextEditor accessible name', () => {
  it('names the textbox from ariaLabel', async () => {
    render(<RichTextEditor placeholder="Message..." ariaLabel="Message" />)
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy()
  })

  it('adds no name when none is given', async () => {
    const { container } = render(<RichTextEditor placeholder="Message..." />)
    const surface = await screen.findByRole('textbox')
    expect(surface.hasAttribute('aria-label')).toBe(false)
    expect(container.querySelector('[aria-label="Message"]')).toBeNull()
  })
})
