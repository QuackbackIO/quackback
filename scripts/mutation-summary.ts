/**
 * Reduce a mutation report to one score per source file, as a Markdown table.
 *
 * The report itself names every mutant and what became of it. This prints the
 * score and nothing else, so it is the only part of a run that is published.
 *
 * Usage: bun scripts/mutation-summary.ts [report.json]
 */
import { existsSync, readFileSync } from 'node:fs'

interface Report {
  files: Record<string, { mutants: { status: string }[] }>
}

const DETECTED = new Set(['Killed', 'Timeout'])
const UNDETECTED = new Set(['Survived', 'NoCoverage'])

const reportPath = process.argv[2] ?? 'reports/mutation/mutation.json'
const config = JSON.parse(readFileSync('stryker.config.json', 'utf8')) as { mutate: string[] }

const lines = ['## Mutation score', '']

if (!existsSync(reportPath)) {
  lines.push('No report was produced.')
} else {
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report
  lines.push('| File | Score |', '| --- | ---: |')
  // Only the files the run mutates: an incremental report also carries files
  // that have since left the list.
  for (const file of config.mutate) {
    const mutants = report.files[file]?.mutants ?? []
    const detected = mutants.filter((m) => DETECTED.has(m.status)).length
    const undetected = mutants.filter((m) => UNDETECTED.has(m.status)).length
    const total = detected + undetected
    const score = total === 0 ? 'n/a' : `${((detected / total) * 100).toFixed(1)}%`
    lines.push(`| \`${file}\` | ${score} |`)
  }
}

process.stdout.write(`${lines.join('\n')}\n`)
