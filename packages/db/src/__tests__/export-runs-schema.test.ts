import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getTableName, getTableColumns } from 'drizzle-orm'
import { exportRuns } from '../schema/export-runs'

describe('export runs schema (migrations 0206 and 0373)', () => {
  it('has the correct table name', () => {
    expect(getTableName(exportRuns)).toBe('export_runs')
  })

  it('carries the columns the workspace export needs', () => {
    const columns = Object.keys(getTableColumns(exportRuns))
    expect(columns.sort()).toEqual(
      [
        'id',
        'status',
        'fileName',
        's3Key',
        'sizeBytes',
        'sha256',
        'entityCounts',
        'error',
        'initiatedByPrincipalId',
        'createdAt',
        'finishedAt',
        'expiresAt',
      ].sort()
    )
  })

  it('allows archives created before checksum support to have a null digest', () => {
    const sql = readFileSync(join(__dirname, '../../drizzle/0373_export_checksum.sql'), 'utf8')
    expect(sql).toMatch(/ALTER TABLE "export_runs" ADD COLUMN IF NOT EXISTS "sha256" text;/)
    expect(exportRuns.sha256.notNull).toBe(false)
    expect(exportRuns.sha256.hasDefault).toBe(false)
  })

  it('constrains status to the closed enum and defaults to pending', () => {
    expect([...(exportRuns.status.enumValues ?? [])].sort()).toEqual(
      ['completed', 'failed', 'pending', 'running'].sort()
    )
    expect(exportRuns.status.notNull).toBe(true)
    expect(exportRuns.status.default).toBe('pending')
  })

  it('0206 migration pins the load-bearing constraints', () => {
    const sql = readFileSync(join(__dirname, '../../drizzle/0206_export_runs.sql'), 'utf8')
    // Initiator: restrict so a run's history survives, but the initiating
    // principal can't be deleted out from under it.
    expect(sql).toMatch(
      /FOREIGN KEY \("initiated_by_principal_id"\) REFERENCES "principal"\("id"\) ON DELETE restrict/
    )
    expect(sql).toMatch(/"status" text DEFAULT 'pending' NOT NULL/)
    // One active (pending/running) run per deployment: the constant-expression
    // partial unique index the 409 race guard relies on.
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "export_runs_active_idx" ON "export_runs" \(\(1\)\) WHERE "status" IN \('pending', 'running'\)/
    )
  })
})
