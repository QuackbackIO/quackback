import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Database } from '../client'
import {
  dropExpiredPageViewPartitions,
  ensurePageViewPartitionFor,
  ensurePageViewPartitions,
  PAGE_VIEW_PARTITION_DEFINERS,
} from '../page-view-partitions'

function sqlText(query: unknown): string {
  const chunks = (query as { queryChunks?: unknown[] })?.queryChunks ?? []
  return chunks
    .map((chunk) => {
      if (chunk && typeof chunk === 'object' && 'value' in chunk) {
        const val = (chunk as { value: unknown }).value
        return Array.isArray(val) ? val.join('') : String(val)
      }
      return String(chunk)
    })
    .join('')
}

describe('page-view-partitions SECURITY DEFINER helpers', () => {
  it('ships an idempotent SQL script with hardened search_path and REVOKE FROM PUBLIC', () => {
    const script = readFileSync(
      join(__dirname, '..', '..', 'scripts', 'page-view-partition-definers.sql'),
      'utf8'
    )
    expect(script).toContain('CREATE OR REPLACE FUNCTION public.qb_page_view_partitions_ensure(')
    expect(script).toContain('CREATE OR REPLACE FUNCTION public.qb_page_view_partition_ensure_day(')
    expect(script).toContain(
      'CREATE OR REPLACE FUNCTION public.qb_page_view_partitions_drop_before('
    )
    expect(script).toContain('SET search_path = pg_catalog, pg_temp')
    expect(script).toContain(
      'REVOKE ALL ON FUNCTION public.qb_page_view_partitions_ensure(integer, integer) FROM PUBLIC;'
    )
    expect(script).toContain(
      'REVOKE ALL ON FUNCTION public.qb_page_view_partition_ensure_day(date) FROM PUBLIC;'
    )
    expect(script).toContain(
      'REVOKE ALL ON FUNCTION public.qb_page_view_partitions_drop_before(integer) FROM PUBLIC;'
    )
  })

  it('calls the owner-installed definers when to_regprocedure reports present=true', async () => {
    const calls: string[] = []
    const execute = vi.fn(async (query: unknown) => {
      const text = sqlText(query)
      calls.push(text)
      if (text.includes('to_regprocedure')) return [{ present: true }]
      if (text.includes('qb_page_view_partitions_drop_before')) {
        return [{ dropped: 'page_views_20200102' }]
      }
      return []
    })
    const db = { execute } as unknown as Database

    await ensurePageViewPartitions(db, { daysAhead: 9 })
    await ensurePageViewPartitionFor(db, new Date('2026-12-15T00:00:00.000Z'))
    const dropped = await dropExpiredPageViewPartitions(db, { retentionDays: 90 })

    expect(dropped).toEqual(['page_views_20200102'])
    expect(calls.some((c) => c.includes('qb_page_view_partitions_ensure'))).toBe(true)
    expect(calls.some((c) => c.includes('qb_page_view_partition_ensure_day'))).toBe(true)
    expect(calls.some((c) => c.includes('qb_page_view_partitions_drop_before'))).toBe(true)
    expect(calls.some((c) => c.includes('CREATE TABLE IF NOT EXISTS'))).toBe(false)
    expect(calls.some((c) => c.includes('DROP TABLE IF EXISTS'))).toBe(false)
    expect(PAGE_VIEW_PARTITION_DEFINERS.ensure).toBe(
      'public.qb_page_view_partitions_ensure(integer,integer)'
    )
  })

  it('falls back to direct DDL when the helper functions are not installed', async () => {
    const calls: string[] = []
    const execute = vi.fn(async (query: unknown) => {
      const text = sqlText(query)
      calls.push(text)
      if (text.includes('to_regprocedure')) return [{ present: false }]
      if (text.includes('AS cutoff')) return [{ cutoff: '20260101' }]
      if (text.includes('FROM pg_inherits')) {
        return [{ relname: 'page_views_20250101' }, { relname: 'page_views_20261215' }]
      }
      return []
    })
    const db = { execute } as unknown as Database

    await ensurePageViewPartitions(db, { daysAhead: 7 })
    await ensurePageViewPartitionFor(db)
    const dropped = await dropExpiredPageViewPartitions(db, { retentionDays: 90 })

    expect(dropped).toEqual(['page_views_20250101'])
    expect(calls.some((c) => c.includes('CREATE TABLE IF NOT EXISTS'))).toBe(true)
    expect(calls.some((c) => c.includes('DROP TABLE IF EXISTS "page_views_20250101"'))).toBe(true)
    expect(calls.some((c) => c.includes('SELECT public.qb_page_view_partitions_ensure'))).toBe(
      false
    )
  })
})
