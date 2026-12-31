#!/usr/bin/env bun
/**
 * Skip budget: a ceiling on tests that are switched off.
 *
 * Counts every skip marker (`it.skip`, `test.skip`, `describe.skip`,
 * `it.fails`, `test.fixme`, `it.todo` and their chained forms) in tracked
 * source under `apps/` and `packages/`, and fails when the count is above the
 * number in `scripts/skip-budget.json`. Lowering that number is always
 * allowed; raising it is a reviewed change to that file.
 *
 * With `--base <ref>` it also reads the lines added since the merge base with
 * that ref and fails when an added marker carries no reason. A reason is one
 * of:
 *   - a comment on the marker's line or on the line above it, or
 *   - the conditional form with a description: `test.skip(condition, 'why')`.
 *
 * Usage: bun scripts/check-skip-budget.ts [--base origin/main]
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const MARKER =
  /\b(?:it|test|describe|suite)(?:\.[A-Za-z]+)*\.(?:skip|fails|fixme|todo)\b|\b(?:xit|xtest|xdescribe)\s*\(/g

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/

export interface Marker {
  /** 1-based line of the marker. */
  line: number
  /** Offset of the marker in the file text. */
  index: number
  /** Offset just past the marker. */
  end: number
}

/** Whether the text before `index` on its line puts it inside a comment. */
function inComment(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1
  const before = text.slice(lineStart, index)
  return before.includes('//') || /^\s*(?:\/\*|\*)/.test(before)
}

/** Skip markers in one file's text, ignoring ones written inside a comment. */
export function findMarkers(text: string): Marker[] {
  const markers: Marker[] = []
  for (const match of text.matchAll(MARKER)) {
    const index = match.index
    if (inComment(text, index)) continue
    const line = text.slice(0, index).split('\n').length
    markers.push({ line, index, end: index + match[0].length })
  }
  return markers
}

/**
 * The top-level arguments of the call that opens at or just after `from`,
 * as source text. Null when no call opens there.
 */
function callArguments(text: string, from: number): string[] | null {
  let i = from
  while (i < text.length && /\s/.test(text[i])) i++
  if (text[i - 1] !== '(' && text[i] !== '(') return null
  if (text[i] === '(') i++
  const args: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''
  for (; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (ch === '\\') current += text[++i] ?? ''
      else if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      current += ch
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    if (ch === ')' || ch === ']' || ch === '}') {
      if (depth === 0) break
      depth--
    }
    if (ch === ',' && depth === 0) {
      args.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) args.push(current.trim())
  return args
}

/** Whether a marker says why the test is off. */
export function hasReason(text: string, marker: Marker): boolean {
  const lines = text.split('\n')
  const own = lines[marker.line - 1] ?? ''
  if (/\/\/\s*\S/.test(own) || /\/\*.*\S.*\*\//.test(own)) return true
  const above = (lines[marker.line - 2] ?? '').trim()
  if (/^\/\/\s*\S/.test(above) || above.endsWith('*/')) return true

  // Conditional form: the first argument is a condition, not a test title,
  // and a description follows it.
  const args = callArguments(text, marker.end)
  if (!args || args.length < 2) return false
  return !/^['"`]/.test(args[0])
}

/** Line numbers added per file, from `git diff --unified=0` output. */
export function addedLines(diff: string): Map<string, Set<number>> {
  const added = new Map<string, Set<number>>()
  let current: Set<number> | null = null
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const file = line.slice(4).replace(/^b\//, '')
      current = file === '/dev/null' ? null : new Set()
      if (current) added.set(file, current)
      continue
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk && current) {
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])
      for (let n = start; n < start + count; n++) current.add(n)
    }
  }
  return added
}

function git(repoRoot: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
}

function main(): void {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const baseFlag = process.argv.indexOf('--base')
  const base = baseFlag === -1 ? null : process.argv[baseFlag + 1]

  const budget = JSON.parse(readFileSync(path.join(repoRoot, 'scripts/skip-budget.json'), 'utf8'))
    .max as number

  const files = git(repoRoot, ['ls-files', 'apps', 'packages'])
    .split('\n')
    .filter((file) => SOURCE_FILE.test(file))

  const byFile = new Map<string, { text: string; markers: Marker[] }>()
  let total = 0
  for (const file of files) {
    const text = readFileSync(path.join(repoRoot, file), 'utf8')
    if (!text.includes('.skip') && !/fails|fixme|todo|xit|xtest|xdescribe/.test(text)) continue
    const markers = findMarkers(text)
    if (markers.length === 0) continue
    byFile.set(file, { text, markers })
    total += markers.length
  }

  let failed = false
  process.stdout.write(`skip budget: ${total} skip marker(s), budget ${budget}\n`)
  if (total > budget) {
    failed = true
    process.stderr.write(
      `skip budget: ${total - budget} over budget. Re-enable a test, or raise "max" in ` +
        'scripts/skip-budget.json in a change that says why.\n'
    )
  } else if (total < budget) {
    process.stdout.write(
      `skip budget: ${budget - total} under budget. Lower "max" in scripts/skip-budget.json ` +
        `to ${total} to keep the gain.\n`
    )
  }

  if (base) {
    const diff = git(repoRoot, [
      'diff',
      '--unified=0',
      '--no-color',
      `${base}...HEAD`,
      '--',
      'apps',
      'packages',
    ])
    const unexplained: string[] = []
    for (const [file, lines] of addedLines(diff)) {
      const entry = byFile.get(file)
      if (!entry) continue
      for (const marker of entry.markers) {
        if (lines.has(marker.line) && !hasReason(entry.text, marker)) {
          unexplained.push(`${file}:${marker.line}`)
        }
      }
    }
    if (unexplained.length > 0) {
      failed = true
      for (const site of unexplained) process.stderr.write(`${site}  skip without a reason\n`)
      process.stderr.write(
        '\nskip budget: say why each new skip is there, in a comment on its line or the line ' +
          "above, or as the description in test.skip(condition, 'why').\n"
      )
    }
  }

  if (failed) process.exit(1)
}

if (import.meta.main) main()
