/**
 * Server functions sanitise the editor's document before the write path
 * promotes uploaded files shown in it. Sanitising without `keepPipelineMedia`
 * strips an upload's src silently, so the image is lost with no refusal: every
 * server function's sanitise call must keep them for the promotion to see.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const functionsDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const CALL = 'sanitizeTiptapContent('

/** The argument text of every `sanitizeTiptapContent(...)` call in a source. */
function sanitiseCalls(source: string): string[] {
  const calls: string[] = []
  let at = source.indexOf(CALL)
  while (at >= 0) {
    let depth = 1
    let i = at + CALL.length
    while (depth > 0 && i < source.length) {
      if (source[i] === '(') depth++
      else if (source[i] === ')') depth--
      i++
    }
    calls.push(source.slice(at + CALL.length, i - 1))
    at = source.indexOf(CALL, i)
  }
  return calls
}

const sources = readdirSync(functionsDir)
  .filter((name) => name.endsWith('.ts'))
  .map((name) => ({ name, source: readFileSync(join(functionsDir, name), 'utf-8') }))

describe('server functions keep uploaded media for promotion', () => {
  it.each([
    ['posts.ts', 3],
    ['public-posts.ts', 2],
    ['post-status-bulk.ts', 1],
    ['changelog.ts', 2],
    ['changelog-translations.ts', 1],
    ['help-center.ts', 2],
  ])('%s sanitises %i documents', (name, count) => {
    const file = sources.find((s) => s.name === name)
    expect(file, name).toBeDefined()
    expect(sanitiseCalls(file!.source)).toHaveLength(count)
  })

  it('every sanitise call passes keepPipelineMedia: true', () => {
    const lost = sources.flatMap(({ name, source }) =>
      sanitiseCalls(source)
        .filter((args) => !/keepPipelineMedia:\s*true/.test(args))
        .map((args) => `${name}: sanitizeTiptapContent(${args.trim()})`)
    )
    expect(lost).toEqual([])
  })

  it('finds a call that drops the flag', () => {
    expect(sanitiseCalls('a(sanitizeTiptapContent(doc(x)), sanitizeTiptapContent(y, {}))')).toEqual(
      ['doc(x)', 'y, {}']
    )
  })
})
