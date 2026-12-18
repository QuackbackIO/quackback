/**
 * The editor's server functions for an entry's languages: reading where each
 * language stands and one version's text needs only draft access (like the
 * REST GETs, so a contributor sees the language bar); every write needs
 * changelog.manage.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'changelog-translations.ts'), 'utf-8')

function permissionFor(fnName: string): string | null {
  const re = new RegExp(
    `export const ${fnName}\\s*=\\s*createServerFn[\\s\\S]*?requireAuth\\(\\{\\s*permission:\\s*PERMISSIONS\\.(\\w+)`
  )
  return source.match(re)?.[1] ?? null
}

const exported = [...source.matchAll(/export const (\w+Fn)\s*=\s*createServerFn/g)].map((m) => m[1])
const reads = ['getChangelogLanguagesFn', 'getChangelogTranslationFn']

describe('changelog translation server-fn permissions', () => {
  it.each(reads)('%s reads with changelog.view_draft', (fnName) => {
    expect(permissionFor(fnName)).toBe('CHANGELOG_VIEW_DRAFT')
  })

  it.each(exported.filter((fn) => !reads.includes(fn)))('%s needs changelog.manage', (fnName) => {
    expect(permissionFor(fnName)).toBe('CHANGELOG_MANAGE')
  })

  it('covers every server function in the file', () => {
    expect(exported).toEqual(expect.arrayContaining(reads))
    expect(exported.length).toBeGreaterThan(reads.length)
  })
})
