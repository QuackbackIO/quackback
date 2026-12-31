import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

export const observer = new URL('./observe.mjs', import.meta.url).href

export async function coverage(root) {
  const file = join(root, 'observed-routes.jsonl')
  const content = await readFile(file, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return ''
    throw e
  })
  const counts = {}
  for (const row of content.trim().split('\n').filter(Boolean)) {
    for (const [key, status] of JSON.parse(row)) {
      assert.ok(Number.isInteger(status) && status >= 100 && status <= 599, 'invalid HTTP status')
      counts[key] ??= {}
      counts[key][status] = (counts[key][status] ?? 0) + 1
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}
