/**
 * Each send reads the workspace brand from one cached settings row: the main
 * colour as an email palette, the square logo, the portal wordmark and the
 * workspace name. No row in scope (a pooled send outside any workspace) is the
 * default look, quietly; a failed read never fails the send either.
 *
 * Only the settings row source and the logger are stood in for: the real
 * findSettingsCached and parseJsonOrNull run.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getWorkspaceSettingsRow, warn, error } = vi.hoisted(() => ({
  getWorkspaceSettingsRow: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({ getWorkspaceSettingsRow }))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ warn, error, info: vi.fn(), debug: vi.fn() }) },
}))
vi.mock('@/lib/server/storage/s3', () => ({
  getEmailSafeUrl: (key: string | null | undefined) =>
    key ? `https://acme.example.com/api/storage/${key}?email=1` : null,
}))

import { resolveWorkspaceEmailBranding } from '../email-branding'

const DEFAULT_LOOK = { wordmarkUrl: null, logoUrl: null, workspaceName: null, palette: null }

const row = (overrides: Record<string, unknown> = {}) => ({
  name: 'Acme Inc',
  logoKey: 'logos/2026/11/a-logo.png',
  headerDisplayMode: 'logo_and_name',
  headerLogoKey: 'header-logos/2026/11/w.png',
  brandingConfig: null,
  ...overrides,
})

beforeEach(() => {
  getWorkspaceSettingsRow.mockReset()
  warn.mockReset()
  error.mockReset()
})

describe('resolveWorkspaceEmailBranding', () => {
  it('turns the stored theme into hex colours, with the square logo and the name', async () => {
    getWorkspaceSettingsRow.mockResolvedValue(
      row({
        brandingConfig: JSON.stringify({
          themeMode: 'user',
          buttonShape: 'corners',
          light: { primary: '#2563eb', radius: '0.25rem' },
        }),
      })
    )
    const branding = await resolveWorkspaceEmailBranding()
    expect(branding).toEqual({
      // The wordmark shows only when the portal header shows the custom logo.
      wordmarkUrl: null,
      logoUrl: 'https://acme.example.com/api/storage/logos/2026/11/a-logo.png?email=1',
      workspaceName: 'Acme Inc',
      palette: {
        primary: '#2563eb',
        primaryInk: '#fafafa',
        link: '#2563eb',
        radiusPx: 4,
        buttonShape: 'rounded',
      },
    })
    expect(getWorkspaceSettingsRow).toHaveBeenCalledTimes(1)
  })

  it('keeps the wordmark in custom-logo mode', async () => {
    getWorkspaceSettingsRow.mockResolvedValue(row({ headerDisplayMode: 'custom_logo' }))
    const branding = await resolveWorkspaceEmailBranding()
    expect(branding.wordmarkUrl).toBe(
      'https://acme.example.com/api/storage/header-logos/2026/11/w.png?email=1'
    )
  })

  it('has no palette for a workspace with no theme, or a theme that is not JSON', async () => {
    for (const brandingConfig of [null, '{"themeMode":"light"}', 'not json']) {
      getWorkspaceSettingsRow.mockResolvedValue(
        row({ brandingConfig, logoKey: null, headerLogoKey: null })
      )
      expect(await resolveWorkspaceEmailBranding()).toEqual({
        wordmarkUrl: null,
        logoUrl: null,
        workspaceName: 'Acme Inc',
        palette: null,
      })
    }
  })

  it('is the default look, without logging, when no settings row is in scope', async () => {
    getWorkspaceSettingsRow.mockResolvedValue(null)
    expect(await resolveWorkspaceEmailBranding()).toEqual(DEFAULT_LOOK)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to the default look, with a warning, when the settings read fails', async () => {
    getWorkspaceSettingsRow.mockRejectedValue(new Error('settings unavailable'))
    await expect(resolveWorkspaceEmailBranding()).resolves.toEqual(DEFAULT_LOOK)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
