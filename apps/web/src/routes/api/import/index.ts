import { createFileRoute } from '@tanstack/react-router'
import type { ImportRefusal } from '@/lib/shared/import-refusal'
import type { Role } from '@/lib/shared/roles'
import Papa from 'papaparse'
import type { ImportInput } from '@/lib/server/domains/import/types'
import { REQUIRED_HEADERS } from '@/lib/shared/schemas/import'
import { isValidTypeId, type BoardId } from '@quackback/ids'
import { contentLengthExceeds } from '@/lib/server/utils/read-body'
import { logger } from '@/lib/server/logger'
import { internalRouteErrorResponse } from '@/lib/server/domains/api/responses'

const log = logger.child({ component: 'import' })

const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10MB
// Content-Length covers the whole multipart body (boundaries + fields), so
// allow a little framing slack; the post-parse file-size check is authoritative.
export const MAX_REQUEST_SIZE = MAX_FILE_SIZE + 64 * 1024
const MAX_ROWS = 10000

/**
 * POST /api/import - upload a CSV, dry-run or enqueue it for async processing.
 * Authenticates before touching the body: a cheap Content-Length pre-check
 * rejects oversized uploads with 413 before the multipart body is buffered.
 *
 * `mode=dry_run` (§I2) validates and resolves every row without writing
 * anything and returns the preview summary directly (200) — unknown
 * status/board/tag values in the CSV are reported as to-be-created.
 *
 * `mode=commit` (default, §I1) is async: it creates an `import_runs` row,
 * enqueues the commit job, and returns the run id immediately (202) — the
 * caller polls GET /api/import/runs/{id} for status, totals, and the error
 * report.
 */
export async function handleImportPost(request: Request): Promise<Response> {
  const { validateApiWorkspaceAccess } = await import('@/lib/server/functions/workspace')
  const { permissionsForPrincipal } = await import('@/lib/server/policy/permissions')
  const { PERMISSIONS } = await import('@/lib/shared/permissions')
  const { previewImport } = await import('@/lib/server/domains/import/import-preview')
  const { createImportRun } = await import('@/lib/server/domains/import/import-run.service')
  const { enqueueImportCommitJob } = await import('@/lib/server/domains/import/import-queue')
  const { getBoardById, listBoards } = await import('@/lib/server/domains/boards/board.service')

  try {
    // Validate workspace access before reading the request body
    const validation = await validateApiWorkspaceAccess()
    if (!validation.success) {
      return Response.json({ error: validation.error }, { status: validation.status })
    }

    // Check role - only admin can import
    const held = await permissionsForPrincipal(
      validation.principal.id,
      validation.principal.role as Role
    )
    if (!held.has(PERMISSIONS.SETTINGS_MANAGE)) {
      log.warn({ role: validation.principal.role }, 'import access denied')
      return refuse({ error: 'Only admins can import data', code: 'NOT_ALLOWED' }, 403)
    }

    // Cheap pre-check: reject an oversized body before buffering it. A missing
    // or garbage Content-Length is inconclusive and falls through to the
    // post-parse file-size backstop below.
    if (contentLengthExceeds(request, MAX_REQUEST_SIZE)) {
      return refuse({ error: 'Request body exceeds 10MB limit', code: 'REQUEST_TOO_LARGE' }, 413)
    }

    // Parse multipart form data
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const boardIdParam = formData.get('boardId') as string | null
    const modeParam = formData.get('mode') as string | null
    const mode = modeParam === 'dry_run' ? 'dry_run' : 'commit'

    log.info(
      { file_name: file?.name || 'none', file_size: file?.size || 0, mode },
      'csv import started'
    )

    // Validate file
    if (!file) {
      return refuse({ error: 'No file provided', code: 'NO_FILE' })
    }

    if (file.size > MAX_FILE_SIZE) {
      return refuse({ error: 'File size exceeds 10MB limit', code: 'TOO_LARGE' })
    }

    if (!file.type.includes('csv') && !file.name.endsWith('.csv')) {
      return refuse({ error: 'File must be a CSV', code: 'NOT_CSV' })
    }

    // Validate boardId TypeID format
    let boardId: BoardId | null = null
    if (boardIdParam) {
      if (!isValidTypeId(boardIdParam, 'board')) {
        return refuse({ error: 'Invalid board ID format', code: 'BOARD_ID_INVALID' })
      }
      boardId = boardIdParam as BoardId
    }

    // Validate board exists
    let targetBoardId: BoardId | null = boardId
    if (boardId) {
      try {
        await getBoardById(boardId)
      } catch {
        return refuse({ error: 'Board not found', code: 'BOARD_NOT_FOUND' })
      }
    } else {
      // Use first board if none specified
      const boards = await listBoards()
      if (boards.length === 0) {
        return refuse({ error: 'No boards found. Create a board first.', code: 'NO_BOARDS' })
      }
      targetBoardId = boards[0].id
    }

    // Read file content
    const csvText = await file.text()

    // Parse CSV to validate structure
    const parseResult = Papa.parse<Record<string, string>>(csvText, {
      header: true,
      skipEmptyLines: true,
      preview: 1, // Just parse first row to validate headers
      transformHeader: (header) => header.trim().toLowerCase().replace(/\s+/g, '_'),
    })

    if (parseResult.errors.length > 0) {
      return refuse({
        error: `CSV parsing error: ${parseResult.errors[0].message}`,
        code: 'UNREADABLE',
        detail: parseResult.errors[0].message,
      })
    }

    // Check for required headers
    const headers = parseResult.meta.fields || []
    const missingHeaders = REQUIRED_HEADERS.filter((h) => !headers.includes(h))
    if (missingHeaders.length > 0) {
      return refuse({
        error: `Missing required columns: ${missingHeaders.join(', ')}`,
        code: 'MISSING_COLUMNS',
        columns: missingHeaders,
      })
    }

    // Count total rows (excluding header)
    const fullParse = Papa.parse(csvText, {
      header: true,
      skipEmptyLines: true,
    })
    const totalRows = fullParse.data.length

    if (totalRows === 0) {
      return refuse({ error: 'CSV file is empty', code: 'EMPTY' })
    }

    if (totalRows > MAX_ROWS) {
      return refuse({
        error: `File exceeds maximum of ${MAX_ROWS} rows`,
        code: 'TOO_MANY_ROWS',
        maxRows: MAX_ROWS,
      })
    }

    // Encode CSV as base64 for the import service
    const csvContent = Buffer.from(csvText).toString('base64')

    const importData: ImportInput = {
      boardId: targetBoardId!,
      csvContent,
      totalRows,
      initiatedByPrincipalId: validation.principal.id,
    }

    if (mode === 'dry_run') {
      log.info({ total_rows: totalRows }, 'previewing import rows')
      const preview = await previewImport(importData)
      return Response.json(preview)
    }

    log.info({ total_rows: totalRows }, 'queuing import rows')

    const run = await createImportRun({
      source: 'csv',
      fileName: file.name,
      initiatedByPrincipalId: validation.principal.id,
    })

    await enqueueImportCommitJob({ runId: run.id, source: 'csv', input: importData })

    log.info({ run_id: run.id }, 'csv import enqueued')
    return Response.json({ runId: run.id, status: run.status, totalRows }, { status: 202 })
  } catch (error) {
    log.error({ err: error }, 'csv import failed')
    // The real error is in the log line above; its message can quote SQL.
    return internalRouteErrorResponse()
  }
}

/** A refused import: the English sentence for API clients and the code the admin page words. */
function refuse(refusal: ImportRefusal, status = 400): Response {
  return Response.json(refusal, { status })
}

export const Route = createFileRoute('/api/import/')({
  server: {
    handlers: {
      POST: ({ request }) => handleImportPost(request),
    },
  },
})
