/**
 * Reading and writing the flat JSON catalogues (src/locales/<code>.json) for
 * the language tooling scripts. Never loaded by the app.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type Catalogue = Record<string, string>

export const LOCALES_DIR = join(import.meta.dirname, '..')

export function cataloguePath(code: string, dir = LOCALES_DIR): string {
  return join(dir, `${code}.json`)
}

export function readCatalogue(code: string, dir = LOCALES_DIR): Catalogue {
  return JSON.parse(readFileSync(cataloguePath(code, dir), 'utf8')) as Catalogue
}

/** The catalogue's text as the repo keeps it: two-space JSON, real characters, a final newline. */
export function formatCatalogue(catalogue: Catalogue): string {
  return `${JSON.stringify(catalogue, null, 2)}\n`
}

export function writeCatalogue(code: string, catalogue: Catalogue, dir = LOCALES_DIR): void {
  writeFileSync(cataloguePath(code, dir), formatCatalogue(catalogue))
}

/** A key's group: everything up to its last dot. */
function groupOf(key: string): string {
  const dot = key.lastIndexOf('.')
  return dot === -1 ? '' : key.slice(0, dot + 1)
}

/**
 * The catalogue with `additions` set. A key it has keeps its place and takes
 * the new value; a new key goes after the last key of its group (the key up
 * to its last dot), or at the end when the group is new, so a diff shows only
 * the added lines and no existing line moves.
 */
export function withKeys(catalogue: Catalogue, additions: Catalogue): Catalogue {
  const entries = Object.entries(catalogue)
  const added = new Map<string, [string, string][]>()
  const atEnd: [string, string][] = []
  const lastOfGroup = new Map<string, string>()
  for (const [key] of entries) lastOfGroup.set(groupOf(key), key)
  const updated: Catalogue = {}
  for (const [key, value] of Object.entries(additions)) {
    if (key in catalogue) {
      updated[key] = value
      continue
    }
    const anchor = lastOfGroup.get(groupOf(key))
    if (anchor === undefined) atEnd.push([key, value])
    else added.set(anchor, [...(added.get(anchor) ?? []), [key, value]])
  }
  const out: Catalogue = {}
  for (const [key, value] of entries) {
    out[key] = key in updated ? updated[key] : value
    for (const [k, v] of added.get(key) ?? []) out[k] = v
  }
  for (const [k, v] of atEnd) out[k] = v
  return out
}
