import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

const web = resolve(__dirname, '../../../..')

// Each entry point runs on import and can exit the process. Fail its first
// write (or read) before it can change a database or call an external service.
it.each([
  ['../../packages/db/src/migrate.ts', 'Migration failed'],
  ['../../packages/db/src/seed.ts', 'Seed failed'],
  ['../../packages/db/src/sync-counts.ts', 'Sync failed'],
  ['./scripts/backfill-ai.ts', 'Fatal error'],
  ['./scripts/backfill-markdown.ts', 'Error processing post_1'],
])('prints safe diagnostics from %s', (entry, label) => {
  const program = `
    import { mock } from 'bun:test'
    import { PostgresError } from 'postgres'
    function fail() {
      throw Object.assign(new PostgresError('duplicate key'), {
        code: '23505',
        stack: 'PostgresError: duplicate key\\n    at fail (statement.ts:1:2)',
        constraint_name: 'email_unique',
        detail: 'Key (email)=(hidden@example.test) already exists.',
      })
    }
    const upgrade = '../../packages/db/src/upgrade.ts'
    const original = await import(upgrade)
    mock.module(upgrade, () => ({
      ...original,
      upgradeDatabase: async (_, options) => {
        const error = Object.assign(new PostgresError('invalid uuid hidden@example.test'), { code: '22P02' })
        options.onMutexReleaseError(error)
        options.onLockWaitCancelled({ error })
        fail()
      },
    }))
    mock.module('postgres', () => ({ default: () => Object.assign(fail, { end: async () => {} }) }))
    mock.module('drizzle-orm/postgres-js', () => ({
      drizzle: () => ({
        select: () => ({
          from: () => ({
            limit: fail,
            leftJoin: fail,
            where: () => ({ limit: () => [{ id: 'post_1', content: 'Body' }] }),
          }),
        }),
        update: fail,
      }),
    }))
    mock.module('./src/lib/server/domains/ai/config', () => ({ getOpenAI: () => ({}) }))
    mock.module('./src/lib/server/domains/ai/models', () => ({
      getChatModel: () => 'test', getEmbeddingModel: () => null,
    }))
    await import('${entry}')
  `
  const child = spawnSync('bun', ['--no-env-file', '-e', program], {
    cwd: web,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, NODE_ENV: 'test' },
  })
  const output = child.stderr
  expect(output).toContain(label)
  expect(output).toContain('23505')
  expect(output).toContain('email_unique')
  expect(output).toContain('at fail')
  expect(output).not.toContain('hidden@example.test')
  if (entry.endsWith('migrate.ts')) expect(output.match(/22P02/g)).toHaveLength(2)
  expect(child.status).toBe(entry.endsWith('markdown.ts') ? 0 : 1)
})
