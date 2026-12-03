import { describe, expect, it } from 'vitest'
import { ValidationError } from '@/lib/shared/errors'
import {
  NEW_MONITOR_SETTINGS,
  heartbeatGraceSeconds,
  resolveMonitorSettings,
  type MonitorSettingsContext,
  type StoredMonitorSettings,
} from '../status.monitor-config'
import type { MonitorSource } from '../status.monitor-sources'

function source(id: string, overrides: Partial<MonitorSource> = {}): MonitorSource {
  return {
    id,
    kind: 'probe',
    label: null,
    region: null,
    enabled: true,
    shardCount: 1,
    breakerOpenUntil: null,
    ...overrides,
  }
}

const ONE = [source('builtin')]
const THREE = [source('loc_a'), source('loc_b'), source('loc_c')]

function ctx(overrides: Partial<MonitorSettingsContext> = {}): MonitorSettingsContext {
  return {
    limits: { minStatusMonitorIntervalSeconds: 60, maxStatusMonitorLocations: 1 },
    sources: ONE,
    storedSecrets: null,
    ...overrides,
  }
}

const HTTP: StoredMonitorSettings = {
  ...NEW_MONITOR_SETTINGS,
  checkType: 'http',
  checkConfig: { url: 'https://example.com/health' },
  intervalSeconds: 60,
}

function refusal(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError)
    return (error as Error).message
  }
  throw new Error('expected a refusal')
}

describe('resolveMonitorSettings: create', () => {
  it('a manual monitor keeps the defaults and is not checked', () => {
    const out = resolveMonitorSettings(NEW_MONITOR_SETTINGS, {}, ctx())
    expect(out.checked).toBe(false)
    expect(out.checkChanged).toBe(false)
    expect(out.values.intervalSeconds).toBeNull()
  })

  it('an HTTP monitor gets the default interval and stores the check without secrets', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      {
        checkType: 'http',
        check: {
          url: 'https://example.com/health',
          expectedStatus: ['2xx', 301],
          certExpiryWarnDays: [3, 14, 3],
        },
        secretHeaders: [{ name: 'Authorization', value: 'Bearer s3cret' }],
      },
      ctx()
    )
    expect(out.checked).toBe(true)
    expect(out.checkChanged).toBe(true)
    expect(out.values.intervalSeconds).toBe(60)
    expect(out.values.checkConfig).toEqual({
      url: 'https://example.com/health',
      expectedStatus: ['2xx', 301],
      certExpiryWarnDays: [14, 3],
    })
    expect(JSON.stringify(out.values)).not.toContain('s3cret')
    expect(out.secrets).toEqual({ headers: [{ name: 'Authorization', value: 'Bearer s3cret' }] })
  })

  it('a keyword match is case-insensitive unless told otherwise', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      {
        checkType: 'keyword',
        check: { url: 'https://example.com', keyword: { text: 'OK', mode: 'present' } },
      },
      ctx()
    )
    expect(out.values.checkConfig?.keyword).toEqual({
      text: 'OK',
      mode: 'present',
      caseInsensitive: true,
    })
  })

  it('refuses a Keyword monitor without a keyword, a missing URL and a bad URL', () => {
    expect(
      refusal(() =>
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          { checkType: 'keyword', check: { url: 'https://example.com' } },
          ctx()
        )
      )
    ).toMatch(/needs a keyword/)
    expect(
      refusal(() => resolveMonitorSettings(NEW_MONITOR_SETTINGS, { checkType: 'http' }, ctx()))
    ).toMatch(/Enter the URL/)
    expect(
      refusal(() =>
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          { checkType: 'http', check: { url: 'ftp://example.com' } },
          ctx()
        )
      )
    ).toMatch(/http:\/\/ or https:\/\//)
    expect(
      refusal(() =>
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          {
            checkType: 'keyword',
            check: {
              url: 'https://example.com',
              method: 'HEAD',
              keyword: { text: 'x', mode: 'present' },
            },
          },
          ctx()
        )
      )
    ).toMatch(/HEAD/)
  })

  it('refuses an interval below the plan floor, naming it', () => {
    expect(
      refusal(() =>
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          { checkType: 'http', check: { url: 'https://example.com' }, intervalSeconds: 30 },
          ctx()
        )
      )
    ).toBe('The monitoring interval must be at least 60 seconds on your plan.')
    const ok = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      { checkType: 'http', check: { url: 'https://example.com' }, intervalSeconds: 30 },
      ctx({ limits: { minStatusMonitorIntervalSeconds: 30, maxStatusMonitorLocations: 1 } })
    )
    expect(ok.values.intervalSeconds).toBe(30)
  })

  it('refuses an escalation window shorter than 2 intervals', () => {
    const edit = {
      checkType: 'http' as const,
      check: { url: 'https://example.com' },
      intervalSeconds: 600,
    }
    expect(refusal(() => resolveMonitorSettings(NEW_MONITOR_SETTINGS, edit, ctx()))).toMatch(
      /2 monitoring intervals \(20 minutes\)/
    )
    expect(
      resolveMonitorSettings(NEW_MONITOR_SETTINGS, { ...edit, escalationMinutes: 20 }, ctx()).values
        .escalationMinutes
    ).toBe(20)
  })
})

describe('resolveMonitorSettings: locations', () => {
  it('with one location, sources and quorum are fixed', () => {
    expect(
      refusal(() => resolveMonitorSettings(HTTP, { checkSources: ['builtin'] }, ctx()))
    ).toMatch(/one location/)
    expect(refusal(() => resolveMonitorSettings(HTTP, { downQuorum: 2 }, ctx()))).toMatch(
      /one location/
    )
    expect(resolveMonitorSettings(HTTP, { downQuorum: 1 }, ctx()).values.downQuorum).toBe(1)
  })

  it('three locations on a plan that allows one count as one', () => {
    expect(
      refusal(() =>
        resolveMonitorSettings(HTTP, { checkSources: ['loc_a'] }, ctx({ sources: THREE }))
      )
    ).toMatch(/one location/)
  })

  it('with several locations, checks the list, the plan cap and the quorum', () => {
    const many = ctx({
      sources: [...THREE, source('loc_d', { enabled: false })],
      limits: { minStatusMonitorIntervalSeconds: 60, maxStatusMonitorLocations: 2 },
    })
    expect(
      resolveMonitorSettings(HTTP, { checkSources: ['loc_a', 'loc_b'], downQuorum: 2 }, many).values
    ).toMatchObject({ checkSources: ['loc_a', 'loc_b'], downQuorum: 2 })
    expect(refusal(() => resolveMonitorSettings(HTTP, { checkSources: [] }, many))).toMatch(
      /at least one location/
    )
    expect(refusal(() => resolveMonitorSettings(HTTP, { checkSources: ['loc_d'] }, many))).toMatch(
      /loc_d is not available/
    )
    // Every location (null) is the first two the plan allows, so a create
    // that names no locations is never refused.
    expect(
      resolveMonitorSettings(HTTP, { checkSources: null, downQuorum: 2 }, many).values
    ).toMatchObject({ checkSources: null, downQuorum: 2 })
    expect(
      refusal(() => resolveMonitorSettings(HTTP, { checkSources: null, downQuorum: 3 }, many))
    ).toMatch(/between 1 and 2/)
    expect(
      refusal(() =>
        resolveMonitorSettings(HTTP, { checkSources: ['loc_a', 'loc_b', 'loc_c'] }, many)
      )
    ).toMatch(/at most 2 locations/)
    expect(
      refusal(() =>
        resolveMonitorSettings(HTTP, { checkSources: ['loc_a', 'loc_b'], downQuorum: 3 }, many)
      )
    ).toMatch(/between 1 and 2/)
  })
})

describe('resolveMonitorSettings: what counts as a check change', () => {
  it('names, visibility, publish settings, interval and certificate do not', () => {
    const out = resolveMonitorSettings(
      HTTP,
      {
        publicName: 'API',
        visibility: 'hidden',
        publishMode: 'post_automatically',
        escalationMinutes: 30,
        downStatus: 'partial_outage',
        intervalSeconds: 120,
        slowThresholdMs: 2000,
        slowAsDegraded: true,
        showResponseTime: true,
        check: { url: 'https://example.com/health', certExpiryWarnDays: [7] },
      },
      ctx()
    )
    expect(out.checkChanged).toBe(false)
    expect(out.values.showResponseTime).toBe(true)
    // Left out of an edit, the stored choice stays.
    expect(resolveMonitorSettings(HTTP, {}, ctx()).values.showResponseTime).toBe(false)
  })

  it.each([
    ['the URL', { check: { url: 'https://example.com/other' } }],
    ['the method', { check: { url: 'https://example.com/health', method: 'HEAD' as const } }],
    ['the expected codes', { check: { url: 'https://example.com/health', expectedStatus: [204] } }],
    ['the timeout', { check: { url: 'https://example.com/health', timeoutMs: 5000 } }],
    [
      'a plain header',
      { check: { url: 'https://example.com/health', headers: [{ name: 'X-A', value: '1' }] } },
    ],
    ['a secret header', { secretHeaders: [{ name: 'Authorization', value: 'Bearer x' }] }],
    ['the type', { checkType: 'manual' as const }],
  ])('%s does', (_what, edit) => {
    expect(resolveMonitorSettings(HTTP, edit, ctx()).checkChanged).toBe(true)
  })

  it('re-sending the same secret is not a change, and leaves the stored one sealed as it is', () => {
    const stored = { headers: [{ name: 'Authorization', value: 'Bearer x' }] }
    for (const header of [
      { name: 'Authorization' },
      { name: 'Authorization', value: 'Bearer x' },
    ]) {
      const out = resolveMonitorSettings(
        HTTP,
        { secretHeaders: [header] },
        ctx({ storedSecrets: stored })
      )
      expect(out.checkChanged).toBe(false)
      expect(out.secrets).toBeUndefined()
    }
    // Another spelling of the name is stored, but checks the same.
    const renamed = resolveMonitorSettings(
      HTTP,
      { secretHeaders: [{ name: 'authorization' }] },
      ctx({ storedSecrets: stored })
    )
    expect(renamed.checkChanged).toBe(false)
    expect(renamed.secrets).toEqual({ headers: [{ name: 'authorization', value: 'Bearer x' }] })
  })

  it('a manual monitor edited while manual is not a check change', () => {
    const manual = { ...HTTP, checkType: 'manual' as const }
    expect(
      resolveMonitorSettings(manual, { check: { url: 'https://example.com/x' } }, ctx())
        .checkChanged
    ).toBe(false)
  })
})

describe('resolveMonitorSettings: secrets', () => {
  const stored = { headers: [{ name: 'Authorization', value: 'Bearer x' }] }

  it('leaving secrets out keeps them; an empty list removes them', () => {
    expect(resolveMonitorSettings(HTTP, {}, ctx({ storedSecrets: stored })).secrets).toBeUndefined()
    expect(
      resolveMonitorSettings(HTTP, { secretHeaders: [] }, ctx({ storedSecrets: stored })).secrets
    ).toBeNull()
  })

  it('a credential header sent as a plain header is refused', () => {
    expect(
      refusal(() =>
        resolveMonitorSettings(
          HTTP,
          {
            check: {
              url: 'https://example.com/health',
              headers: [{ name: 'authorization', value: 'Bearer x' }],
            },
          },
          ctx()
        )
      )
    ).toMatch(/Add authorization as a secret header/)
  })

  it('a header kept by name must exist', () => {
    expect(
      refusal(() => resolveMonitorSettings(HTTP, { secretHeaders: [{ name: 'X-Key' }] }, ctx()))
    ).toMatch(/Enter a value for the secret header X-Key/)
  })

  it('moving the URL to another site needs the secrets entered again', () => {
    const moved = { check: { url: 'https://attacker.example.net/' } }
    expect(
      refusal(() => resolveMonitorSettings(HTTP, moved, ctx({ storedSecrets: stored })))
    ).toMatch(/another site/)
    expect(
      refusal(() =>
        resolveMonitorSettings(
          HTTP,
          { ...moved, secretHeaders: [{ name: 'Authorization' }] },
          ctx({ storedSecrets: stored })
        )
      )
    ).toMatch(/another site/)
    const reentered = resolveMonitorSettings(
      HTTP,
      { ...moved, secretHeaders: [{ name: 'Authorization', value: 'Bearer y' }] },
      ctx({ storedSecrets: stored })
    )
    expect(reentered.secrets).toEqual({ headers: [{ name: 'Authorization', value: 'Bearer y' }] })
    // The same site on another path keeps them.
    expect(
      resolveMonitorSettings(
        HTTP,
        { check: { url: 'https://example.com/other' } },
        ctx({ storedSecrets: stored })
      ).secrets
    ).toBeUndefined()
  })
})

describe('resolveMonitorSettings: visibility and segments', () => {
  it('segments alone move between Everyone and Segments', () => {
    expect(resolveMonitorSettings(HTTP, { segmentIds: ['seg_1'] }, ctx()).values).toMatchObject({
      visibility: 'segments',
      segmentIds: ['seg_1'],
    })
    const narrowed = { ...HTTP, visibility: 'segments' as const, segmentIds: ['seg_1'] }
    expect(resolveMonitorSettings(narrowed, { segmentIds: [] }, ctx()).values).toMatchObject({
      visibility: 'everyone',
      segmentIds: [],
    })
  })

  it('segments alone never unhide a hidden monitor', () => {
    const hidden = { ...HTTP, visibility: 'hidden' as const, segmentIds: ['seg_1'] }
    expect(resolveMonitorSettings(hidden, { segmentIds: [] }, ctx()).values).toMatchObject({
      visibility: 'hidden',
      segmentIds: [],
    })
  })

  it('Everyone clears segments; Segments needs one', () => {
    const narrowed = { ...HTTP, visibility: 'segments' as const, segmentIds: ['seg_1'] }
    expect(
      resolveMonitorSettings(narrowed, { visibility: 'everyone' }, ctx()).values.segmentIds
    ).toEqual([])
    expect(
      refusal(() =>
        resolveMonitorSettings(HTTP, { visibility: 'everyone', segmentIds: ['seg_1'] }, ctx())
      )
    ).toMatch(/Choose Segments/)
    expect(refusal(() => resolveMonitorSettings(HTTP, { visibility: 'segments' }, ctx()))).toMatch(
      /at least one segment/
    )
  })

  it('an empty public name falls back to the friendly name', () => {
    expect(resolveMonitorSettings(HTTP, { publicName: '  ' }, ctx()).values.publicName).toBeNull()
  })
})

describe('resolveMonitorSettings: a stored interval under a risen floor', () => {
  it('is left alone by an edit that does not set it', () => {
    const fast = { ...HTTP, intervalSeconds: 30 }
    expect(resolveMonitorSettings(fast, { publicName: 'API' }, ctx()).values.intervalSeconds).toBe(
      30
    )
  })
})

describe('resolveMonitorSettings: heartbeat', () => {
  const HEARTBEAT: StoredMonitorSettings = {
    ...NEW_MONITOR_SETTINGS,
    checkType: 'heartbeat',
    checkConfig: null,
    intervalSeconds: 3600,
  }

  it('needs no URL, takes its period as the interval, and waits the default grace', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      { checkType: 'heartbeat', intervalSeconds: 3600 },
      ctx()
    )
    expect(out.checked).toBe(true)
    expect(out.checkChanged).toBe(true)
    expect(out.values.intervalSeconds).toBe(3600)
    expect(out.values.checkConfig).toBeNull()
    expect(out.values.checkSources).toBeNull()
    expect(out.values.downQuorum).toBeNull()
    expect(heartbeatGraceSeconds(out.values)).toBe(360)
  })

  it('is not held to the two-interval escalation rule, since Down already waits the period', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      { checkType: 'heartbeat', intervalSeconds: 86_400, escalationMinutes: 5 },
      ctx()
    )
    expect(out.values.escalationMinutes).toBe(5)
  })

  it('stores a chosen grace period, and null goes back to the default', () => {
    const set = resolveMonitorSettings(HEARTBEAT, { graceSeconds: 900 }, ctx())
    expect(set.values.checkConfig).toEqual({ graceSeconds: 900 })
    expect(heartbeatGraceSeconds(set.values)).toBe(900)
    expect(set.checkChanged).toBe(false)

    const cleared = resolveMonitorSettings(set.values, { graceSeconds: null }, ctx())
    expect(cleared.values.checkConfig).toBeNull()
    expect(heartbeatGraceSeconds(cleared.values)).toBe(360)
  })

  it('waits at least a minute past a short period', () => {
    expect(heartbeatGraceSeconds({ ...HEARTBEAT, intervalSeconds: 60 })).toBe(60)
    expect(heartbeatGraceSeconds({ ...HEARTBEAT, intervalSeconds: 601 })).toBe(61)
  })

  it('refuses a period under the plan floor', () => {
    expect(
      refusal(() =>
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          { checkType: 'heartbeat', intervalSeconds: 30 },
          ctx()
        )
      )
    ).toMatch(/at least 60 seconds/)
  })

  it('a changed period does not reset the monitor', () => {
    const out = resolveMonitorSettings(HEARTBEAT, { intervalSeconds: 600 }, ctx())
    expect(out.checkChanged).toBe(false)
    expect(out.values.intervalSeconds).toBe(600)
  })

  it('refuses a grace period on a monitor that is not a heartbeat', () => {
    expect(refusal(() => resolveMonitorSettings(HTTP, { graceSeconds: 120 }, ctx()))).toMatch(
      /Only a Heartbeat monitor/
    )
  })

  it('refuses locations: a heartbeat is checked by its pings', () => {
    const three = ctx({
      sources: THREE,
      limits: { minStatusMonitorIntervalSeconds: 60, maxStatusMonitorLocations: 3 },
    })
    expect(
      refusal(() => resolveMonitorSettings(HEARTBEAT, { checkSources: ['loc_a'] }, three))
    ).toMatch(/pings/)
    expect(refusal(() => resolveMonitorSettings(HEARTBEAT, { downQuorum: 2 }, three))).toMatch(
      /pings/
    )
  })

  it('switching from HTTP resets the monitor and keeps the HTTP check for switching back', () => {
    const toHeartbeat = resolveMonitorSettings(HTTP, { checkType: 'heartbeat' }, ctx())
    expect(toHeartbeat.checkChanged).toBe(true)
    const back = resolveMonitorSettings(toHeartbeat.values, { checkType: 'http' }, ctx())
    expect(back.checkChanged).toBe(true)
    expect(back.values.checkConfig).toMatchObject({ url: 'https://example.com/health' })
  })

  it('switching to HTTP drops the grace period', () => {
    const withGrace = { ...HEARTBEAT, checkConfig: { graceSeconds: 900 } }
    const out = resolveMonitorSettings(
      withGrace,
      { checkType: 'http', check: { url: 'https://example.com/health' } },
      ctx()
    )
    expect(out.values.checkConfig).toEqual({ url: 'https://example.com/health' })
  })
})

describe('resolveMonitorSettings: alert recipients', () => {
  const avery = 'principal_01kbqf00000000000000000001'
  const sam = 'principal_01kbqf00000000000000000002'

  it('defaults to every teammate who manages the status page (null)', () => {
    const out = resolveMonitorSettings(NEW_MONITOR_SETTINGS, {}, ctx())
    expect(out.values.downAlertRecipients).toBeNull()
    expect(out.values.upAlertRecipients).toBeNull()
  })

  it('sets, keeps, clears and turns off each alert, naming each person once', () => {
    const set = resolveMonitorSettings(
      HTTP,
      { downAlertRecipients: [avery, sam, avery], upAlertRecipients: [] },
      ctx()
    )
    expect(set.values.downAlertRecipients).toEqual([avery, sam])
    expect(set.values.upAlertRecipients).toEqual([])
    const kept = resolveMonitorSettings(set.values, { publicName: 'Checkout' }, ctx())
    expect(kept.values.downAlertRecipients).toEqual([avery, sam])
    const reset = resolveMonitorSettings(set.values, { downAlertRecipients: null }, ctx())
    expect(reset.values.downAlertRecipients).toBeNull()
  })

  it('does not reset the monitor', () => {
    const out = resolveMonitorSettings(HTTP, { downAlertRecipients: [avery] }, ctx())
    expect(out.checkChanged).toBe(false)
  })
})

describe('resolveMonitorSettings: Port and DNS monitors', () => {
  const PORT: StoredMonitorSettings = {
    ...NEW_MONITOR_SETTINGS,
    checkType: 'port',
    checkConfig: { host: 'db.example.com', port: 5432 },
    intervalSeconds: 60,
  }

  it('stores only the Port fields, and the certificate warning only with TLS', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      {
        checkType: 'port',
        check: {
          host: 'mail.example.com',
          port: 993 + 1,
          tls: true,
          url: 'https://example.com/',
          recordType: 'A',
          certExpiryWarnDays: [3, 14],
        },
      },
      ctx()
    )
    expect(out.checked).toBe(true)
    expect(out.values.checkConfig).toEqual({
      host: 'mail.example.com',
      port: 994,
      tls: true,
      certExpiryWarnDays: [14, 3],
    })
    const plain = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      {
        checkType: 'port',
        check: { host: 'db.example.com', port: 5432, tls: false, certExpiryWarnDays: [14] },
      },
      ctx()
    )
    expect(plain.values.checkConfig).toEqual({ host: 'db.example.com', port: 5432 })
  })

  it('refuses a Port check without a host and port or with a URL for a host, and accepts mail ports', () => {
    const create = (check: Record<string, unknown>) =>
      refusal(() =>
        resolveMonitorSettings(NEW_MONITOR_SETTINGS, { checkType: 'port', check }, ctx())
      )
    expect(create({ host: 'db.example.com' })).toBe('Enter the host and port to check.')
    expect(() =>
      resolveMonitorSettings(
        NEW_MONITOR_SETTINGS,
        { checkType: 'port', check: { host: 'mail.example.com', port: 25 } },
        ctx()
      )
    ).not.toThrow()
    expect(create({ host: 'https://db.example.com', port: 5432 })).toBe(
      'Enter a host name or IP address, without http://.'
    )
  })

  it('refuses switching an HTTP monitor to Port without a new check, in words', () => {
    expect(refusal(() => resolveMonitorSettings(HTTP, { checkType: 'port' }, ctx()))).toBe(
      'Enter the host and port to check.'
    )
  })

  it('drops stored secret headers when an HTTP monitor becomes a Port monitor', () => {
    const stored = { headers: [{ name: 'Authorization', value: 'Bearer s3cret' }] }
    const out = resolveMonitorSettings(
      HTTP,
      { checkType: 'port', check: { host: 'db.example.com', port: 5432 } },
      ctx({ storedSecrets: stored })
    )
    expect(out.secrets).toBeNull()
    expect(out.checkChanged).toBe(true)
    expect(
      refusal(() =>
        resolveMonitorSettings(
          PORT,
          { secretHeaders: [{ name: 'Authorization', value: 'x' }] },
          ctx()
        )
      )
    ).toBe('Only an HTTP(S) or Keyword check sends headers.')
  })

  it('resets on a host, port or TLS change, and not on a rename', () => {
    const changed = (check: Record<string, unknown>) =>
      resolveMonitorSettings(PORT, { check: check as never }, ctx()).checkChanged
    expect(changed({ host: 'db.example.com', port: 5432 })).toBe(false)
    expect(changed({ host: 'db2.example.com', port: 5432 })).toBe(true)
    expect(changed({ host: 'db.example.com', port: 6543 })).toBe(true)
    expect(changed({ host: 'db.example.com', port: 5432, tls: true })).toBe(true)
    expect(resolveMonitorSettings(PORT, { publicName: 'Database' }, ctx()).checkChanged).toBe(false)
  })

  it('keeps the two-interval escalation rule for Port and DNS', () => {
    expect(refusal(() => resolveMonitorSettings(PORT, { escalationMinutes: 1 }, ctx()))).toMatch(
      /at least 2 monitoring intervals/
    )
  })

  it('stores only the DNS fields and refuses what cannot be resolved', () => {
    const out = resolveMonitorSettings(
      NEW_MONITOR_SETTINGS,
      {
        checkType: 'dns',
        check: {
          host: 'example.com',
          recordType: 'MX',
          resolver: '203.0.113.53',
          expectedAnswer: { mode: 'contains', value: 'mail.example.com' },
          port: 53,
          certExpiryWarnDays: [14],
        },
      },
      ctx()
    )
    expect(out.values.checkConfig).toEqual({
      host: 'example.com',
      recordType: 'MX',
      resolver: '203.0.113.53',
      expectedAnswer: { mode: 'contains', value: 'mail.example.com' },
    })
    const create = (check: Record<string, unknown>) =>
      refusal(() =>
        resolveMonitorSettings(NEW_MONITOR_SETTINGS, { checkType: 'dns', check }, ctx())
      )
    expect(create({ host: 'example.com' })).toBe('Enter the name to resolve and the record type.')
    expect(create({ host: 'https://example.com', recordType: 'A' })).toBe(
      'Enter a domain name, without http://.'
    )
    expect(create({ host: 'example.com', recordType: 'A', resolver: 'dns.example.com' })).toBe(
      'Enter the DNS server as an IP address.'
    )
    expect(create({ host: 'postgres.service.internal', recordType: 'A' })).toBe(
      'This name only resolves inside a network, so it cannot be checked.'
    )
  })
})
