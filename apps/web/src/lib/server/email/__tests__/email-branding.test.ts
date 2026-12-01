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

const { getWorkspaceSettingsRow, warn, error, getS3Object, writeMetadataKey } = vi.hoisted(() => ({
  getWorkspaceSettingsRow: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  getS3Object: vi.fn(),
  writeMetadataKey: vi.fn(),
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({ getWorkspaceSettingsRow }))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ warn, error, info: vi.fn(), debug: vi.fn() }) },
}))
vi.mock('@/lib/server/storage/s3', () => ({
  getEmailSafeUrl: (key: string | null | undefined) =>
    key ? `https://acme.example.com/api/storage/${key}?email=1` : null,
  getS3Object,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeMetadataKey,
}))

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveWorkspaceEmailBranding } from '../email-branding'

const DEFAULT_LOOK = {
  wordmarkUrl: null,
  logoUrl: null,
  workspaceName: null,
  palette: null,
  paleLogoUrls: [],
  footerText: null,
}

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', 'logos', name))
/** A stored object as the storage layer hands it over: a byte stream. */
const object = (name: string) => ({
  contentType: 'image/png',
  body: new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(fixture(name)))
      controller.close()
    },
  }),
})
const url = (key: string) => `https://acme.example.com/api/storage/${key}?email=1`

const row = (overrides: Record<string, unknown> = {}) => ({
  name: 'Acme Inc',
  logoKey: 'logos/2026/11/a-logo.png',
  headerDisplayMode: 'logo_and_name',
  headerLogoKey: 'header-logos/2026/11/w.png',
  brandingConfig: null,
  metadata: null,
  ...overrides,
})

beforeEach(() => {
  getWorkspaceSettingsRow.mockReset()
  warn.mockReset()
  error.mockReset()
  getS3Object.mockReset()
  writeMetadataKey.mockReset()
  // Every logo reads as a dark one unless a case says otherwise.
  getS3Object.mockImplementation(async () => object('dark-on-transparent.png'))
  writeMetadataKey.mockResolvedValue(undefined)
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
      paleLogoUrls: [],
      footerText: '',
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
        paleLogoUrls: [],
        footerText: '',
      })
    }
  })

  it('carries the footer text saved on the Sender tab', async () => {
    getWorkspaceSettingsRow.mockResolvedValue(
      row({ metadata: JSON.stringify({ emailSettings: { footer: 'Acme Ltd, 1 High St' } }) })
    )
    expect((await resolveWorkspaceEmailBranding()).footerText).toBe('Acme Ltd, 1 High St')
  })

  it('is the default look, without logging, when no settings row is in scope', async () => {
    getWorkspaceSettingsRow.mockResolvedValue(null)
    expect(await resolveWorkspaceEmailBranding()).toEqual(DEFAULT_LOOK)
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  describe('logos too pale for the white email card', () => {
    const WORDMARK = 'header-logos/2026/11/w.png'
    const SQUARE = 'logos/2026/11/a-logo.png'
    const custom = (overrides: Record<string, unknown> = {}) =>
      row({ headerDisplayMode: 'custom_logo', ...overrides })
    /** What the background write would store, given what is stored now. */
    const savedFrom = async (stored: string | null) => {
      await vi.waitFor(() => expect(writeMetadataKey).toHaveBeenCalledTimes(1))
      const [key, value] = writeMetadataKey.mock.calls[0]!
      expect(key).toBe('emailLogoTones')
      return (value as (s: string | null) => unknown)(stored)
    }

    it('judges each logo once from its pixels and lists the pale one', async () => {
      getS3Object.mockImplementation(async (key: string) =>
        object(key === WORDMARK ? 'white-on-transparent.png' : 'dark-on-transparent.png')
      )
      getWorkspaceSettingsRow.mockResolvedValue(custom())
      const branding = await resolveWorkspaceEmailBranding()
      expect(branding.paleLogoUrls).toEqual([url(WORDMARK)])
      expect(getS3Object.mock.calls.map((c) => c[0]).sort()).toEqual([WORDMARK, SQUARE].sort())
      // The verdicts are kept for the logos in use; a verdict for an old logo goes.
      expect(
        await savedFrom(JSON.stringify({ emailLogoTones: { 'logos/old.png': 'pale' } }))
      ).toEqual({ [WORDMARK]: 'pale', [SQUARE]: 'shows' })
    })

    it('uses a stored verdict without reading the image again', async () => {
      getWorkspaceSettingsRow.mockResolvedValue(
        custom({
          metadata: JSON.stringify({ emailLogoTones: { [WORDMARK]: 'shows', [SQUARE]: 'pale' } }),
        })
      )
      const branding = await resolveWorkspaceEmailBranding()
      expect(branding.paleLogoUrls).toEqual([url(SQUARE)])
      expect(getS3Object).not.toHaveBeenCalled()
      expect(writeMetadataKey).not.toHaveBeenCalled()
    })

    it('never reads an SVG logo, which emails do not show anyway', async () => {
      getWorkspaceSettingsRow.mockResolvedValue(
        custom({
          headerLogoKey: 'header-logos/2026/11/w.svg',
          metadata: JSON.stringify({ emailLogoTones: { [SQUARE]: 'shows' } }),
        })
      )
      expect((await resolveWorkspaceEmailBranding()).paleLogoUrls).toEqual([])
      expect(getS3Object).not.toHaveBeenCalled()
    })

    it('does not judge the wordmark when the portal header does not show it', async () => {
      getWorkspaceSettingsRow.mockResolvedValue(row())
      await resolveWorkspaceEmailBranding()
      expect(getS3Object.mock.calls.map((c) => c[0])).toEqual([SQUARE])
    })

    it('shows the logo when the image cannot be fetched, and notes when it tried', async () => {
      getS3Object.mockRejectedValue(new Error('storage down'))
      getWorkspaceSettingsRow.mockResolvedValue(custom())
      const before = Date.now()
      expect((await resolveWorkspaceEmailBranding()).paleLogoUrls).toEqual([])
      expect(warn).toHaveBeenCalled()
      const saved = (await savedFrom(null)) as Record<string, { failedAt: string }>
      expect(Object.keys(saved).sort()).toEqual([WORDMARK, SQUARE].sort())
      for (const entry of Object.values(saved))
        expect(Date.parse(entry.failedAt)).toBeGreaterThanOrEqual(before - 1000)
    })

    it('does not read an image again soon after a failed read, but does hours later', async () => {
      const failedAt = (msAgo: number) => ({ failedAt: new Date(Date.now() - msAgo).toISOString() })
      const HOUR = 60 * 60 * 1000
      getWorkspaceSettingsRow.mockResolvedValue(
        custom({
          metadata: JSON.stringify({
            emailLogoTones: { [WORDMARK]: failedAt(HOUR), [SQUARE]: failedAt(7 * HOUR) },
          }),
        })
      )
      expect((await resolveWorkspaceEmailBranding()).paleLogoUrls).toEqual([])
      expect(getS3Object.mock.calls.map((c) => c[0])).toEqual([SQUARE])
    })

    it('stores an image it cannot judge as unknown, so it is not read on every send', async () => {
      getS3Object.mockImplementation(async () => object('white-on-transparent.webp'))
      getWorkspaceSettingsRow.mockResolvedValue(custom())
      expect((await resolveWorkspaceEmailBranding()).paleLogoUrls).toEqual([])
      expect(await savedFrom(null)).toEqual({ [WORDMARK]: 'unknown', [SQUARE]: 'unknown' })
    })

    it('still sends when the verdicts cannot be saved', async () => {
      getS3Object.mockImplementation(async () => object('white-on-transparent.png'))
      writeMetadataKey.mockRejectedValue(new Error('row locked'))
      getWorkspaceSettingsRow.mockResolvedValue(row())
      expect((await resolveWorkspaceEmailBranding()).paleLogoUrls).toEqual([url(SQUARE)])
      await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    })
  })

  it('falls back to the default look, with a warning, when the settings read fails', async () => {
    getWorkspaceSettingsRow.mockRejectedValue(new Error('settings unavailable'))
    await expect(resolveWorkspaceEmailBranding()).resolves.toEqual(DEFAULT_LOOK)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
