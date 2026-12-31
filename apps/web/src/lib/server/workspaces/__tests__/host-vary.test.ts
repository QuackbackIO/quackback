/**
 * No publicly cacheable response may omit `Vary: Host`.
 *
 * Under pooled tenancy the `Host` header chooses the database, so every route
 * path is shared by every workspace while the body is not. An origin server's own
 * cache keys on the authority, but a shared cache in front of the app may key
 * only on the path or on the origin's own hostname. That would serve workspace
 * A's branding, widget config or asset to workspace B, with nothing erroring
 * and nothing in the application logs.
 *
 * A source scan rather than a response assertion, deliberately. Asserting on
 * the handlers we remembered to test would only cover the ones we already
 * thought about; the risk is the *next* cacheable route, written by someone who
 * has not read this file. This is the same shape as the repo's existing
 * `dep-graph` and `authz-matrix` scanners.
 *
 * The allowlist is for responses that genuinely do not vary by workspace. It is
 * empty today, and adding an entry should require saying why in the entry.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROUTES_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../routes')

/** Responses that are byte-identical for every workspace. Justify every entry. */
const ALLOWLIST: ReadonlyArray<{ file: string; why: string }> = []

function sourceFiles(dir: string, acc: string[] = []): string[] {
  // A missing directory returns nothing rather than throwing, so a moved route
  // tree fails the "found routes to scan at all" assertion below with a legible
  // message instead of crashing collection — which reads as an infrastructure
  // problem rather than as the guard reporting that it has gone blind.
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return acc
  }
  for (const entry of entries) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sourceFiles(full, acc)
    else if (/\.tsx?$/.test(entry) && !full.includes('__tests__')) acc.push(full)
  }
  return acc
}

/**
 * Scanned **per response**, not per file.
 *
 * A file-level check is not good enough, and this is not a hypothetical: a
 * scripted edit once put both `Vary` lines into a route's private-portal branch
 * — which returns an empty body — while the main response, the one every
 * crawler and CDN actually receives, got none. The file contained the string
 * `Vary: 'Host'`, so a file-level regex passed it, and the guard reported green
 * on a route that was live and wrong.
 *
 * So each `Cache-Control` occurrence is judged against the header object it
 * sits in: walk out to the enclosing `{ … }` and require `Vary` (or the shared
 * helper) *there*. The helper alone also counts, because it emits both keys
 * together and cannot be split apart the way two hand-written lines can.
 */
export interface CacheableResponse {
  /** 1-based line of the Cache-Control (or helper) occurrence. */
  line: number
  variesOnHost: boolean
}

function stripComments(text: string): string {
  return text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
}

/** The `{ … }` object literal containing `index`, found by brace balance. */
function enclosingObject(text: string, index: number): string {
  let depth = 0
  let start = -1
  for (let i = index; i >= 0; i--) {
    const ch = text[i]
    if (ch === '}') depth++
    else if (ch === '{') {
      if (depth === 0) {
        start = i
        break
      }
      depth--
    }
  }
  if (start < 0) return ''
  depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return text.slice(start)
}

export function scanResponses(text: string): CacheableResponse[] {
  const stripped = stripComments(text)
  const out: CacheableResponse[] = []
  // The helper emits Cache-Control and Vary together, so it is its own witness.
  const helper = /privateWorkspaceCacheHeaders\s*\(/g
  for (const m of stripped.matchAll(helper)) {
    out.push({ line: lineOf(stripped, m.index ?? 0), variesOnHost: true })
  }
  const literal = /['"`]?Cache-Control['"`]?\s*:\s*[^,\n]*(?:public,\s*max-age=|s-maxage=)/gi
  for (const m of stripped.matchAll(literal)) {
    const obj = enclosingObject(stripped, m.index ?? 0)
    out.push({
      line: lineOf(stripped, m.index ?? 0),
      variesOnHost: /Vary['"`]?\s*:\s*['"`][^'"`]*Host/i.test(obj),
    })
  }
  return out
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

describe('every cacheable response varies on Host', () => {
  const files = sourceFiles(ROUTES_DIR)

  it('found routes to scan at all', () => {
    // Without this, a broken path would make the whole suite pass by scanning
    // nothing — the exact "test that could not have failed" shape.
    expect(files.length).toBeGreaterThan(50)
  })

  it('every cacheable RESPONSE declares Vary: Host', () => {
    const offenders: string[] = []
    for (const file of files) {
      const rel = relative(ROUTES_DIR, file)
      if (ALLOWLIST.some((a) => a.file === rel)) continue
      for (const r of scanResponses(readFileSync(file, 'utf8'))) {
        if (!r.variesOnHost) offenders.push(`${rel}:${r.line}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('actually finds the cacheable responses it is meant to be guarding', () => {
    // The previous assertion passes trivially if the regex matches nothing.
    // Pin the count so a change that stops detecting them is loud.
    const total = files.reduce((n, f) => n + scanResponses(readFileSync(f, 'utf8')).length, 0)
    expect(total).toBeGreaterThanOrEqual(10)
  })
})

describe('the scanner judges each response, not each file', () => {
  // The shape that got through: one branch carries Vary, the branch that serves
  // the cacheable body does not. A file-level check sees the string and passes.
  const MIXED = `
    export const handler = async () => {
      if (isPrivate) {
        return new Response('', {
          headers: { 'Cache-Control': 'public, max-age=3600', Vary: 'Host' },
        })
      }
      return new Response(body, {
        headers: { 'Cache-Control': 'public, max-age=3600' },
      })
    }
  `

  it('flags the response that omits Vary even when a sibling branch has it', () => {
    const results = scanResponses(MIXED)
    expect(results).toHaveLength(2)
    expect(results.filter((r) => !r.variesOnHost)).toHaveLength(1)
  })

  it('passes a file where every cacheable response carries Vary', () => {
    const ok = MIXED.replace(
      "headers: { 'Cache-Control': 'public, max-age=3600' },",
      "headers: { 'Cache-Control': 'public, max-age=3600', Vary: 'Host' },"
    )
    expect(scanResponses(ok).every((r) => r.variesOnHost)).toBe(true)
  })

  it('does not credit a Vary that sits in a different object in the same file', () => {
    const decoy = `
      const unrelated = { Vary: 'Host' }
      const res = new Response(b, { headers: { 'Cache-Control': 'public, max-age=60' } })
    `
    expect(scanResponses(decoy).some((r) => !r.variesOnHost)).toBe(true)
  })
})

describe('privateWorkspaceCacheHeaders', () => {
  it('lets only the browser cache, and always varies on Host first', async () => {
    const { privateWorkspaceCacheHeaders } = await import('../http-cache')
    expect(privateWorkspaceCacheHeaders(60)).toEqual({
      'Cache-Control': 'private, max-age=60',
      Vary: 'Host',
    })
    expect(privateWorkspaceCacheHeaders(3600, 'Accept-Encoding')).toEqual({
      'Cache-Control': 'private, max-age=3600',
      Vary: 'Host, Accept-Encoding',
    })
  })
})

describe('per-workspace responses on shared paths stay out of shared caches', () => {
  // These paths are identical for every workspace and the body is not. A shared
  // cache that keys on the path alone (or on the origin's own hostname, when
  // several workspace hosts reach one origin) would serve one workspace's body
  // to another. `private` keeps them in the browser, which keys on the full URL.
  // Every response these routes send, errors included, must say so: a response
  // with no Cache-Control is heuristically cacheable by a shared cache.
  const ROUTES = [
    'sitemap[.]xml.ts',
    'hc/sitemap[.]xml.ts',
    'api/widget/config[.]json.ts',
    'api/widget/sdk[.]js.ts',
  ]

  it.each(ROUTES)('%s: every response is private or no-store', (rel) => {
    const problems = perWorkspaceRouteProblems(readFileSync(join(ROUTES_DIR, rel), 'utf8'))
    expect(problems).toEqual([])
  })
})

describe('perWorkspaceRouteProblems', () => {
  it('flags a response that sends no Cache-Control at all', () => {
    const src = `return new Response('Not Found', { status: 404 })`
    expect(perWorkspaceRouteProblems(src)).toHaveLength(1)
  })

  it('flags a shared-cache constant, headers.set and a public literal', () => {
    expect(
      perWorkspaceRouteProblems(`r.headers.set('Cache-Control', PUBLIC_CACHE_CONTROL)`)
    ).not.toEqual([])
    expect(
      perWorkspaceRouteProblems(`r.headers.set('Cache-Control', 'public, max-age=60')`)
    ).not.toEqual([])
    expect(
      perWorkspaceRouteProblems(
        `new Response(b, { headers: { 'Cache-Control': 'public, max-age=1', Vary: 'Host' } })`
      )
    ).not.toEqual([])
  })

  it('accepts the helper inline, through a headers variable, and no-store', () => {
    const src = `
      const headers = { 'Content-Type': 'x', ...privateWorkspaceCacheHeaders(60) }
      new Response(a, { headers })
      new Response(b, { headers: { ...headers, 'Content-Encoding': 'br' } })
      new Response(c, { headers: { ...privateWorkspaceCacheHeaders(60) } })
      new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    `
    expect(perWorkspaceRouteProblems(src)).toEqual([])
  })
})

/** The argument text of the call whose `(` is at `open`, by paren balance. */
function callArgs(text: string, open: number): string {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') {
      depth--
      if (depth === 0) return text.slice(open + 1, i)
    }
  }
  return text.slice(open + 1)
}

const PRIVATE_OR_NO_STORE =
  /privateWorkspaceCacheHeaders\s*\(|['"`]Cache-Control['"`]\s*:\s*['"`][^'"`]*no-store/

/**
 * Problems in a per-workspace route: any `new Response(...)` whose init neither
 * uses the private helper nor sends no-store (directly or through a `const`
 * headers object it spreads), and any shared-cache directive anywhere.
 */
export function perWorkspaceRouteProblems(source: string): string[] {
  const text = stripComments(source)
  const problems: string[] = []
  if (/PUBLIC_CACHE_CONTROL|public,\s*max-age|s-maxage/.test(text)) {
    problems.push('shared-cache directive')
  }
  for (const m of text.matchAll(/headers\.set\(\s*['"`]Cache-Control['"`]\s*,([^)]*)\)/gi)) {
    if (!/no-store/.test(m[1] ?? ''))
      problems.push(`headers.set at line ${lineOf(text, m.index ?? 0)}`)
  }
  for (const m of text.matchAll(/new Response\s*\(/g)) {
    const args = callArgs(text, (m.index ?? 0) + m[0].length - 1)
    if (PRIVATE_OR_NO_STORE.test(args)) continue
    const names = [...args.matchAll(/\.\.\.(\w+)|\{\s*(headers)\s*\}/g)].map((n) => n[1] ?? n[2])
    const viaVariable = names.some((name) => {
      const decl = new RegExp(`const\\s+${name}\\b[^=]*=\\s*\\{`).exec(text)
      return decl
        ? PRIVATE_OR_NO_STORE.test(enclosingObject(text, decl.index + decl[0].length))
        : false
    })
    if (!viaVariable) problems.push(`response at line ${lineOf(text, m.index ?? 0)}`)
  }
  return problems
}
