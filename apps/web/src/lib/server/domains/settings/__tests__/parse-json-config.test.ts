import { describe, it, expect } from 'vitest'
import { parseJsonConfig, parsePortalConfig, parseWidgetConfig } from '../settings.helpers'
import {
  DEFAULT_AUTH_CONFIG,
  DEFAULT_PORTAL_CONFIG,
  DEFAULT_WIDGET_CONFIG,
  workspaceAllowsAnonymous,
  type PublicPortalConfig,
} from '../settings.types'

describe('DEFAULT_PORTAL_CONFIG', () => {
  it('DEFAULT_PORTAL_CONFIG carries a moderationDefault of none with holds off and decision emails on', () => {
    expect(DEFAULT_PORTAL_CONFIG.moderationDefault).toEqual({
      requireApproval: 'none',
      holdImages: false,
      holdLinks: false,
      emailDecisions: true,
    })
  })

  it('DEFAULT_PORTAL_CONFIG has widgetSignIn defaulting to false', () => {
    expect(DEFAULT_PORTAL_CONFIG.access?.widgetSignIn).toBe(false)
  })
})

describe('PublicPortalConfig.portalAccess', () => {
  it('portalAccess shape includes widgetSignIn', () => {
    // Verify the type carries widgetSignIn (build-time type assertion via satisfies)
    const cfg = {
      features: DEFAULT_PORTAL_CONFIG.features,
      openSignup: true,
      portalAccess: { isPrivate: true, widgetSignIn: false },
    } satisfies PublicPortalConfig
    expect(cfg.portalAccess?.isPrivate).toBe(true)
    expect(cfg.portalAccess?.widgetSignIn).toBe(false)
  })

  it('portalAccess.widgetSignIn is boolean', () => {
    const cfg: PublicPortalConfig = {
      features: DEFAULT_PORTAL_CONFIG.features,
      openSignup: true,
      portalAccess: { isPrivate: false, widgetSignIn: true },
    }
    expect(typeof cfg.portalAccess?.widgetSignIn).toBe('boolean')
    expect(cfg.portalAccess?.widgetSignIn).toBe(true)
  })
})

describe('parseJsonConfig', () => {
  it('returns default when json is null', () => {
    const result = parseJsonConfig(null, DEFAULT_PORTAL_CONFIG)
    expect(result).toEqual(DEFAULT_PORTAL_CONFIG)
  })

  it('returns default when json is invalid', () => {
    const result = parseJsonConfig('not valid json', DEFAULT_PORTAL_CONFIG)
    expect(result).toEqual(DEFAULT_PORTAL_CONFIG)
  })

  it('deep merges nested objects instead of replacing them', () => {
    // Stored authConfig only has email enabled — password key is missing
    const stored = JSON.stringify({
      oauth: { email: true },
    })

    const result = parseJsonConfig(stored, DEFAULT_AUTH_CONFIG)

    // password should be preserved from the default (true)
    expect(result.oauth.password).toBe(true)
    // email should come from stored config
    expect(result.oauth.email).toBe(true)
    // openSignup should be preserved from the default
    expect(result.openSignup).toBe(DEFAULT_AUTH_CONFIG.openSignup)
  })

  it('stored values override defaults for nested keys', () => {
    const stored = JSON.stringify({
      oauth: { password: false, email: true },
    })

    const result = parseJsonConfig(stored, DEFAULT_AUTH_CONFIG)

    expect(result.oauth.password).toBe(false)
    expect(result.oauth.email).toBe(true)
    // google/github preserved from defaults
    expect(result.oauth.google).toBe(true)
    expect(result.oauth.github).toBe(true)
  })

  it('portalConfig deep merges nested features', () => {
    const stored = JSON.stringify({
      features: { allowAnonymous: false },
    })

    const result = parseJsonConfig(stored, DEFAULT_PORTAL_CONFIG)

    // Explicit override
    expect(result.features.allowAnonymous).toBe(false)
    // Rest of features preserved from defaults
    expect(result.features.allowEditAfterEngagement).toBe(false)
  })

  it('handles flat configs (no nested objects)', () => {
    const stored = JSON.stringify({ enabled: true })

    const result = parseJsonConfig(stored, DEFAULT_WIDGET_CONFIG)

    expect(result.enabled).toBe(true)
    expect(result.tabs?.home).toBe(true)
  })

  it('preserves default authConfig.oauth.password when stored oauth omits it (bug fix)', () => {
    // This is the exact scenario that caused the bug:
    // DB stored oauth without password key, shallow merge lost the default
    const stored = JSON.stringify({
      oauth: { email: true, google: false, github: false },
    })

    const result = parseJsonConfig(stored, DEFAULT_AUTH_CONFIG)

    // password must be true from defaults — this is what the toggle displays
    expect(result.oauth.password).toBe(true)
    // Count of enabled methods must be >= 2 so email isn't the "last" one
    const enabledCount = Object.values(result.oauth).filter(Boolean).length
    expect(enabledCount).toBeGreaterThanOrEqual(2)
  })
})

describe('parsePortalConfig anonymous switch', () => {
  it('reads the switch as the gates do: on only when stored as on', () => {
    expect(parsePortalConfig(JSON.stringify({ openSignup: true })).features.allowAnonymous).toBe(
      false
    )
    expect(parsePortalConfig(null).features.allowAnonymous).toBe(false)
    expect(
      parsePortalConfig(JSON.stringify({ features: { allowAnonymous: true } })).features
        .allowAnonymous
    ).toBe(true)
  })
})

describe('workspaceAllowsAnonymous', () => {
  it('allows anonymous only when the flag is explicitly true (string config)', () => {
    expect(workspaceAllowsAnonymous(JSON.stringify({ features: { allowAnonymous: true } }))).toBe(
      true
    )
  })

  it('allows anonymous when the flag is explicitly true (object config)', () => {
    expect(workspaceAllowsAnonymous({ features: { allowAnonymous: true } })).toBe(true)
  })

  it('fails closed when the flag is false, missing, or the config is null/undefined', () => {
    expect(workspaceAllowsAnonymous(JSON.stringify({ features: { allowAnonymous: false } }))).toBe(
      false
    )
    expect(workspaceAllowsAnonymous(JSON.stringify({ features: {} }))).toBe(false)
    expect(workspaceAllowsAnonymous(null)).toBe(false)
    expect(workspaceAllowsAnonymous(undefined)).toBe(false)
  })

  it('fails closed on an empty string (a live portal_config state, see migration 0084) instead of throwing', () => {
    // Pre-0084 / restored-backup rows can carry '' rather than NULL; the gate
    // must deny, not 500. Every other portal-config parse site try/catches.
    expect(() => workspaceAllowsAnonymous('')).not.toThrow()
    expect(workspaceAllowsAnonymous('')).toBe(false)
  })

  it('fails closed on malformed JSON instead of throwing', () => {
    expect(() => workspaceAllowsAnonymous('{ not valid json')).not.toThrow()
    expect(workspaceAllowsAnonymous('{ not valid json')).toBe(false)
  })
})

describe('parseWidgetConfig', () => {
  it('uses the new defaults for a blank blob', () => {
    expect(parseWidgetConfig(null).tabs?.messenger).toBe(true)
    expect(parseWidgetConfig(null).tabs?.tickets).toBe(true)
    expect(parseWidgetConfig(null).tabs?.changelog).toBe(true)
    expect(parseWidgetConfig(null).messenger?.assistant?.respond).toBe(true)
  })

  it('keeps missing messenger, changelog, and respond keys off on a stored config', () => {
    const result = parseWidgetConfig(JSON.stringify({ enabled: true, tabs: { feedback: true } }))
    expect(result.enabled).toBe(true)
    expect(result.tabs?.feedback).toBe(true)
    expect(result.tabs?.messenger).toBe(false)
    expect(result.tabs?.changelog).toBe(false)
    expect(result.messenger?.assistant?.respond).toBe(false)
  })
})

describe('parsePortalConfig', () => {
  it('uses portal chats on for a blank blob', () => {
    expect(parsePortalConfig(null).support?.enabled).toBe(true)
  })

  it('keeps missing portal chats off on a stored config', () => {
    expect(
      parsePortalConfig(JSON.stringify({ features: { allowAnonymous: true } })).support?.enabled
    ).toBe(false)
  })
})

describe('Stored portal policy', () => {
  it.each([
    '{',
    '[]',
    'true',
    '"private"',
    '{"access":"private"}',
    '{"access":{"visibility":"closed"}}',
    '{"access":{"widgetSignIn":"false"}}',
  ])('refuses malformed saved settings (%#)', (raw) => {
    expect(() => parsePortalConfig(raw)).toThrow(/unreadable/)
  })
  it('keeps the public default for an unconfigured portal', () => {
    for (const raw of [null, '', '{}', 'null'])
      expect(parsePortalConfig(raw).access?.visibility ?? 'public').toBe('public')
  })
})
