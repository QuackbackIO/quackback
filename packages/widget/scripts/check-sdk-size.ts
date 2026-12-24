/**
 * Guard the host SDK's size.
 *
 * dist/browser.js is the script every embedding page loads (served as
 * /api/widget/sdk.js), so it must stay small and must never bundle React.
 * Run after `bun run build`:
 *   bun run check:size
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'

/**
 * Gzipped (default level) budget for dist/browser.js. Raise it deliberately,
 * in the PR that needs the extra bytes, with the reason in its description.
 */
export const BUDGET_GZIP_BYTES = 18 * 1024 + 512

/** Present in every React build (element type symbols); absent from the SDK. */
const REACT_MARKER = 'Symbol.for("react.'

/** Problems with an SDK bundle: over the gzip budget, or React bundled in. */
export function checkSdk(source: string, budgetBytes: number): string[] {
  const problems: string[] = []
  const gzip = gzipSync(source).byteLength
  if (gzip > budgetBytes) {
    problems.push(`SDK is ${gzip} B gzipped, over the budget of ${budgetBytes} B.`)
  }
  if (source.includes(REACT_MARKER)) {
    problems.push(`SDK bundles React (found ${REACT_MARKER}); the host SDK must not.`)
  }
  return problems
}

if (import.meta.main) {
  const path = join(import.meta.dirname, '..', 'dist', 'browser.js')
  if (!existsSync(path)) {
    console.error(`check-sdk-size: ${path} not found, run \`bun run build\` first.`)
    process.exit(2)
  }
  const source = readFileSync(path, 'utf-8')
  const raw = Buffer.byteLength(source)
  const gzip = gzipSync(source).byteLength
  const brotli = brotliCompressSync(source).byteLength
  console.log(
    `dist/browser.js: ${raw} B raw, ${gzip} B gzip (budget ${BUDGET_GZIP_BYTES} B), ${brotli} B brotli`
  )
  const problems = checkSdk(source, BUDGET_GZIP_BYTES)
  for (const problem of problems) console.error(`FAIL: ${problem}`)
  process.exit(problems.length > 0 ? 1 : 0)
}
