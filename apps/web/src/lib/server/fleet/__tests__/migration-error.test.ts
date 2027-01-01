import { expect, it, vi } from 'vitest'
import { migrateDirect } from '../migrator'

vi.mock('../session-dsn', () => ({
  connectSessionMode: () => ({ end: async () => {} }),
}))
vi.mock('@quackback/db/schema-version', async (original) => ({
  ...(await original<typeof import('@quackback/db/schema-version')>()),
  readAppliedLedger: async () => ({ max: 0, count: 0, applied: new Set() }),
  ledgerGapFor: () => null,
}))
vi.mock('@quackback/db/migrate', async (original) => ({
  ...(await original<typeof import('@quackback/db/migrate')>()),
  upgradeDatabase: async () => {
    throw new Error('Failed query: select $1\nparams: private-9fb4')
  },
}))

it('omits bound values from the recorded migration failure', async () => {
  const result = await migrateDirect('ws_test', 'unused')
  expect(result).toMatchObject({ code: 'migration_failed', detail: 'Failed query: select $1' })
})
