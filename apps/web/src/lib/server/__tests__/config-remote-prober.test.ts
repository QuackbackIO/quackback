/**
 * A prober in another place (`QUACKBACK_ROLE=prober` with
 * `QUACKBACK_PROBER_API_URL`) has no database, so `DATABASE_URL` may be
 * unset there and nowhere else.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('@/lib/server/logger', () => ({
  logger: {
    child: () => ({ error: () => {}, warn: () => {}, info: () => {}, debug: () => {} }),
  },
}))

let saved: NodeJS.ProcessEnv

beforeEach(() => {
  saved = { ...process.env }
  for (const key of [
    'QUACKBACK_TENANCY',
    'QUACKBACK_ROLE',
    'QUACKBACK_PROBER_API_URL',
    'QUACKBACK_PROBER_KEY',
    'DATABASE_URL',
  ]) {
    delete process.env[key]
  }
  Object.assign(process.env, { BASE_URL: 'https://app.example.com', SECRET_KEY: 'x'.repeat(48) })
})

afterEach(() => {
  process.env = saved
})

async function valid(): Promise<boolean> {
  const { resetConfig, validateRuntimeConfig } = await import('../config')
  resetConfig()
  try {
    validateRuntimeConfig()
    return true
  } catch {
    return false
  }
}

describe('DATABASE_URL on a prober in another place', () => {
  it('may be unset there', async () => {
    Object.assign(process.env, {
      QUACKBACK_ROLE: 'prober',
      QUACKBACK_PROBER_API_URL: 'https://feedback.example.com',
      QUACKBACK_PROBER_KEY: 'k'.repeat(64),
    })
    expect(await valid()).toBe(true)
  })

  it('is still required on a prober that checks from this database', async () => {
    process.env.QUACKBACK_ROLE = 'prober'
    expect(await valid()).toBe(false)
    process.env.DATABASE_URL = 'postgresql://app@localhost:5432/quackback'
    expect(await valid()).toBe(true)
  })
})
