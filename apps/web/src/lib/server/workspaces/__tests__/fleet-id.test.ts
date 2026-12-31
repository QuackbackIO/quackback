/**
 * The fleet settings are read from the environment, and only under pooled
 * tenancy. A single-workspace install that happens to carry one of these
 * variables must behave exactly as if it did not.
 */
import { describe, expect, it } from 'vitest'
import {
  fleetBootstrap,
  fleetDatabaseHostRefusal,
  fleetDatabaseHosts,
  fleetId,
  fleetLogLabel,
} from '../fleet-id'

const POOLED = { QUACKBACK_TENANCY: 'pooled' }

describe('fleetId', () => {
  it('is the trimmed QUACKBACK_FLEET_ID under pooled tenancy', () => {
    expect(fleetId({ ...POOLED, QUACKBACK_FLEET_ID: '  fleet-a ' })).toBe('fleet-a')
  })

  it('is null when unset or blank', () => {
    expect(fleetId({ ...POOLED })).toBeNull()
    expect(fleetId({ ...POOLED, QUACKBACK_FLEET_ID: '   ' })).toBeNull()
  })

  it('is ignored outside pooled tenancy', () => {
    expect(fleetId({ QUACKBACK_FLEET_ID: 'fleet-a' })).toBeNull()
    expect(fleetId({ QUACKBACK_TENANCY: 'single', QUACKBACK_FLEET_ID: 'fleet-a' })).toBeNull()
  })
})

describe('fleetLogLabel', () => {
  it('is the label when one is set, the fleet id otherwise, and nothing without either', () => {
    expect(
      fleetLogLabel({ ...POOLED, QUACKBACK_FLEET_ID: 'fleet-a', QUACKBACK_FLEET_LABEL: ' North ' })
    ).toBe('North')
    expect(fleetLogLabel({ ...POOLED, QUACKBACK_FLEET_ID: 'fleet-a' })).toBe('fleet-a')
    expect(fleetLogLabel({ ...POOLED })).toBeNull()
  })

  it('is nothing outside pooled tenancy', () => {
    expect(fleetLogLabel({ QUACKBACK_FLEET_LABEL: 'North', QUACKBACK_FLEET_ID: 'a' })).toBeNull()
  })
})

describe('fleetBootstrap', () => {
  it('is on only for the literal 1, and only with a fleet id', () => {
    expect(
      fleetBootstrap({ ...POOLED, QUACKBACK_FLEET_ID: 'a', QUACKBACK_FLEET_BOOTSTRAP: '1' })
    ).toBe(true)
    expect(
      fleetBootstrap({ ...POOLED, QUACKBACK_FLEET_ID: 'a', QUACKBACK_FLEET_BOOTSTRAP: 'true' })
    ).toBe(false)
    expect(fleetBootstrap({ ...POOLED, QUACKBACK_FLEET_BOOTSTRAP: '1' })).toBe(false)
  })
})

describe('fleetDatabaseHosts', () => {
  it('is null when unset, or without a fleet id', () => {
    expect(fleetDatabaseHosts({ ...POOLED, QUACKBACK_FLEET_ID: 'a' })).toBeNull()
    expect(fleetDatabaseHosts({ ...POOLED, QUACKBACK_FLEET_PG_HOSTS: 'db.example.com' })).toBeNull()
  })

  it('parses a comma list, trimmed and lowercased, ignoring empty entries', () => {
    const hosts = fleetDatabaseHosts({
      ...POOLED,
      QUACKBACK_FLEET_ID: 'a',
      QUACKBACK_FLEET_PG_HOSTS: ' DB.example.com, pooler.example.com ,,',
    })
    expect(hosts && [...hosts].sort()).toEqual(['db.example.com', 'pooler.example.com'])
  })
})

describe('fleetDatabaseHostRefusal', () => {
  const env = {
    ...POOLED,
    QUACKBACK_FLEET_ID: 'a',
    QUACKBACK_FLEET_PG_HOSTS: 'db.example.com,pooler.example.com',
  }
  const database = {
    pooledUrl: 'postgresql://role@pooler.example.com:6432/ws',
    directUrl: 'postgresql://role@DB.example.com/ws',
  }

  it('allows a workspace whose pooled and direct hosts are both listed', () => {
    expect(fleetDatabaseHostRefusal(database, env)).toBeNull()
  })

  it('refuses when either host is not listed, naming the host', () => {
    expect(
      fleetDatabaseHostRefusal(
        { ...database, directUrl: 'postgresql://r@other.example.net/ws' },
        env
      )
    ).toContain('other.example.net')
    expect(
      fleetDatabaseHostRefusal(
        { ...database, pooledUrl: 'postgresql://r@other.example.net/ws' },
        env
      )
    ).toContain('other.example.net')
  })

  it('refuses a DSN it cannot parse', () => {
    expect(fleetDatabaseHostRefusal({ ...database, directUrl: 'not a url' }, env)).not.toBeNull()
  })

  it('allows anything when no list is configured', () => {
    expect(
      fleetDatabaseHostRefusal(
        { pooledUrl: 'postgresql://r@x/ws', directUrl: 'postgresql://r@y/ws' },
        { ...POOLED, QUACKBACK_FLEET_ID: 'a' }
      )
    ).toBeNull()
  })
})
