/**
 * The production Compose file publishes the app on every interface unless the
 * operator names one: `APP_BIND=127.0.0.1` keeps the plain-http port to a
 * reverse proxy on the same host. Docker publishes ports past host firewalls,
 * so the bind address is the control an operator has.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../../../../..')
const compose = parse(readFileSync(resolve(root, 'docker-compose.prod.yml'), 'utf8')) as {
  services: Record<string, { ports?: string[] }>
}

/** Expand `${NAME:-default}` the way Compose does, for the names given. */
function interpolate(value: string, env: Record<string, string>): string {
  return value.replace(/\$\{(\w+):-([^}]*)\}/g, (_match, name: string, fallback: string) =>
    env[name] ? env[name] : fallback
  )
}

describe('production Compose app port', () => {
  const [mapping, ...others] = compose.services.app!.ports ?? []

  it('publishes one port, on every interface and port 3000 by default', () => {
    expect(others).toEqual([])
    // An empty host address is Docker's "all interfaces", IPv4 and IPv6 alike.
    expect(interpolate(mapping!, {})).toBe(':3000:3000')
  })

  it('binds only the interface and port the operator names', () => {
    expect(interpolate(mapping!, { APP_BIND: '127.0.0.1' })).toBe('127.0.0.1:3000:3000')
    expect(interpolate(mapping!, { APP_BIND: '127.0.0.1', APP_PORT: '8080' })).toBe(
      '127.0.0.1:8080:3000'
    )
  })

  it('is documented in the example environment file', () => {
    const example = readFileSync(resolve(root, '.env.prod.example'), 'utf8')
    expect(example).toMatch(/^# APP_BIND=127\.0\.0\.1$/m)
  })
})
