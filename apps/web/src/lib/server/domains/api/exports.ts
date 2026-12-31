import type { ExportRunId } from '@quackback/ids'
import { type z } from 'zod'
import { db } from '@/lib/server/db'
import { recordAuditEvent } from '@/lib/server/audit/log'
import {
  canExportWorkspace,
  WORKSPACE_EXPORT_PERMISSIONS,
} from '@/lib/shared/workspace-export-access'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PreconditionFailedError,
} from '@/lib/shared/errors'
import { getExportRun, listExportRuns, type ExportRunRecord } from '../export/export-run.service'
import { requestWorkspaceExport } from '../export/request-export'
import { parseTypeId } from './validation'
import { type ApiAuthContext, apiKeyAuditActor, assertApiScope } from './auth'
import type { exportRequest } from './export-contract'

function requireExport(auth: ApiAuthContext, scope: 'read:exports' | 'write:exports') {
  assertApiScope(auth, scope)
  if (
    !auth.scopePrincipalId ||
    auth.apiKey.kind !== 'personal' ||
    !canExportWorkspace(auth.permissions)
  )
    throw new ForbiddenError(
      'FORBIDDEN',
      'A personal export grant and access to all included records are required'
    ).requiring({ permission: WORKSPACE_EXPORT_PERMISSIONS.find((p) => !auth.permissions.has(p)) })
  return auth.scopePrincipalId
}
const exportId = (id: string) => parseTypeId<ExportRunId>(id, 'export_run', 'export ID')

// Do not return raw worker exceptions, storage keys, signed URLs or credentials.
function describeExport({
  id,
  status,
  fileName,
  sizeBytes,
  sha256,
  entityCounts,
  createdAt,
  finishedAt,
  expiresAt,
}: ExportRunRecord) {
  return { id, status, fileName, sizeBytes, sha256, entityCounts, createdAt, finishedAt, expiresAt }
}
export async function recentExports(auth: ApiAuthContext) {
  requireExport(auth, 'read:exports')
  return (await listExportRuns()).map(describeExport)
}
export async function exportDetails(auth: ApiAuthContext, id: string) {
  requireExport(auth, 'read:exports')
  return describeExport(await getExportRun(exportId(id)))
}
export async function startExport(
  auth: ApiAuthContext,
  input: z.infer<typeof exportRequest>,
  headers: Headers
) {
  const principalId = requireExport(auth, 'write:exports')
  const workspace = await db.query.settings.findFirst({ columns: { id: true, slug: true } })
  if (!workspace || workspace.id !== input.workspaceId)
    throw new PreconditionFailedError('WRONG_WORKSPACE', 'Check the workspace before exporting.')
  return describeExport(
    await requestWorkspaceExport({
      slug: workspace.slug,
      principalId,
      actor: apiKeyAuditActor(auth),
      headers,
    })
  )
}
export async function downloadExport(auth: ApiAuthContext, id: string, headers: Headers) {
  requireExport(auth, 'read:exports')
  const run = await getExportRun(exportId(id))
  if (run.status !== 'completed' || !run.sizeBytes || run.s3Key !== `exports/${run.id}.zip`)
    throw new ConflictError('EXPORT_NOT_READY', 'The archive is not ready.')
  if (!run.expiresAt || run.expiresAt.getTime() <= Date.now())
    throw new NotFoundError('EXPORT_EXPIRED', 'This archive has expired.')
  const { getS3Object } = await import('@/lib/server/storage/s3')
  const { body, contentLength } = await getS3Object(run.s3Key)
  if (contentLength !== undefined && contentLength !== run.sizeBytes) {
    await body.cancel().catch(() => {})
    throw new ConflictError('EXPORT_INVALID', 'The stored file size does not match this export.')
  }
  await recordAuditEvent({
    event: 'export.workspace.downloaded',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'export', id: run.id },
    metadata: { sizeBytes: run.sizeBytes },
  })
  // Always proxy this bearer-authenticated endpoint. Never pass an API key
  // across an origin boundary or expose an independent long-lived capability.
  return new Response(body, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Length': String(run.sizeBytes),
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="quackback-${run.id}.zip"`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
