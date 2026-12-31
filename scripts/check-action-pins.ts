#!/usr/bin/env bun
/**
 * Checks that every `uses:` reference in the workflow and composite action
 * files under `.github` is pinned to an immutable revision.
 *
 * A tag or branch can be moved to different code after review, so a reference
 * must end in a full 40-character commit SHA. A container reference
 * (`docker://`) must end in a `@sha256:` digest. A local reference (`./path`)
 * is part of this repository and needs no pin.
 *
 * Usage: bun scripts/check-action-pins.ts [directory]
 */
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scanRoot = path.resolve(process.argv[2] ?? path.join(repoRoot, '.github'))

const USES_LINE = /^\s*(?:-\s+)?["']?uses["']?\s*:\s*(.+)$/
const COMMIT_PIN = /^[\w.-]+\/[\w.-]+(?:\/[^@\s]+)?@[0-9a-f]{40}$/
const DIGEST_PIN = /^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/

export interface PinFinding {
  line: number
  reference: string
}

/** The reference a `uses:` value names, without quotes or a trailing comment. */
function referenceOf(rawValue: string): string {
  const value = rawValue.trim()
  const quote = value[0]
  if (quote === '"' || quote === "'") {
    const end = value.indexOf(quote, 1)
    return end === -1 ? value.slice(1) : value.slice(1, end)
  }
  return value.replace(/\s+#.*$/, '').trim()
}

export function isPinned(reference: string): boolean {
  if (reference.startsWith('./')) return true
  if (reference.startsWith('docker://')) return DIGEST_PIN.test(reference)
  return COMMIT_PIN.test(reference)
}

export function findUnpinned(source: string): PinFinding[] {
  const findings: PinFinding[] = []
  source.split('\n').forEach((text, index) => {
    const match = USES_LINE.exec(text)
    if (!match) return
    const reference = referenceOf(match[1])
    if (!isPinned(reference)) findings.push({ line: index + 1, reference })
  })
  return findings
}

function yamlFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

if (import.meta.main) {
  const files = yamlFiles(scanRoot)
  let unpinned = 0
  let references = 0
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    references += source.split('\n').filter((text) => USES_LINE.test(text)).length
    for (const finding of findUnpinned(source)) {
      unpinned += 1
      console.error(
        `${path.relative(process.cwd(), file)}:${finding.line}: "${finding.reference}" is not pinned to an immutable revision`
      )
    }
  }
  if (unpinned > 0) {
    console.error(
      `\n${unpinned} unpinned reference(s). Replace the tag with the full commit SHA and keep the tag in a trailing comment, e.g. "owner/action@<40-char sha> # v1".`
    )
    process.exit(1)
  }
  console.log(`${references} action reference(s) in ${files.length} file(s), all pinned.`)
}
