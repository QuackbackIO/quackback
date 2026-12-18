/**
 * Inbound alert monitors against real Postgres, inside the fixture's
 * always-rolled-back transaction: the webhook token, deliveries mapped to
 * Down and Up, the signature, the rate budget, repeats, rotate, pause, the
 * settings rules, and the unattended post guard's "still alerting" rule.
 *
 * The global `db` is the guarded fixture handle, so a read on it inside a
 * write's transaction (instead of the transaction handle) fails the test.
 */
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  isNull,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorState,
} from '@/lib/server/db'

// Sealing is covered by the encryption suite; here it only has to round-trip
// under the right purpose.
vi.mock('@/lib/server/encryption', () => ({
  encrypt: (plaintext: string, purpose: string) =>
    `sealed:${purpose}:${Buffer.from(plaintext).toString('base64url')}`,
  decrypt: (ciphertext: string, purpose: string) => {
    const prefix = `sealed:${purpose}:`
    if (!ciphertext.startsWith(prefix)) throw new Error('cannot open')
    return Buffer.from(ciphertext.slice(prefix.length), 'base64url').toString()
  },
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example.com',
}))

import { OSS_TIER_LIMITS, type TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { INBOUND_ALERT_PRESETS } from '@/lib/shared/status-inbound-alert'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import {
  createStatusComponent,
  setStatusMonitorPaused,
  updateStatusComponent,
  type MonitorWriteDeps,
} from '../status.monitors'
import {
  __resetInboundAlertBudgetForTests,
  acceptInboundAlert,
  rotateInboundWebhookUrl,
  type InboundAlertOutcome,
} from '../status.inbound-alert'
import { signInboundAlert } from '../monitor/inbound-alert'
import { generateHeartbeatToken } from '../monitor/heartbeat-token'
import { runEscalationSweep, type EscalationDeps } from '../status.monitor-escalation'
import { INBOUND_SOURCE_ID, type MonitorSourceRegistry } from '../status.monitor-sources'

/** Every statement the suite sends, to count the monitor reads a flood causes. */
const statements: string[] = []
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ at: statusMonitorState.lastAlertAt }).from(statusMonitorState).limit(0)
  },
  logger: { logQuery: (query) => statements.push(query) },
})
/** Statements since the count was reset that read or write a monitor's token row. */
const monitorReads = () => statements.filter((q) => q.includes('"status_monitor_state"')).length

const registry: MonitorSourceRegistry = {
  listSources: async () => [
    {
      id: 'builtin',
      kind: 'probe',
      label: null,
      region: null,
      enabled: true,
      shardCount: 1,
      breakerOpenUntil: null,
    },
  ],
  openBreaker: async () => null,
}

function deps(limits: Partial<TierLimits> = {}): MonitorWriteDeps {
  return { registry, limits: async () => ({ ...OSS_TIER_LIMITS, ...limits }) }
}

const MIN = 60_000
let ingestAliveSince: Date | null = null
const sweepDeps: EscalationDeps = {
  registry,
  liveSourceIds: async () => new Set(),
  emailCap: async () => 10,
  ingestLiveness: { stamp: async () => {}, aliveSince: async () => ingestAliveSince },
  concurrency: 1,
}

const encoder = new TextEncoder()

const clientOf = (i: number) => `10.0.${Math.floor(i / 256)}.${i % 256}`

function send(
  token: string,
  body: unknown,
  opts: { at?: Date; headers?: Record<string, string>; raw?: string } = {}
): Promise<InboundAlertOutcome> {
  const bytes = encoder.encode(opts.raw ?? JSON.stringify(body))
  return acceptInboundAlert(
    {
      token,
      readBody: async (max) => (bytes.byteLength > max ? null : bytes),
      header: (name) => opts.headers?.[name.toLowerCase()] ?? null,
    },
    () => opts.at ?? new Date()
  )
}

/** One Up delivery from `clientIp` at `ms`. */
function deliverAt(token: string, clientIp: string, ms: number): Promise<InboundAlertOutcome> {
  return acceptInboundAlert(
    {
      token,
      readBody: async () => encoder.encode(JSON.stringify({ status: 'up' })),
      header: () => null,
      clientIp,
    },
    () => new Date(ms)
  )
}

function tokenOf(webhookUrl: string | undefined): string {
  expect(webhookUrl).toMatch(
    /^https:\/\/acme\.example\.com\/api\/v1\/status\/inbound\/[0-9a-f]{64}$/
  )
  return webhookUrl!.slice(webhookUrl!.lastIndexOf('/') + 1)
}

async function inboundMonitor(settings: MonitorSettingsInput = {}) {
  const row = await createStatusComponent(
    {
      name: 'Payments alerts',
      monitor: {
        checkType: 'inbound',
        inbound: { ...INBOUND_ALERT_PRESETS.status_up_down, alertIdPath: 'id' },
        ...settings,
      },
    },
    deps()
  )
  return { id: row.id, token: tokenOf(row.webhookUrl), row }
}

async function state(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, id))
  return row
}

async function openDowntime(id: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorDowntimes)
    .where(and(eq(statusMonitorDowntimes.componentId, id), isNull(statusMonitorDowntimes.endedAt)))
  return row
}

afterAll(() => fixture.close())

describe.skipIf(!fixture.available)('inbound alert monitors (real Postgres)', () => {
  beforeEach(async () => {
    await fixture.begin()
    __resetInboundAlertBudgetForTests()
    ingestAliveSince = new Date(Date.now() - 120 * MIN)
  })
  afterEach(() => fixture.rollback())

  it('issues a webhook URL once on create, storing only the hash of its token', async () => {
    const { id, token, row } = await inboundMonitor()
    expect(row.checkType).toBe('inbound')
    expect(row.intervalSeconds).toBeNull()
    expect(row.checkConfig).toBeNull()
    expect(row.inboundAlert).toMatchObject({
      statePath: 'status',
      downValues: ['down'],
      upValues: ['up'],
      alertIdPath: 'id',
      hasSigningSecret: false,
    })
    const stored = await state(id)
    expect(stored.heartbeatTokenHash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(stored.state).toBe('pending')
    const edited = await updateStatusComponent(
      id,
      { monitor: { inbound: INBOUND_ALERT_PRESETS.state_alerting_ok } },
      deps()
    )
    expect(edited.webhookUrl).toBeUndefined()
    expect(edited.inboundAlert?.statePath).toBe('state')
    // Editing the mapping is not a check change: the monitor is not reset.
    expect(edited.pausedAt).toBeNull()
  })

  it('a Down alert opens a Not posted incident; an Up alert recovers it', async () => {
    const { id, token } = await inboundMonitor()
    expect(await send(token, { status: 'up' })).toEqual({
      kind: 'accepted',
      verdict: 'up',
      duplicate: false,
    })
    expect((await state(id)).state).toBe('up')

    const down = await send(token, {
      status: 'down',
      message: 'Checkout error rate above 5%',
      id: 'a1',
      auth_token: 'never-stored',
    })
    expect(down).toMatchObject({ kind: 'accepted', verdict: 'down' })
    const stored = await state(id)
    expect(stored.state).toBe('down')
    expect(stored.lastAlertVerdict).toBe('down')
    expect(stored.lastAlertId).toBe('a1')
    const downtime = await openDowntime(id)
    expect(downtime.state).toBe('not_posted')
    expect(downtime.rootCause).toBe('Checkout error rate above 5%')
    expect(downtime.confirmingSources).toEqual([INBOUND_SOURCE_ID])
    expect(downtime.sample?.bodyExcerpt).toContain('Checkout error rate')
    expect(JSON.stringify(downtime.sample)).not.toContain('never-stored')
    expect(JSON.stringify(downtime.sample)).not.toContain(token)

    expect(await send(token, { status: 'up', id: 'a1' })).toMatchObject({ verdict: 'up' })
    expect((await state(id)).state).toBe('up')
    expect(await openDowntime(id)).toBeUndefined()
  })

  it('a Down with no message says what the alert said', async () => {
    const { id, token } = await inboundMonitor()
    await send(token, { status: 'DOWN' })
    expect((await openDowntime(id)).rootCause).toBe('The alert said DOWN')
  })

  it('ignores a state in neither list and refuses bodies that are not JSON or too large', async () => {
    const { id, token } = await inboundMonitor()
    expect(await send(token, { status: 'paused' })).toEqual({ kind: 'ignored' })
    expect(await send(token, null, { raw: '{"status":' })).toEqual({ kind: 'invalid' })
    expect(await send(token, null, { raw: `"${'x'.repeat(70_000)}"` })).toEqual({
      kind: 'too_large',
    })
    const stored = await state(id)
    expect(stored.state).toBe('pending')
    expect(stored.lastAlertAt).toBeNull()
  })

  it('refuses malformed, unknown and other-type tokens', async () => {
    const { token } = await inboundMonitor()
    expect(await send('not-a-token', { status: 'down' })).toEqual({ kind: 'unknown' })
    expect(await send(`${token.slice(0, 32)}${'0'.repeat(32)}`, { status: 'down' })).toEqual({
      kind: 'unknown',
    })
    const heartbeat = await createStatusComponent(
      { name: 'Nightly job', monitor: { checkType: 'heartbeat', intervalSeconds: 60 } },
      deps()
    )
    const pingToken = heartbeat.pingUrl!.slice(heartbeat.pingUrl!.lastIndexOf('/') + 1)
    expect(await send(pingToken, { status: 'down' })).toEqual({ kind: 'unknown' })
  })

  it('looks a token up before reading the body, so a guess never makes it read one', async () => {
    const { token } = await inboundMonitor()
    let read = 0
    const outcome = await acceptInboundAlert({
      token: `${token.slice(0, 32)}${'0'.repeat(32)}`,
      readBody: async () => {
        read++
        return encoder.encode('{}')
      },
      header: () => null,
      clientIp: '9.9.9.9',
    })
    expect(outcome).toEqual({ kind: 'unknown' })
    expect(read).toBe(0)
  })

  it('a flood of guesses from many addresses reads the token set at most once per interval and no monitor', async () => {
    const { token } = await inboundMonitor()
    const t0 = Date.now()
    expect((await deliverAt(token, '1.2.3.4', t0)).kind).toBe('accepted')
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    statements.length = 0
    const outcomes = new Set<string>()
    for (let i = 0; i < 400; i++) {
      outcomes.add((await deliverAt(guess(i), clientOf(i), t0 + 1_000)).kind)
    }
    // Inside the interval since the set was read: no read at all, and each
    // is told to send again, as a token issued elsewhere just now would be.
    expect(outcomes).toEqual(new Set(['throttled']))
    expect(monitorReads()).toBe(0)
    const after: string[] = []
    for (let i = 0; i < 400; i++) {
      after.push((await deliverAt(guess(400 + i), clientOf(i), t0 + 6_000)).kind)
    }
    // One read, and the guess it was read for is the one answered unknown.
    expect(after[0]).toBe('unknown')
    expect(new Set(after.slice(1))).toEqual(new Set(['throttled']))
    expect(monitorReads()).toBe(1)
    expect((await deliverAt(token, '1.2.3.4', t0 + 7_000)).kind).toBe('accepted')
  })

  it('guesses sent all at once from many addresses share one read of the token set', async () => {
    const { token } = await inboundMonitor()
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    const t0 = Date.now()
    statements.length = 0
    const outcomes = await Promise.all(
      Array.from({ length: 400 }, (_, i) => deliverAt(guess(i), clientOf(i), t0))
    )
    // The first started the read and is answered unknown; the rest joined a
    // read that started before they arrived, so they are told to send again.
    expect(outcomes.filter((o) => o.kind === 'unknown')).toHaveLength(1)
    expect(outcomes.filter((o) => o.kind === 'throttled')).toHaveLength(399)
    expect(monitorReads()).toBe(1)
    // A real first delivery is still taken.
    expect((await deliverAt(token, '1.2.3.4', t0)).kind).toBe('accepted')
  })

  it('guesses never refuse a valid token, even from the address that sent them', async () => {
    const { token } = await inboundMonitor()
    const t0 = Date.now()
    const guess = (i: number) => `${token.slice(0, 32)}${i.toString(16).padStart(32, '0')}`
    for (let i = 0; i < 70; i++) await deliverAt(guess(i), clientOf(Math.floor(i / 10)), t0)
    expect((await deliverAt(guess(999), clientOf(0), t0)).kind).toBe('throttled')
    expect((await deliverAt(token, clientOf(0), t0)).kind).toBe('accepted')
  })

  it('a token issued by another process is taken after one read; the one it replaced is refused', async () => {
    const { id, token } = await inboundMonitor()
    const t0 = Date.now()
    expect((await deliverAt(token, '1.2.3.4', t0)).kind).toBe('accepted')
    const issued = generateHeartbeatToken(id)
    await testDb
      .update(statusMonitorState)
      .set({ heartbeatTokenHash: issued.hash })
      .where(eq(statusMonitorState.componentId, id))
    statements.length = 0
    expect((await deliverAt(issued.token, '1.2.3.4', t0 + 6_000)).kind).toBe('accepted')
    expect((await deliverAt(token, '1.2.3.4', t0 + 20_000)).kind).toBe('unknown')
  })

  it('a token issued elsewhere since the last read is told to try again, never that it does not exist', async () => {
    const { id, token } = await inboundMonitor()
    const t0 = Date.now()
    expect((await deliverAt(token, '1.2.3.4', t0)).kind).toBe('accepted')
    const issued = generateHeartbeatToken(id)
    await testDb
      .update(statusMonitorState)
      .set({ heartbeatTokenHash: issued.hash })
      .where(eq(statusMonitorState.componentId, id))
    statements.length = 0
    expect((await deliverAt(issued.token, '1.2.3.4', t0 + 1_000)).kind).toBe('throttled')
    expect(monitorReads()).toBe(0)
    expect((await deliverAt(issued.token, '1.2.3.4', t0 + 5_000)).kind).toBe('accepted')
  })

  it('a repeat of the same alert id and state only refreshes when it was last seen', async () => {
    const { id, token } = await inboundMonitor()
    const first = new Date(Date.now() - 5 * MIN)
    await send(token, { status: 'down', id: 'a1' }, { at: first })
    const downtime = await openDowntime(id)
    const later = new Date(first.getTime() + MIN)
    expect(await send(token, { status: 'down', id: 'a1' }, { at: later })).toEqual({
      kind: 'accepted',
      verdict: 'down',
      duplicate: true,
    })
    expect((await state(id)).lastAlertAt).toEqual(later)
    expect((await openDowntime(id)).id).toBe(downtime.id)
    // Another alert while Down is not a repeat.
    expect(await send(token, { status: 'down', id: 'a2' })).toMatchObject({ duplicate: false })
    // The same id resolving is not a repeat either: it recovers.
    expect(await send(token, { status: 'up', id: 'a2' })).toMatchObject({ duplicate: false })
    expect((await state(id)).state).toBe('up')
  })

  it('spends a per-token budget and refuses past it, so the sender retries', async () => {
    const { token } = await inboundMonitor()
    const t = new Date()
    const outcomes = []
    for (let i = 0; i < 11; i++)
      outcomes.push((await send(token, { status: 'up' }, { at: t })).kind)
    expect(outcomes.slice(0, 10).every((k) => k === 'accepted')).toBe(true)
    expect(outcomes[10]).toBe('throttled')
    expect((await send(token, { status: 'up' }, { at: new Date(t.getTime() + 3_000) })).kind).toBe(
      'accepted'
    )
  })

  describe('signed alerts', () => {
    const secret = 'acme-shared-secret-1234'
    const signed = {
      inbound: { ...INBOUND_ALERT_PRESETS.status_up_down, signatureHeader: 'X-Acme-Signature' },
      signingSecret: secret,
    }

    it('accepts a correct signature and refuses a missing or wrong one', async () => {
      const { id, token, row } = await inboundMonitor(signed)
      expect(row.inboundAlert?.hasSigningSecret).toBe(true)
      expect(JSON.stringify(row)).not.toContain(secret)
      const raw = '{"status":"down"}'
      expect(await send(token, null, { raw })).toEqual({ kind: 'unauthorized' })
      expect(
        await send(token, null, {
          raw,
          headers: { 'x-acme-signature': 'sha256=' + '0'.repeat(64) },
        })
      ).toEqual({ kind: 'unauthorized' })
      expect((await state(id)).lastAlertAt).toBeNull()
      const signature = signInboundAlert(encoder.encode(raw), secret)
      expect(
        await send(token, null, { raw, headers: { 'x-acme-signature': `sha256=${signature}` } })
      ).toMatchObject({ kind: 'accepted', verdict: 'down' })
    })

    it('with a signed timestamp, refuses an alert sent again past five minutes', async () => {
      const { token } = await inboundMonitor({
        ...signed,
        inbound: { ...signed.inbound, timestampHeader: 'X-Acme-Timestamp' },
      })
      const raw = '{"status":"down"}'
      const at = new Date()
      const ts = String(Math.floor(at.getTime() / 1000))
      const headers = {
        'x-acme-timestamp': ts,
        'x-acme-signature': signInboundAlert(encoder.encode(raw), secret, ts),
      }
      expect(await send(token, null, { raw, at, headers })).toMatchObject({ kind: 'accepted' })
      // The same delivery, replayed later.
      const later = new Date(at.getTime() + 6 * MIN)
      expect(await send(token, null, { raw, at: later, headers })).toEqual({
        kind: 'unauthorized',
      })
      // A timestamp not covered by the signature, or none at all.
      const bodyOnly = signInboundAlert(encoder.encode(raw), secret)
      expect(
        await send(token, null, {
          raw,
          at,
          headers: { 'x-acme-timestamp': ts, 'x-acme-signature': bodyOnly },
        })
      ).toEqual({ kind: 'unauthorized' })
      expect(
        await send(token, null, {
          raw,
          at,
          headers: { 'x-acme-signature': headers['x-acme-signature'] },
        })
      ).toEqual({ kind: 'unauthorized' })
    })

    it('a timestamp header needs signing', async () => {
      await expect(
        inboundMonitor({
          inbound: { ...INBOUND_ALERT_PRESETS.status_up_down, timestampHeader: 'X-Acme-Timestamp' },
        })
      ).rejects.toThrow('timestamp')
    })

    it('keeps the secret on edit, needs one to sign, and drops it when signing is turned off', async () => {
      await expect(inboundMonitor({ inbound: signed.inbound })).rejects.toThrow(
        'Enter the shared secret'
      )
      const { id } = await inboundMonitor(signed)
      const kept = await updateStatusComponent(
        id,
        { monitor: { inbound: { ...signed.inbound, staleMinutes: 60 } } },
        deps()
      )
      expect(kept.inboundAlert).toMatchObject({ staleMinutes: 60, hasSigningSecret: true })
      const off = await updateStatusComponent(
        id,
        { monitor: { inbound: INBOUND_ALERT_PRESETS.status_up_down } },
        deps()
      )
      expect(off.inboundAlert?.hasSigningSecret).toBe(false)
      const [component] = await testDb
        .select({ enc: statusComponents.checkSecretsEnc })
        .from(statusComponents)
        .where(eq(statusComponents.id, id))
      expect(component.enc).toBeNull()
    })
  })

  it('throws (answered 503, so the sender retries) when the verdict is not recorded', async () => {
    const { id, token } = await inboundMonitor()
    await testDb
      .update(statusMonitorProberClaims)
      .set({ proberEpoch: 7 })
      .where(eq(statusMonitorProberClaims.sourceId, INBOUND_SOURCE_ID))
    await expect(send(token, { status: 'down' })).rejects.toThrow('not recorded')
    expect((await state(id)).state).toBe('pending')
  })

  it('rotating the webhook URL retires the old one at once', async () => {
    const { token, id } = await inboundMonitor()
    const { webhookUrl } = await rotateInboundWebhookUrl(id)
    const fresh = tokenOf(webhookUrl)
    expect(fresh).not.toBe(token)
    expect(await send(token, { status: 'up' })).toEqual({ kind: 'unknown' })
    expect((await send(fresh, { status: 'up' })).kind).toBe('accepted')
  })

  it('a paused monitor stamps the alert and changes nothing else', async () => {
    const { id, token } = await inboundMonitor()
    await setStatusMonitorPaused(id, true, 'manual', deps())
    expect((await send(token, { status: 'down' })).kind).toBe('accepted')
    const stored = await state(id)
    expect(stored.lastAlertVerdict).toBe('down')
    expect(stored.state).toBe('pending')
    expect(await openDowntime(id)).toBeUndefined()
  })

  it('switching away forgets the token and the mapping', async () => {
    const { id, token } = await inboundMonitor()
    const http = await updateStatusComponent(
      id,
      { monitor: { checkType: 'http', check: { url: 'https://acme.example.com/health' } } },
      deps()
    )
    expect(http.inboundAlert).toBeNull()
    expect((await state(id)).heartbeatTokenHash).toBeNull()
    expect(await send(token, { status: 'down' })).toEqual({ kind: 'unknown' })
  })

  describe('settings', () => {
    it('needs a mapping whose Down and Up values do not overlap, and has no interval or locations', async () => {
      await expect(
        createStatusComponent({ name: 'A', monitor: { checkType: 'inbound' } }, deps())
      ).rejects.toThrow('Choose a payload shape')
      await expect(
        inboundMonitor({
          inbound: { statePath: 'status', downValues: ['down', 'Bad'], upValues: ['bad'] },
        })
      ).rejects.toThrow('cannot mean both Down and Up')
      await expect(inboundMonitor({ intervalSeconds: 60 })).rejects.toThrow('has no interval')
      await expect(inboundMonitor({ checkSources: ['builtin'] })).rejects.toThrow(
        'locations cannot be chosen'
      )
      await expect(
        createStatusComponent(
          {
            name: 'B',
            monitor: {
              checkType: 'http',
              check: { url: 'https://acme.example.com' },
              inbound: INBOUND_ALERT_PRESETS.is_up,
            },
          },
          deps()
        )
      ).rejects.toThrow('Only an Inbound alert monitor has a field mapping')
    })
  })

  describe('the unattended post guard: still alerting', () => {
    /** Up once (the First Up guard), then a Down alert; returns the open downtime. */
    async function downAfterUp(settings: MonitorSettingsInput = {}) {
      const monitor = await inboundMonitor(settings)
      await send(monitor.token, { status: 'up' })
      await send(monitor.token, { status: 'down', message: 'Queue backed up' })
      return { ...monitor, downtime: await openDowntime(monitor.id) }
    }

    it('posts at post_at while the sender is still alerting', async () => {
      const { downtime } = await downAfterUp()
      const result = await runEscalationSweep(
        new Date(downtime.postAt!.getTime() + 1_000),
        sweepDeps
      )
      expect(result).toMatchObject({ posted: 1, blocked: 0 })
    })

    it('holds a Down whose last alert is older than the staleness window, and posts after a new one', async () => {
      const { id, token, downtime } = await downAfterUp({
        inbound: { ...INBOUND_ALERT_PRESETS.status_up_down, staleMinutes: 5 },
      })
      const late = new Date(Math.max(downtime.postAt!.getTime(), Date.now() + 6 * MIN))
      expect(await runEscalationSweep(late, sweepDeps)).toMatchObject({ posted: 0, blocked: 1 })
      const held = await openDowntime(id)
      expect(held.postBlockedReason).toBe('alert_stale')
      expect(held.state).toBe('not_posted')

      // The sender alerts again: the next tick posts.
      await send(token, { status: 'down' }, { at: late })
      expect(await runEscalationSweep(new Date(late.getTime() + MIN), sweepDeps)).toMatchObject({
        posted: 1,
      })
    })

    it('holds while ingest is not alive', async () => {
      const { id, downtime } = await downAfterUp()
      ingestAliveSince = null
      expect(
        await runEscalationSweep(new Date(downtime.postAt!.getTime() + 1_000), sweepDeps)
      ).toMatchObject({ posted: 0, blocked: 1 })
      expect((await openDowntime(id)).postBlockedReason).toBe('source_unavailable')
    })

    it('an Up stored after the Down whose verdict did not land holds the post', async () => {
      const { id, downtime } = await downAfterUp()
      await testDb
        .update(statusMonitorState)
        .set({ lastAlertVerdict: 'up', lastAlertAt: new Date() })
        .where(eq(statusMonitorState.componentId, id))
      expect(
        await runEscalationSweep(new Date(downtime.postAt!.getTime() + 1_000), sweepDeps)
      ).toMatchObject({ posted: 0, blocked: 1 })
      expect((await openDowntime(id)).postBlockedReason).toBe('check_passed')
    })

    it('a monitor never Up since it was set up is held for good', async () => {
      const { id, token } = await inboundMonitor()
      await send(token, { status: 'down' })
      const downtime = await openDowntime(id)
      expect(
        await runEscalationSweep(new Date(downtime.postAt!.getTime() + 1_000), sweepDeps)
      ).toMatchObject({ posted: 0, blocked: 1 })
      expect((await openDowntime(id)).postBlockedReason).toBe('never_up')
    })
  })
})
