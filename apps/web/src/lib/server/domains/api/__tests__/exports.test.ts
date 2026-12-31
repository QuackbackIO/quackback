import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { WORKSPACE_EXPORT_PERMISSIONS } from '@/lib/shared/workspace-export-access'
import { downloadExport, exportDetails, recentExports, startExport } from '../exports'
import { personalContext } from './personal-context'

const service = vi.hoisted(() => ({
  workspace: vi.fn(),
  start: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  object: vi.fn(),
  audit: vi.fn(),
}))
vi.mock('@/lib/server/db', () => ({
  db: { query: { settings: { findFirst: service.workspace } } },
}))
vi.mock('../../export/request-export', () => ({ requestWorkspaceExport: service.start }))
vi.mock('../../export/export-run.service', () => ({
  getExportRun: service.get,
  listExportRuns: service.list,
}))
vi.mock('@/lib/server/storage/s3', () => ({ getS3Object: service.object }))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: service.audit }))

const permissions = WORKSPACE_EXPORT_PERMISSIONS
const id = createId('export_run')
const workspaceId = createId('workspace')
const read = personalContext(['read:exports'], ...permissions)
const write = personalContext(['write:exports'], ...permissions)
const headers = new Headers()
const record = {
  id,
  status: 'completed',
  fileName: 'archive.zip',
  sizeBytes: 3,
  sha256: 'a'.repeat(64),
  entityCounts: { posts: 1 },
  createdAt: new Date(),
  finishedAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
}
const stored = {
  ...record,
  s3Key: `exports/${id}.zip`,
  error: 'worker diagnostic',
  requestedById: read.scopePrincipalId,
}

beforeEach(() => {
  vi.resetAllMocks()
  service.get.mockResolvedValue(stored)
  service.list.mockResolvedValue([stored])
  service.workspace.mockResolvedValue({ id: workspaceId, slug: 'example' })
  service.start.mockResolvedValue(stored)
})

describe('workspace export API', () => {
  it.each(permissions)(
    'requires %s before listing, creating or opening an archive',
    async (missing) => {
      const narrowed = personalContext(
        ['write:exports'],
        ...permissions.filter((p) => p !== missing)
      )
      const denied = { code: 'FORBIDDEN', requiredPermission: missing }
      await expect(recentExports(narrowed)).rejects.toMatchObject(denied)
      await expect(exportDetails(narrowed, id)).rejects.toMatchObject(denied)
      await expect(startExport(narrowed, { workspaceId }, headers)).rejects.toMatchObject(denied)
      await expect(downloadExport(narrowed, id, headers)).rejects.toMatchObject(denied)
      for (const operation of Object.values(service)) expect(operation).not.toHaveBeenCalled()
    }
  )

  it('requires a personal export scope even with every workspace permission', async () => {
    const workspace = { ...read, apiKey: { ...read.apiKey, kind: 'workspace' as const } }
    const legacy = { ...read, apiKey: { ...read.apiKey, scopes: null } }
    for (const auth of [workspace, legacy, { ...read, scopePrincipalId: undefined }]) {
      await expect(recentExports(auth)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
    await expect(startExport(read, { workspaceId }, headers)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(service.workspace).not.toHaveBeenCalled()
    expect(service.list).not.toHaveBeenCalled()
  })

  it('confirms the destination and queues the export for the teammate', async () => {
    await expect(
      startExport(write, { workspaceId: createId('workspace') }, headers)
    ).rejects.toMatchObject({ code: 'WRONG_WORKSPACE' })
    expect(service.start).not.toHaveBeenCalled()
    expect(await startExport(write, { workspaceId }, headers)).toEqual(record)
    expect(service.start).toHaveBeenCalledWith(
      expect.objectContaining({
        principalId: write.scopePrincipalId,
        slug: 'example',
        headers,
      })
    )
  })

  it('exposes archive metadata without storage paths or raw diagnostics', async () => {
    expect(await recentExports(read)).toEqual([record])
    expect(await exportDetails(write, id)).toEqual(record)
  })

  it('rejects unavailable and expired archives before reading storage', async () => {
    for (const changes of [{ status: 'running' }, { s3Key: 'another.zip' }, { sizeBytes: null }]) {
      service.get.mockResolvedValueOnce({ ...stored, ...changes })
      await expect(downloadExport(read, id, headers)).rejects.toMatchObject({
        code: 'EXPORT_NOT_READY',
      })
    }
    service.get.mockResolvedValueOnce({ ...stored, expiresAt: new Date(0) })
    await expect(downloadExport(read, id, headers)).rejects.toMatchObject({
      code: 'EXPORT_EXPIRED',
    })
    expect(service.object).not.toHaveBeenCalled()
  })

  it('closes a mismatched stream without recording a successful download', async () => {
    const cancel = vi.fn()
    service.object.mockResolvedValue({ body: new ReadableStream({ cancel }), contentLength: 2 })
    await expect(downloadExport(read, id, headers)).rejects.toMatchObject({
      code: 'EXPORT_INVALID',
    })
    expect(cancel).toHaveBeenCalledOnce()
    expect(service.audit).not.toHaveBeenCalled()
  })

  it('streams the file through the workspace and audits the archive ID', async () => {
    service.object.mockResolvedValue({ body: new Response('zip').body, contentLength: 3 })
    const response = await downloadExport(read, id, headers)
    expect(await response.text()).toBe('zip')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-length')).toBe('3')
    expect(response.headers.get('location')).toBeNull()
    expect(service.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'export.workspace.downloaded',
        target: { type: 'export', id },
      })
    )
  })
})
