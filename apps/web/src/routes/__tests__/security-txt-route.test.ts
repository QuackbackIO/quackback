// @vitest-environment node
/**
 * /.well-known/security.txt is a plain-text RFC 9116 file: the contact
 * details from SECURITY.md, the policy link, the preferred language and an
 * expiry that is always ahead of the request, by less than a year.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSecurityTxt } from '@/lib/server/security-txt'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: (path: string) => (opts: unknown) => ({ path, options: opts }),
}))

import { Route } from '../[.]well-known.security[.]txt'

type Handlers = { GET: () => Promise<Response> }
const route = Route as unknown as { path: string; options: { server: { handlers: Handlers } } }

function fieldsOf(body: string): Array<[string, string]> {
  return body
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const colon = line.indexOf(':')
      return [line.slice(0, colon), line.slice(colon + 1).trim()]
    })
}

const valuesOf = (body: string, name: string) =>
  fieldsOf(body)
    .filter(([field]) => field === name)
    .map(([, value]) => value)

const DAY_MS = 24 * 60 * 60 * 1000

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /.well-known/security.txt', () => {
  it('is served at the well-known path as plain text', async () => {
    expect(route.path).toBe('/.well-known/security.txt')
    const response = await route.options.server.handlers.GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('vary')).toBe('Host')
  })

  it('carries the required and expected fields', async () => {
    const body = await (await route.options.server.handlers.GET()).text()
    expect(valuesOf(body, 'Contact')).toEqual([
      'mailto:security@quackback.io',
      'https://github.com/QuackbackIO/quackback/security/advisories/new',
    ])
    expect(valuesOf(body, 'Policy')).toEqual([
      'https://github.com/QuackbackIO/quackback/blob/main/SECURITY.md',
    ])
    expect(valuesOf(body, 'Preferred-Languages')).toEqual(['en'])
    expect(valuesOf(body, 'Expires')).toHaveLength(1)
    expect(body.endsWith('\n')).toBe(true)
  })

  it('expires relative to the time of the request', async () => {
    vi.useFakeTimers()
    for (const now of ['2031-03-04T05:06:07Z', '2040-12-31T23:59:59Z']) {
      vi.setSystemTime(new Date(now))
      const body = await (await route.options.server.handlers.GET()).text()
      const [expires] = valuesOf(body, 'Expires')
      const ahead = new Date(expires).getTime() - new Date(now).getTime()
      expect(ahead, now).toBeGreaterThan(358 * DAY_MS)
      expect(ahead, now).toBeLessThan(365 * DAY_MS)
    }
  })
})

describe('buildSecurityTxt', () => {
  it('writes Expires as an RFC 3339 timestamp at the start of a UTC day', () => {
    const [expires] = valuesOf(buildSecurityTxt(new Date('2031-03-04T05:06:07Z')), 'Expires')
    expect(expires).toBe('2032-02-27T00:00:00.000Z')
  })

  it('names the contact address that SECURITY.md and the docs give', () => {
    const repoRoot = join(import.meta.dirname, '..', '..', '..', '..', '..')
    const [mailto] = valuesOf(buildSecurityTxt(new Date()), 'Contact')
    const address = mailto.replace('mailto:', '')
    expect(readFileSync(join(repoRoot, 'SECURITY.md'), 'utf8')).toContain(address)
    expect(readFileSync(join(repoRoot, 'docs', 'security.md'), 'utf8')).toContain(address)
  })
})
