/**
 * Guard: every read of status components goes through `componentReadFilter`
 * (policy/status.ts), so which components a read sees is decided in one
 * place. A query that filters `deleted_at` by hand, or not at all, fails here.
 *
 * A read is a Drizzle `.from(statusComponents)`, a join on it,
 * `query.statusComponents`, or raw SQL `FROM`/`JOIN status_components`. The
 * filter must appear in the same statement: between the read and the next
 * blank line or the next read.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

// apps/web/src, from this file's directory.
const SRC = join(__dirname, '../../../../..')
const FILTER_MODULE = join(SRC, 'lib/server/policy/status.ts')

const READ =
  /\.from\(\s*statusComponents\s*\)|[jJ]oin\(\s*statusComponents\b|\bquery\.statusComponents\b|\b(?:FROM|JOIN)\s+"?status_components"?(?![\w"])/g
const FILTER = /\bcomponentReadFilter\(/
const MAX_STATEMENT = 1500

function sources(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '__tests__') continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sources(full))
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|gen)\./.test(entry.name)) out.push(full)
  }
  return out
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

/** Reads in `text`, each with whether its statement applies the filter. */
function componentReads(text: string): { line: number; filtered: boolean }[] {
  const matches = [...text.matchAll(READ)]
  return matches.map((m, i) => {
    const start = m.index ?? 0
    const nextRead = matches[i + 1]?.index ?? text.length
    const blankLine = text.indexOf('\n\n', start)
    const end = Math.min(
      nextRead,
      blankLine === -1 ? text.length : blankLine,
      start + MAX_STATEMENT
    )
    return { line: lineOf(text, start), filtered: FILTER.test(text.slice(start, end)) }
  })
}

describe('status component read path', () => {
  it('recognises a read that skips the filter and one that applies it', () => {
    const bypass = `const rows = await db
      .select()
      .from(statusComponents)
      .where(isNull(statusComponents.deletedAt))

    const other = componentReadFilter('team')`
    expect(componentReads(bypass)).toEqual([{ line: 3, filtered: false }])

    const routed = `await db.query.statusComponents.findMany({
      where: componentReadFilter('public'),
    })`
    expect(componentReads(routed)).toEqual([{ line: 1, filtered: true }])

    const raw = 'sql`SELECT 1 FROM status_components c WHERE c.deleted_at IS NULL`'
    expect(componentReads(raw)).toEqual([{ line: 1, filtered: false }])

    // Other tables whose names start with status_components are not reads.
    expect(componentReads('sql`FROM status_component_events`')).toEqual([])
  })

  it('every component read in apps/web/src goes through componentReadFilter', () => {
    const reads: string[] = []
    const bypasses: string[] = []
    for (const file of sources(SRC)) {
      if (file === FILTER_MODULE) continue
      const text = readFileSync(file, 'utf8')
      for (const read of componentReads(text)) {
        const at = `${relative(SRC, file)}:${read.line}`
        reads.push(at)
        if (!read.filtered) bypasses.push(at)
      }
    }
    expect(
      bypasses,
      `component reads that skip componentReadFilter:\n${bypasses.join('\n')}`
    ).toEqual([])
    // The scan finds the reads it guards; an empty scan would pass vacuously.
    expect(reads.length).toBeGreaterThanOrEqual(20)
  })
})
