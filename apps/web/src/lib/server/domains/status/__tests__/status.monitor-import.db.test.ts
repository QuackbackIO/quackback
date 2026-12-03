/**
 * Importing monitors from CSV and JSON against real Postgres, inside the
 * fixture's always-rolled-back transaction: per-row validation, names
 * already in use, the plan limits for the whole file, dry run, groups, and
 * that nothing is created unless every row passes.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { asc, statusComponentGroups, statusComponents } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { OSS_TIER_LIMITS, type TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { MONITOR_IMPORT_CSV_TEMPLATE } from '@/lib/shared/status-monitor-import'
import { importStatusMonitors, parseMonitorImport } from '../status.monitor-import'
import { createStatusComponent } from '../status.monitors'
import type { MonitorSourceRegistry } from '../status.monitor-sources'

const fixture = await createDbTestFixture()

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

function deps(limits: Partial<TierLimits> = {}) {
  return { registry, limits: async () => ({ ...OSS_TIER_LIMITS, ...limits }) }
}

async function monitors() {
  return testDb
    .select({
      name: statusComponents.name,
      checkType: statusComponents.checkType,
      checkConfig: statusComponents.checkConfig,
      intervalSeconds: statusComponents.intervalSeconds,
      visibility: statusComponents.visibility,
      publicName: statusComponents.publicName,
      groupId: statusComponents.groupId,
    })
    .from(statusComponents)
    .orderBy(asc(statusComponents.position))
}

afterAll(() => fixture.close())

describe('parseMonitorImport', () => {
  it('reads CSV headers loosely and numbers rows by their line', () => {
    const { rows, error } = parseMonitorImport({
      format: 'csv',
      content: '﻿Name,Type,URL,Public Name\nWebsite,http,https://example.com,Site\n\n',
    })
    expect(error).toBeNull()
    expect(rows).toEqual([
      {
        row: 2,
        fields: { name: 'Website', type: 'http', url: 'https://example.com', public_name: 'Site' },
      },
    ])
  })

  it('reads a JSON list or { monitors }, and refuses anything else', () => {
    expect(
      parseMonitorImport({ format: 'json', content: '{"monitors":[{"name":"A","interval":60}]}' })
        .rows
    ).toEqual([{ row: 1, fields: { name: 'A', interval: '60' } }])
    expect(parseMonitorImport({ format: 'json', content: '{"name":"A"}' }).error).toMatch(
      'must be a list'
    )
    expect(parseMonitorImport({ format: 'json', content: '[' }).error).toMatch('could not be read')
    expect(parseMonitorImport({ format: 'csv', content: 'name\n' }).error).toMatch('no monitors')
  })

  it('refuses more than 200 rows', () => {
    const content = ['name', ...Array.from({ length: 201 }, (_, i) => `M${i}`)].join('\n')
    expect(parseMonitorImport({ format: 'csv', content }).error).toMatch('at most 200')
  })
})

describe.skipIf(!fixture.available)('importStatusMonitors (real Postgres)', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())

  it('a dry run of the template checks every row and creates nothing', async () => {
    const result = await importStatusMonitors(
      { format: 'csv', content: MONITOR_IMPORT_CSV_TEMPLATE, dryRun: true },
      deps()
    )
    expect(result.errors).toEqual([])
    expect(result.created).toBe(0)
    expect(result.rows.map((r) => [r.name, r.type, r.errors])).toEqual([
      ['Website', 'http', []],
      ['Sign in page', 'keyword', []],
      ['Database', 'port', []],
      ['DNS', 'dns', []],
      ['Support desk', 'manual', []],
    ])
    expect(result.rows[0]).toMatchObject({ group: 'Web', newGroup: true })
    expect(await monitors()).toEqual([])
  })

  it('creates every monitor, its group once, and its settings', async () => {
    const result = await importStatusMonitors(
      { format: 'csv', content: MONITOR_IMPORT_CSV_TEMPLATE },
      deps()
    )
    expect(result).toMatchObject({ created: 5, errors: [] })
    const groups = await testDb.select().from(statusComponentGroups)
    expect(groups.map((g) => g.name).sort()).toEqual(['Infrastructure', 'Web'])
    const created = await monitors()
    expect(created.map((m) => m.name)).toEqual([
      'Website',
      'Sign in page',
      'Database',
      'DNS',
      'Support desk',
    ])
    expect(created[0]).toMatchObject({
      checkType: 'http',
      intervalSeconds: 60,
      publicName: 'Website',
      checkConfig: { url: 'https://example.com' },
    })
    expect(created[1].checkConfig).toMatchObject({
      keyword: { text: 'Sign in', mode: 'present' },
    })
    expect(created[2]).toMatchObject({
      checkType: 'port',
      visibility: 'hidden',
      checkConfig: { host: 'db.example.com', port: 5432 },
    })
    expect(created[3].checkConfig).toMatchObject({ host: 'example.com', recordType: 'A' })
    expect(created[0].groupId).toBe(created[1].groupId)

    // The same file again: every name is taken, so nothing more is created.
    const again = await importStatusMonitors(
      { format: 'csv', content: MONITOR_IMPORT_CSV_TEMPLATE },
      deps()
    )
    expect(again.created).toBe(0)
    expect(
      again.rows.every((r) => r.errors.includes('A monitor with this name already exists.'))
    ).toBe(true)
    expect(await monitors()).toHaveLength(5)
  })

  it('reports what is wrong with each row, and creates nothing when any row is wrong', async () => {
    const content = JSON.stringify([
      { name: 'Good', url: 'https://example.com' },
      { name: '', url: 'https://example.com' },
      { name: 'Good', url: 'https://example.com/other' },
      { name: 'Job', type: 'heartbeat' },
      { name: 'Ftp', type: 'ftp' },
      { name: 'Keyword', type: 'keyword', url: 'https://example.com' },
      { name: 'Port', type: 'port', url: 'example.com' },
      { name: 'Local', url: 'ftp://example.com/health' },
      { name: 'Fast', url: 'https://example.com', interval: 5 },
      { name: 'Manual', type: 'manual', url: 'https://example.com' },
      { name: 'Shown', url: 'https://example.com/x', visibility: 'segments' },
    ])
    const result = await importStatusMonitors({ format: 'json', content }, deps())
    expect(result.created).toBe(0)
    const errors = Object.fromEntries(result.rows.map((r) => [r.row, r.errors]))
    expect(errors[1]).toEqual([])
    expect(errors[2]).toEqual(['Enter a name.'])
    expect(errors[3]).toEqual(['Another row has this name.'])
    expect(errors[4][0]).toMatch('from New monitor')
    expect(errors[5][0]).toMatch('Type ftp is not one of')
    expect(errors[6]).toEqual(['A keyword monitor needs a keyword.'])
    expect(errors[7][0]).toMatch('host:port')
    expect(errors[8].length).toBeGreaterThan(0)
    expect(errors[9][0]).toMatch('at least 30 seconds')
    expect(errors[10]).toEqual(['A manual monitor has no URL.'])
    expect(errors[11]).toEqual(['Visibility must be everyone or hidden.'])
    expect(await monitors()).toEqual([])
  })

  it('refuses the whole file over the plan limits', async () => {
    await createStatusComponent(
      { name: 'Existing', monitor: { checkType: 'http', check: { url: 'https://example.com' } } },
      deps()
    )
    const content = 'name,url\nA,https://example.com/a\nB,https://example.com/b\nC,'
    const overMonitors = await importStatusMonitors(
      { format: 'csv', content },
      deps({ maxStatusMonitors: 2 })
    )
    expect(overMonitors.created).toBe(0)
    expect(overMonitors.errors).toEqual([
      'Your plan has room for 1 more checked monitors; this file has 2.',
    ])

    const overLines = await importStatusMonitors(
      { format: 'csv', content, dryRun: true },
      deps({ maxStatusComponents: 3 })
    )
    expect(overLines.errors).toEqual([
      'Your plan shows at most 3 monitors on the status page; this file adds 3 to 1.',
    ])

    const free = await importStatusMonitors(
      { format: 'csv', content },
      deps({ maxStatusMonitors: 0 })
    )
    expect(free.errors[0]).toMatch('not included on your plan')
    expect(await monitors()).toHaveLength(1)
  })
})
