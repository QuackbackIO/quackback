/**
 * The demo seed never runs on a production install by accident.
 *
 * The rule is checked on its own, and the seed CLI itself is run the way the
 * container runs it, against a database address where nothing listens: a
 * refused seed stops before it connects, an allowed one goes on to connect.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { seedRefusal } from '../seed-guard'

const PACKAGE_DIR = path.resolve(__dirname, '../..')
/** Port 9 (discard) on loopback: a connection is refused at once. */
const NO_DATABASE = 'postgresql://postgres:password@127.0.0.1:9/none'

function runSeed(
  env: Record<string, string>
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bun', ['src/seed.ts'], {
      cwd: PACKAGE_DIR,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        DATABASE_URL: NO_DATABASE,
        ...env,
      },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()))
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

describe('seedRefusal', () => {
  it('refuses a production install', () => {
    expect(seedRefusal({ NODE_ENV: 'production' })).toMatch(/^Refusing to seed/)
  })

  it('allows a production install only on the exact opt-in', () => {
    expect(seedRefusal({ NODE_ENV: 'production', SEED_ALLOW_PRODUCTION: 'true' })).toBeNull()
    for (const value of ['', '1', 'TRUE', 'yes', 'false']) {
      expect(seedRefusal({ NODE_ENV: 'production', SEED_ALLOW_PRODUCTION: value }), value).toMatch(
        /^Refusing to seed/
      )
    }
  })

  it('allows every other environment', () => {
    for (const NODE_ENV of [undefined, 'development', 'test']) {
      expect(seedRefusal({ NODE_ENV }), String(NODE_ENV)).toBeNull()
    }
  })
})

describe('the seed CLI', () => {
  it('exits non-zero with one line, before connecting, on a production install', async () => {
    const result = await runSeed({ NODE_ENV: 'production' })

    expect(result.code).toBe(1)
    expect(result.stderr.trim().split('\n')).toEqual([
      expect.stringMatching(/^Refusing to seed: NODE_ENV is production\./),
    ])
    expect(result.stderr).toContain('SEED_ALLOW_PRODUCTION=true')
    expect(result.stdout).not.toContain('Seeding')
  }, 30_000)

  it('goes on to the database on a production install that opts in', async () => {
    const result = await runSeed({ NODE_ENV: 'production', SEED_ALLOW_PRODUCTION: 'true' })

    expect(result.stderr).not.toContain('Refusing to seed')
    expect(result.stderr).toContain('Seed failed')
  }, 30_000)

  it('goes on to the database outside production', async () => {
    const result = await runSeed({ NODE_ENV: 'development' })

    expect(result.stderr).not.toContain('Refusing to seed')
    expect(result.stderr).toContain('Seed failed')
  }, 30_000)
})
