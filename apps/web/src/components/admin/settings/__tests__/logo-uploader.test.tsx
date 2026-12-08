// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

let logoUrl: string | null = null

vi.mock('@/lib/client/hooks/use-settings-queries', () => ({
  useSettingsLogo: () => ({ data: { url: logoUrl } }),
}))
vi.mock('@/lib/client/mutations/settings', () => ({
  useUploadWorkspaceLogo: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteWorkspaceLogo: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('@/components/ui/image-cropper', () => ({ ImageCropper: () => null }))

const { LogoUploader } = await import('../logo-uploader')

const scrollIntoView = vi.fn()

beforeEach(() => {
  logoUrl = null
  scrollIntoView.mockReset()
  Element.prototype.scrollIntoView = scrollIntoView
})
afterEach(cleanup)

describe('LogoUploader', () => {
  it('shows an Upload icon control at rest when there is no icon', () => {
    renderInEnglish(<LogoUploader workspaceName="Fernhill" />)
    const control = screen.getByRole('button', { name: 'Upload icon' })
    expect(control.className).not.toContain('opacity-0')
    expect(control.textContent).toBe('Upload icon')
  })

  it('offers Change once an icon is set', () => {
    logoUrl = 'https://example.com/logo.png'
    renderInEnglish(<LogoUploader workspaceName="Fernhill" />)
    expect(screen.getByRole('button', { name: 'Change icon' }).textContent).toBe('Change')
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })

  it('brings itself into view and highlights when asked to focus', () => {
    const { container } = renderInEnglish(<LogoUploader workspaceName="Fernhill" focus />)
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[data-logo-highlight="true"]')).toBeTruthy()
  })

  it('stays put and unhighlighted otherwise', () => {
    const { container } = renderInEnglish(<LogoUploader workspaceName="Fernhill" />)
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(container.querySelector('[data-logo-highlight="true"]')).toBeNull()
  })
})
