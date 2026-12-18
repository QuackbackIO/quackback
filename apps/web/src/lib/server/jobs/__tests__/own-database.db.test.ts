import postgres from 'postgres'
import { afterAll, describe, expect, it } from 'vitest'
import { claimOwnDatabase, createOwnDatabase, dropOwnDatabase } from './own-database'

const shared = process.env.DATABASE_URL!
const admin = postgres(shared, { max: 1, onnotice: () => {} })

async function exists(name: string): Promise<boolean> {
  const rows = await admin`select 1 from pg_database where datname = ${name}`
  return rows.length > 0
}

afterAll(async () => {
  await admin.end({ timeout: 5 })
})

describe('a database of a suite of its own', () => {
  it('never drops a database of the same name that it failed to create', async () => {
    const own = claimOwnDatabase('own_db_check')
    process.env.DATABASE_URL = shared
    await admin.unsafe(`CREATE DATABASE ${own.name}`)
    try {
      await expect(createOwnDatabase(own)).rejects.toThrow()
      await dropOwnDatabase(own)
      expect(await exists(own.name)).toBe(true)
    } finally {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${own.name} WITH (FORCE)`)
    }
  })

  it('names every claim differently, even in the same millisecond', () => {
    const names = new Set(Array.from({ length: 50 }, () => claimOwnDatabase('own_db_check').name))
    process.env.DATABASE_URL = shared
    expect(names.size).toBe(50)
  })
})
