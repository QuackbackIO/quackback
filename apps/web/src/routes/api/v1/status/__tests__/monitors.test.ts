/**
 * The monitor REST surface (`/status/monitors*`, shared with `/status/services*`
 * and `/status/components*`): hidden monitors left out unless asked for, the
 * check config for manage holders only and never a secret value, monitor
 * settings passed to the domain, pause, and delete.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ manage: true }))
const domain = vi.hoisted(() => ({
  groups: vi.fn(),
  ungrouped: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  pause: vi.fn(),
  remove: vi.fn(),
  find: vi.fn(),
  rotate: vi.fn(),
  rotateWebhook: vi.fn(),
  importMonitors: vi.fn(),
}))
const enforceStatusComponentLimit = vi.hoisted(() => vi.fn())

vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: vi.fn(async () => ({ principalId: 'principal_1' })),
  assertApiReadAccess: vi.fn(),
  apiKeyHolds: () => auth.manage,
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceStatusComponentLimit: () => enforceStatusComponentLimit(),
}))
vi.mock('@/lib/server/domains/status', () => ({
  listStatusComponentGroupsWithComponents: () => domain.groups(),
  listUngroupedStatusComponents: () => domain.ungrouped(),
  createStatusComponent: (...a: unknown[]) => domain.create(...a),
  updateStatusComponent: (...a: unknown[]) => domain.update(...a),
  setStatusMonitorPaused: (...a: unknown[]) => domain.pause(...a),
  deleteStatusComponent: (...a: unknown[]) => domain.remove(...a),
  findStatusComponentRow: (...a: unknown[]) => domain.find(...a),
  rotateHeartbeatPingUrl: (...a: unknown[]) => domain.rotate(...a),
  rotateInboundWebhookUrl: (...a: unknown[]) => domain.rotateWebhook(...a),
  importStatusMonitors: (...a: unknown[]) => domain.importMonitors(...a),
  assertStatusSettableByHand: vi.fn(),
  setManualStatus: vi.fn(),
}))

import {
  createStatusComponentHandler,
  deleteStatusComponentHandler,
  listStatusComponentsHandler,
  patchStatusComponentHandler,
  importMonitorsHandler,
  rotatePingUrlHandler,
  rotateWebhookUrlHandler,
} from '../-service-handlers'

const ID = 'status_component_01h455vb4pex5vsknk084sn02q'
const HIDDEN_ID = 'status_component_01h455vb4pex5vsknk084sn02r'

function monitor(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    groupId: null,
    name: 'Acme API health',
    description: null,
    status: 'operational',
    position: 0,
    showUptime: true,
    segmentIds: [],
    checkType: 'http',
    visibility: 'everyone',
    publicName: 'Acme API',
    pausedAt: null,
    intervalSeconds: 60,
    publishMode: 'confirm_first',
    downStatus: 'major_outage',
    escalationMinutes: 10,
    slowThresholdMs: null,
    slowAsDegraded: false,
    showResponseTime: false,
    checkSources: null,
    downQuorum: null,
    checkConfig: { url: 'https://example.com/health', secretHeaderNames: ['Authorization'] },
    graceSeconds: null,
    ...overrides,
  }
}

function req(path: string, method = 'GET', body?: unknown) {
  return new Request(`http://test/api/v1/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.manage = true
  domain.groups.mockResolvedValue([])
  domain.ungrouped.mockResolvedValue([monitor(), monitor({ id: HIDDEN_ID, visibility: 'hidden' })])
  domain.find.mockResolvedValue(monitor())
  domain.create.mockResolvedValue(monitor())
})

describe('GET /status/monitors', () => {
  it('leaves hidden monitors out unless include=hidden', async () => {
    const plain = await (
      await listStatusComponentsHandler({ request: req('status/monitors') })
    ).json()
    expect(plain.data.map((m: { id: string }) => m.id)).toEqual([ID])
    const all = await (
      await listStatusComponentsHandler({ request: req('status/monitors?include=hidden') })
    ).json()
    expect(all.data.map((m: { id: string }) => m.id)).toEqual([ID, HIDDEN_ID])
  })

  it('returns the monitor keys, and the check config only to manage holders', async () => {
    const forManager = await (
      await listStatusComponentsHandler({ request: req('status/monitors') })
    ).json()
    expect(forManager.data[0]).toMatchObject({
      checkType: 'http',
      visibility: 'everyone',
      publicName: 'Acme API',
      paused: false,
      checkConfig: { url: 'https://example.com/health', secretHeaderNames: ['Authorization'] },
    })
    auth.manage = false
    const read = await (
      await listStatusComponentsHandler({ request: req('status/monitors') })
    ).json()
    expect(read.data[0]).toMatchObject({ checkType: 'http', visibility: 'everyone' })
    expect(read.data[0]).not.toHaveProperty('checkConfig')
  })
})

describe('POST /status/monitors', () => {
  it('passes the monitor settings to the domain and never echoes a secret', async () => {
    const res = await createStatusComponentHandler({
      request: req('status/monitors', 'POST', {
        name: 'Acme API health',
        checkType: 'http',
        check: { url: 'https://example.com/health' },
        secretHeaders: [{ name: 'Authorization', value: 'Bearer s3cret' }],
        intervalSeconds: 60,
      }),
    })
    expect(res.status).toBe(201)
    expect(domain.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Acme API health',
        source: 'api',
        monitor: {
          checkType: 'http',
          check: { url: 'https://example.com/health' },
          secretHeaders: [{ name: 'Authorization', value: 'Bearer s3cret' }],
          intervalSeconds: 60,
        },
      })
    )
    expect(await res.text()).not.toContain('s3cret')
    expect(enforceStatusComponentLimit).toHaveBeenCalled()
  })

  it('a hidden monitor is not a public line', async () => {
    await createStatusComponentHandler({
      request: req('status/monitors', 'POST', { name: 'Internal', visibility: 'hidden' }),
    })
    expect(enforceStatusComponentLimit).not.toHaveBeenCalled()
  })

  it('a manual service sends no monitor settings', async () => {
    await createStatusComponentHandler({
      request: req('status/services', 'POST', { name: 'Acme Website' }),
    })
    expect(domain.create.mock.calls[0][0].monitor).toBeUndefined()
  })
})

describe('PATCH /status/monitors/:id', () => {
  it('pauses and edits settings in the same call', async () => {
    domain.update.mockResolvedValueOnce(monitor({ publicName: 'API', pausedAt: new Date() }))
    const res = await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { paused: true, publicName: 'API' }),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ paused: true, publicName: 'API' })
    expect(domain.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ monitor: { publicName: 'API' }, paused: true, source: 'api' })
    )
    expect(domain.pause).not.toHaveBeenCalled()
  })

  it('checks a pause and a status together even without a details edit', async () => {
    const { ValidationError } = await import('@/lib/shared/errors')
    domain.update.mockRejectedValueOnce(new ValidationError('VALIDATION_ERROR', 'Cannot pause'))
    const res = await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { paused: true, status: 'partial_outage' }),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(400)
    expect(domain.update).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ manualStatus: 'partial_outage', paused: true })
    )
    expect(domain.pause).not.toHaveBeenCalled()
  })

  it('a pause alone leaves the details untouched', async () => {
    await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { paused: false }),
      id: ID,
      noun: 'monitor',
    })
    expect(domain.update).not.toHaveBeenCalled()
    expect(domain.pause).toHaveBeenCalledWith(ID, false, 'api')
  })

  it('names a missing monitor the way the path does', async () => {
    domain.find.mockResolvedValue(null)
    const res = await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { paused: false }),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(404)
    expect((await res.json()).error.message).toMatch(/Status monitor not found/)
  })
})

describe('Heartbeat monitors', () => {
  const PING_URL = `https://acme.example.com/api/v1/status/heartbeat/${'a'.repeat(64)}`
  const HEARTBEAT = { checkType: 'heartbeat', checkConfig: null, graceSeconds: 360 }

  it('create returns the ping URL once, with the grace period', async () => {
    domain.create.mockResolvedValue(monitor({ ...HEARTBEAT, pingUrl: PING_URL }))
    const res = await createStatusComponentHandler({
      request: req('status/monitors', 'POST', {
        name: 'Nightly backup',
        checkType: 'heartbeat',
        intervalSeconds: 3600,
        graceSeconds: 600,
      }),
    })
    expect(res.status).toBe(201)
    expect(domain.create.mock.calls[0][0].monitor).toEqual({
      checkType: 'heartbeat',
      intervalSeconds: 3600,
      graceSeconds: 600,
    })
    expect((await res.json()).data).toMatchObject({ graceSeconds: 360, pingUrl: PING_URL })
  })

  it('a read never returns the ping URL', async () => {
    domain.find.mockResolvedValue(monitor(HEARTBEAT))
    const res = await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { paused: true }),
      id: ID,
      noun: 'monitor',
    })
    expect((await res.json()).data).not.toHaveProperty('pingUrl')
  })

  it('a switch to Heartbeat returns the URL the edit issued', async () => {
    domain.update.mockResolvedValue(monitor({ ...HEARTBEAT, pingUrl: PING_URL }))
    domain.find.mockResolvedValue(monitor(HEARTBEAT))
    const res = await patchStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'PATCH', { checkType: 'heartbeat' }),
      id: ID,
      noun: 'monitor',
    })
    expect((await res.json()).data.pingUrl).toBe(PING_URL)
  })

  it('rotate returns the new ping URL', async () => {
    domain.rotate.mockResolvedValue({ pingUrl: PING_URL })
    const res = await rotatePingUrlHandler({
      request: req(`status/monitors/${ID}/ping-url`, 'POST'),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { pingUrl: PING_URL } })
    expect(domain.rotate).toHaveBeenCalledWith(ID)
  })

  it('rotate on a monitor that is not a heartbeat is not found', async () => {
    const { NotFoundError } = await import('@/lib/shared/errors')
    domain.rotate.mockRejectedValue(
      new NotFoundError('STATUS_COMPONENT_NOT_FOUND', 'Heartbeat monitor not found')
    )
    const res = await rotatePingUrlHandler({
      request: req(`status/monitors/${ID}/ping-url`, 'POST'),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(404)
  })
})

describe('inbound alert monitors', () => {
  const WEBHOOK_URL = `https://acme.example.com/api/v1/status/inbound/${'c'.repeat(64)}`
  const INBOUND = {
    checkType: 'inbound',
    intervalSeconds: null,
    checkConfig: null,
    inboundAlert: {
      statePath: 'status',
      downValues: ['down'],
      upValues: ['up'],
      signatureHeader: 'X-Signature',
      hasSigningSecret: true,
    },
  }

  it('returns the mapping to manage holders, never the secret, and the webhook URL only when issued', async () => {
    domain.create.mockResolvedValue(monitor({ ...INBOUND, webhookUrl: WEBHOOK_URL }))
    const res = await createStatusComponentHandler({
      request: req('status/monitors', 'POST', {
        name: 'Payments alerts',
        checkType: 'inbound',
        inbound: {
          statePath: 'status',
          downValues: ['down'],
          upValues: ['up'],
          signatureHeader: 'X-Signature',
        },
        signingSecret: 'acme-shared-secret-1234',
      }),
    })
    expect(res.status).toBe(201)
    const { data } = await res.json()
    expect(data.webhookUrl).toBe(WEBHOOK_URL)
    expect(data.inboundAlert).toMatchObject({ statePath: 'status', hasSigningSecret: true })
    expect(JSON.stringify(data)).not.toContain('acme-shared-secret-1234')
    expect(domain.create.mock.calls[0][0].monitor).toMatchObject({
      checkType: 'inbound',
      signingSecret: 'acme-shared-secret-1234',
    })

    auth.manage = false
    domain.find.mockResolvedValue(monitor(INBOUND))
    const listed = await listStatusComponentsHandler({ request: req('status/monitors') })
    expect(JSON.stringify(await listed.json())).not.toContain('statePath')
  })

  it('rotate returns the new webhook URL', async () => {
    domain.rotateWebhook.mockResolvedValue({ webhookUrl: WEBHOOK_URL })
    const res = await rotateWebhookUrlHandler({
      request: req(`status/monitors/${ID}/webhook-url`, 'POST'),
      id: ID,
      noun: 'monitor',
    })
    expect(await res.json()).toEqual({ data: { webhookUrl: WEBHOOK_URL } })
    expect(domain.rotateWebhook).toHaveBeenCalledWith(ID)
  })
})

describe('POST /status/monitors/import', () => {
  it('passes the file to the domain and answers with its rows', async () => {
    const result = { dryRun: true, rows: [], errors: [], created: 0 }
    domain.importMonitors.mockResolvedValue(result)
    const body = { format: 'csv', content: 'name\nWebsite', dryRun: true }
    const res = await importMonitorsHandler({
      request: req('status/monitors/import', 'POST', body),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: result })
    expect(domain.importMonitors).toHaveBeenCalledWith(body)
  })

  it('refuses a body that is not an import', async () => {
    const res = await importMonitorsHandler({
      request: req('status/monitors/import', 'POST', { format: 'xml', content: '' }),
    })
    expect(res.status).toBe(400)
    expect(domain.importMonitors).not.toHaveBeenCalled()
  })
})

describe('DELETE /status/monitors/:id', () => {
  it('deletes and answers 204', async () => {
    const res = await deleteStatusComponentHandler({
      request: req(`status/monitors/${ID}`, 'DELETE'),
      id: ID,
      noun: 'monitor',
    })
    expect(res.status).toBe(204)
    expect(domain.remove).toHaveBeenCalledWith(ID)
  })
})
