/**
 * First-request catch-up when a workspace ledger is behind this build.
 *
 * The CP's vendored migrator can mint a database that the serving image cannot
 * query (explicit column lists). This is the request-path backstop.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BUNDLED_MIGRATIONS, latestBundledVersion } from '@quackback/db/schema-version'
import { WorkspaceSchemaFloorRefusal } from '../schema-floor'

const readAppliedLedger = vi.fn()
const migrateDirect = vi.fn()
const verifyIdentity = vi.fn()

vi.mock('@quackback/db/schema-version', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@quackback/db/schema-version')>()
  return { ...actual, readAppliedLedger: (...args: unknown[]) => readAppliedLedger(...args) }
})

vi.mock('../migrator', () => ({
  migrateDirect: (...args: unknown[]) => migrateDirect(...args),
}))

vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }) },
}))

function ledger(tags: string[]) {
  const when = new Set(BUNDLED_MIGRATIONS.filter((e) => tags.includes(e.tag)).map((e) => e.when))
  return {
    versions: when,
    count: when.size,
    max: when.size === 0 ? 0 : Math.max(...when),
  }
}

function allBut(...omit: string[]) {
  return BUNDLED_MIGRATIONS.filter((e) => !omit.includes(e.tag)).map((e) => e.tag)
}

function completeLedger() {
  return {
    versions: new Set(BUNDLED_MIGRATIONS.map((e) => e.when)),
    count: BUNDLED_MIGRATIONS.length,
    max: latestBundledVersion(),
  }
}

describe('ensureWorkspaceSchemaCurrent', () => {
  beforeEach(() => {
    readAppliedLedger.mockReset()
    migrateDirect.mockReset()
  })

  it('does not migrate when the ledger already records every bundled migration', async () => {
    const { ensureWorkspaceSchemaCurrent } = await import('../ensure-schema-current')
    readAppliedLedger.mockResolvedValue(completeLedger())
    await ensureWorkspaceSchemaCurrent({
      workspaceKey: 'inst_x',
      verifyIdentity,
      sql: {} as never,
      directConnectionString: 'postgresql://role:pw@direct.example/db',
    })
    expect(migrateDirect).not.toHaveBeenCalled()
  })

  it('migrates a mint whose vendor snapshot stopped short of this build', async () => {
    const { ensureWorkspaceSchemaCurrent, missingBundledMigrations } =
      await import('../ensure-schema-current')
    const behind = ledger(allBut('0271_widget_installed_sdk_version', '0272_kb_url_id'))
    expect(missingBundledMigrations(behind)).toEqual([
      '0271_widget_installed_sdk_version',
      '0272_kb_url_id',
    ])
    readAppliedLedger.mockResolvedValue(behind)
    migrateDirect.mockResolvedValue({
      ok: true,
      code: 'reconciled',
      detail: 'applied 2',
      after: completeLedger(),
      gap: null,
    })

    await ensureWorkspaceSchemaCurrent({
      workspaceKey: 'inst_new',
      verifyIdentity,
      sql: {} as never,
      directConnectionString: 'postgresql://role:pw@direct.example/db',
    })
    expect(migrateDirect).toHaveBeenCalledWith(
      'inst_new',
      'postgresql://role:pw@direct.example/db',
      { verifyIdentity }
    )
  })

  it('uses migrateDirect so a gapped ledger can be healed rather than 503-looping', async () => {
    const { ensureWorkspaceSchemaCurrent } = await import('../ensure-schema-current')
    const gapped = ledger(allBut('0271_widget_installed_sdk_version'))
    readAppliedLedger.mockResolvedValue(gapped)
    migrateDirect.mockResolvedValue({
      ok: true,
      code: 'healed_ledger_gap',
      detail: 'healed',
      after: completeLedger(),
      gap: { missing: ['0271_widget_installed_sdk_version'] },
    })

    await ensureWorkspaceSchemaCurrent({
      workspaceKey: 'inst_gap',
      verifyIdentity,
      sql: {} as never,
      directConnectionString: 'postgresql://role:pw@direct.example/db',
    })
    expect(migrateDirect).toHaveBeenCalledOnce()
  })

  it('refuses to serve when migrateDirect does not succeed', async () => {
    const { ensureWorkspaceSchemaCurrent } = await import('../ensure-schema-current')
    readAppliedLedger.mockResolvedValue(ledger(allBut('0271_widget_installed_sdk_version')))
    migrateDirect.mockResolvedValue({
      ok: false,
      code: 'postconditions_violated',
      detail: 'column public.settings.widget_installed_sdk_version is missing',
      after: null,
      gap: null,
    })

    await expect(
      ensureWorkspaceSchemaCurrent({
        workspaceKey: 'inst_broken',
        verifyIdentity,
        sql: {} as never,
        directConnectionString: 'postgresql://role:pw@direct.example/db',
      })
    ).rejects.toBeInstanceOf(WorkspaceSchemaFloorRefusal)
  })
})
