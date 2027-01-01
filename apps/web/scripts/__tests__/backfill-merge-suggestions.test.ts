import { afterEach, expect, it, vi } from 'vitest'
import { DrizzleQueryError } from 'drizzle-orm'

const { lines, end } = vi.hoisted(() => ({
  lines: [] as string[],
  end: vi.fn(),
}))
vi.mock('dotenv', () => ({ config: vi.fn() }))
vi.mock('postgres', () => ({ default: () => ({ end }) }))
vi.mock('../../src/lib/server/domains/ai/config', () => ({ getOpenAI: () => ({}) }))
vi.mock('../../src/lib/server/domains/ai/models', () => ({ getChatModel: () => 'test' }))
vi.mock('../../src/lib/server/logger', async () => {
  const { createLogger } = await import('@quackback/logger')
  return {
    logger: createLogger({
      level: 'error',
      destination: { write: (line: string) => void lines.push(line) },
    }),
  }
})
vi.mock('drizzle-orm/postgres-js', () => ({
  drizzle: () => ({
    select: () => ({
      from: () => ({
        where: vi.fn(() =>
          Object.assign([{ total: 1 }], {
            orderBy: () => ({ limit: async () => [{ id: 'post_1', title: 'test' }] }),
            limit: async () => {
              throw new DrizzleQueryError('select $1', ['private-9fb4'], new Error('private-9fb4'))
            },
          })
        ),
      }),
    }),
  }),
}))

afterEach(() => vi.unstubAllGlobals())

it('keeps bound values out of backfill failures', async () => {
  vi.stubGlobal('console', {
    log: vi.fn(),
    error: (...args: unknown[]) => lines.push(args.join(' ')),
  })
  await import('../backfill-merge-suggestions')
  await vi.waitFor(() => expect(end).toHaveBeenCalled())
  expect(lines.join('')).toContain('select $1')
  expect(lines.join('')).not.toContain('private-9fb4')
})
