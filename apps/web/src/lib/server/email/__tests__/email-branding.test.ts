/**
 * Each send reads the workspace brand: the main colour as an email palette,
 * the square logo, the portal wordmark and the workspace name. A failed read
 * never fails the send; the email goes out in the default look.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getBrandingConfig = vi.fn()
const findSettingsCached = vi.fn()

vi.mock('@/lib/server/domains/settings/settings.media', () => ({ getBrandingConfig }))
vi.mock('@/lib/server/domains/settings/settings.helpers', () => ({ findSettingsCached }))
vi.mock('@/lib/server/storage/s3', () => ({
  getEmailSafeUrl: (key: string | null | undefined) =>
    key ? `https://acme.example.com/api/storage/${key}?email=1` : null,
}))

import { resolveWorkspaceEmailBranding } from '../email-branding'

const ROW = {
  name: 'Acme Inc',
  logoKey: 'logos/2026/11/a-logo.png',
  headerDisplayMode: 'logo_and_name',
  headerLogoKey: 'header-logos/2026/11/w.png',
}

beforeEach(() => {
  getBrandingConfig.mockReset()
  findSettingsCached.mockReset()
})

describe('resolveWorkspaceEmailBranding', () => {
  it('turns the brand into hex colours, the square logo and the name', async () => {
    getBrandingConfig.mockResolvedValue({
      themeMode: 'user',
      buttonShape: 'corners',
      light: { primary: 'oklch(0.55 0.2 260)', radius: '0.25rem' },
    })
    findSettingsCached.mockResolvedValue(ROW)
    const branding = await resolveWorkspaceEmailBranding()
    expect(branding.workspaceName).toBe('Acme Inc')
    expect(branding.logoUrl).toBe(
      'https://acme.example.com/api/storage/logos/2026/11/a-logo.png?email=1'
    )
    // The wordmark shows only when the portal header shows the custom logo.
    expect(branding.wordmarkUrl).toBeNull()
    expect(branding.palette).toMatchObject({ radiusPx: 4, buttonShape: 'rounded' })
    expect(branding.palette!.primary).toMatch(/^#[0-9a-f]{6}$/)
    expect(branding.palette!.primaryInk).toMatch(/^#[0-9a-f]{6}$/)
    expect(branding.palette!.link).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('keeps the wordmark in custom-logo mode', async () => {
    getBrandingConfig.mockResolvedValue({})
    findSettingsCached.mockResolvedValue({ ...ROW, headerDisplayMode: 'custom_logo' })
    const branding = await resolveWorkspaceEmailBranding()
    expect(branding.wordmarkUrl).toBe(
      'https://acme.example.com/api/storage/header-logos/2026/11/w.png?email=1'
    )
  })

  it('has no palette and no logo for a workspace with neither', async () => {
    getBrandingConfig.mockResolvedValue({ themeMode: 'light' })
    findSettingsCached.mockResolvedValue({ ...ROW, logoKey: null, headerLogoKey: null })
    expect(await resolveWorkspaceEmailBranding()).toEqual({
      wordmarkUrl: null,
      logoUrl: null,
      workspaceName: 'Acme Inc',
      palette: null,
    })
  })

  it('falls back to the default look when the brand cannot be read', async () => {
    getBrandingConfig.mockRejectedValue(new Error('settings unavailable'))
    findSettingsCached.mockResolvedValue(ROW)
    await expect(resolveWorkspaceEmailBranding()).resolves.toEqual({
      wordmarkUrl: null,
      logoUrl: null,
      workspaceName: null,
      palette: null,
    })
  })

  it('falls back to the default look when the workspace settings are missing', async () => {
    getBrandingConfig.mockResolvedValue({ light: { primary: '#2563eb' } })
    findSettingsCached.mockResolvedValue(null)
    await expect(resolveWorkspaceEmailBranding()).resolves.toEqual({
      wordmarkUrl: null,
      logoUrl: null,
      workspaceName: null,
      palette: null,
    })
  })
})
