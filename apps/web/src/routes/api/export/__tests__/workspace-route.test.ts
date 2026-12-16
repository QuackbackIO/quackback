/**
 * Unit tests for POST /api/export/workspace: starts the async workspace
 * export. Admin-only, never plan-gated, one active run per deployment.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const hoisted = vi.hoisted(() => ({
  mockValidateAccess: vi.fn(),
  mockFindActiveExportRun: vi.fn(),
  mockFindExportRun: vi.fn(),
  mockCreateExportRun: vi.fn(),
  mockFailExportRun: vi.fn(),
  mockEnqueue: vi.fn(),
  mockGetTierLimits: vi.fn(),
  mockRecordAuditEvent: vi.fn(),
}))

vi.mock('@/lib/server/functions/workspace', () => ({
  validateApiWorkspaceAccess: hoisted.mockValidateAccess,
}))

vi.mock('@/lib/server/auth', () => ({
  canAccess: (role: string, allowed: string[]) => allowed.includes(role),
}))

// The gate resolves the caller's assignment-derived set; model it with the
// legacy preset expansion (equivalent for preset holders).
vi.mock('@/lib/server/policy/permissions', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/policy/permissions')>()
  return {
    ...original,
    permissionsForPrincipal: vi.fn(async (_id: unknown, role: 'admin' | 'member' | 'user') =>
      original.permissionsForLegacyRole(role)
    ),
  }
})

vi.mock('@/lib/server/domains/export/export-run.service', () => ({
  findActiveExportRun: hoisted.mockFindActiveExportRun,
  findExportRun: hoisted.mockFindExportRun,
  createExportRun: hoisted.mockCreateExportRun,
  failExportRun: hoisted.mockFailExportRun,
}))

vi.mock('@/lib/server/domains/export/export-queue', () => ({
  enqueueWorkspaceExportJob: hoisted.mockEnqueue,
}))

vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: hoisted.mockGetTierLimits,
}))

vi.mock('@/lib/server/audit/log', () => ({
  recordAuditEvent: hoisted.mockRecordAuditEvent,
}))

import { handleStartWorkspaceExport } from '../workspace'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

/** A plan with every tier feature off: the workspace export must not depend on any of them. */
const NO_FEATURES = {
  features: Object.fromEntries(Object.keys(OSS_TIER_LIMITS.features).map((key) => [key, false])),
}

function makeRequest(): Request {
  return { url: 'https://app.test/api/export/workspace', headers: new Headers() } as Request
}

const RUN = { id: 'export_run_01h455vb4pex5vsknk084sn02q', status: 'pending' }

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.mockValidateAccess.mockResolvedValue({
    success: true,
    principal: { id: 'principal_admin', role: 'admin', type: 'user' },
    user: { id: 'user_admin', email: 'admin@example.com' },
    settings: { slug: 'acme' },
  })
  hoisted.mockGetTierLimits.mockResolvedValue({ features: { analyticsExports: true } })
  hoisted.mockFindActiveExportRun.mockResolvedValue(null)
  hoisted.mockFindExportRun.mockResolvedValue(null)
  hoisted.mockCreateExportRun.mockResolvedValue(RUN)
  hoisted.mockEnqueue.mockResolvedValue(undefined)
  hoisted.mockRecordAuditEvent.mockResolvedValue(undefined)
})

describe('POST /api/export/workspace', () => {
  it('rejects non-admins', async () => {
    hoisted.mockValidateAccess.mockResolvedValue({
      success: true,
      principal: { id: 'principal_member', role: 'member', type: 'user' },
      user: { id: 'user_member', email: 'member@example.com' },
      settings: { slug: 'acme' },
    })
    const res = await handleStartWorkspaceExport(makeRequest())
    expect(res.status).toBe(403)
    expect(hoisted.mockCreateExportRun).not.toHaveBeenCalled()
  })

  function attempt(id: string) {
    const request = makeRequest()
    request.headers.set('X-Quackback-Export-Id', id)
    return handleStartWorkspaceExport(request)
  }

  it('uses a valid attempt id for the run and rejects malformed ones before writing', async () => {
    expect((await attempt('post_01h455vb4pex5vsknk084sn02q')).status).toBe(400)
    expect((await attempt('')).status).toBe(400)
    expect(hoisted.mockCreateExportRun).not.toHaveBeenCalled()
    expect((await attempt(RUN.id)).status).toBe(202)
    expect(hoisted.mockCreateExportRun).toHaveBeenCalledWith(
      expect.objectContaining({ id: RUN.id })
    )
    expect(hoisted.mockEnqueue).toHaveBeenCalledTimes(1)
  })

  it('acknowledges the original completed run even while another export is active', async () => {
    hoisted.mockFindActiveExportRun.mockResolvedValue({ id: 'another', status: 'running' })
    hoisted.mockFindExportRun.mockResolvedValue({
      ...RUN,
      status: 'completed',
      initiatedByPrincipalId: 'principal_admin',
    })
    const response = await attempt(RUN.id)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ runId: RUN.id })
    expect(hoisted.mockCreateExportRun).not.toHaveBeenCalled()
    expect(hoisted.mockEnqueue).not.toHaveBeenCalled()
    expect(hoisted.mockRecordAuditEvent).not.toHaveBeenCalled()
  })

  it('acknowledges the same active run exactly once', async () => {
    hoisted.mockFindActiveExportRun.mockResolvedValue({
      ...RUN,
      initiatedByPrincipalId: 'principal_admin',
    })
    const response = await attempt(RUN.id)
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ runId: RUN.id })
    expect(hoisted.mockCreateExportRun).not.toHaveBeenCalled()
    expect(hoisted.mockEnqueue).not.toHaveBeenCalled()
    expect(hoisted.mockRecordAuditEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['principal_admin', 'completed', 202],
    ['principal_admin', 'running', 202],
    ['principal_admin', 'failed', 422],
    ['principal_other', 'completed', 400],
  ] as const)(
    'checks ownership and outcome on an id collision (%s, %s)',
    async (actor, status, expected) => {
      hoisted.mockCreateExportRun.mockRejectedValue({ cause: { code: '23505' } })
      hoisted.mockFindExportRun.mockResolvedValue({ ...RUN, status, initiatedByPrincipalId: actor })
      const response = await attempt(RUN.id)
      expect(hoisted.mockFindExportRun).toHaveBeenCalledWith(RUN.id)
      expect(response.status).toBe(expected)
      const body = await response.json()
      expect(body.runId).toBe(expected === 202 ? RUN.id : undefined)
      expect(hoisted.mockEnqueue).not.toHaveBeenCalled()
      expect(hoisted.mockRecordAuditEvent).not.toHaveBeenCalled()
    }
  )

  it('starts the export on a plan with every feature off', async () => {
    hoisted.mockGetTierLimits.mockResolvedValue(NO_FEATURES)
    const res = await handleStartWorkspaceExport(makeRequest())
    expect(res.status).toBe(202)
    expect(hoisted.mockCreateExportRun).toHaveBeenCalledTimes(1)
    expect(hoisted.mockEnqueue).toHaveBeenCalledTimes(1)
  })

  it('returns 409 while another export is in flight', async () => {
    hoisted.mockFindActiveExportRun.mockResolvedValue({ id: 'export_run_active' })
    const res = await handleStartWorkspaceExport(makeRequest())
    expect(res.status).toBe(409)
    expect(hoisted.mockCreateExportRun).not.toHaveBeenCalled()
  })

  it.each([{ code: '23505' }, { cause: { code: '23505' } }])(
    'maps the unique-index race to 409 (%j)',
    async (error) => {
      hoisted.mockCreateExportRun.mockRejectedValue(error)
      const res = await handleStartWorkspaceExport(makeRequest())
      expect(res.status).toBe(409)
      expect(hoisted.mockEnqueue).not.toHaveBeenCalled()
    }
  )

  it('creates the run, enqueues the job, audits, and returns 202', async () => {
    const res = await handleStartWorkspaceExport(makeRequest())

    expect(res.status).toBe(202)
    const body = await res.json()
    expect(body.runId).toBe(RUN.id)

    expect(hoisted.mockCreateExportRun).toHaveBeenCalledWith({
      fileName: expect.stringMatching(/^quackback-export-acme-\d{4}-\d{2}-\d{2}\.zip$/),
      initiatedByPrincipalId: 'principal_admin',
    })
    expect(hoisted.mockEnqueue).toHaveBeenCalledWith({ runId: RUN.id, workspaceSlug: 'acme' })
    expect(hoisted.mockRecordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'export.workspace.requested',
        metadata: { runId: RUN.id },
      })
    )
  })

  it('fails the run instead of orphaning it when enqueue fails', async () => {
    hoisted.mockEnqueue.mockRejectedValue(new Error('redis down'))
    const res = await handleStartWorkspaceExport(makeRequest())
    expect(res.status).toBe(500)
    expect(hoisted.mockFailExportRun).toHaveBeenCalledWith(RUN.id, 'Failed to queue the export job')
  })
})
