// Feed generated Docusaurus builds to the actual static reader, offline.
// Only project names produced by vendor-projects.mjs are used in this test.
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import assert from 'node:assert/strict'
import { collect } from '../docusaurus-export/collect'
import { exportCommand } from '../docusaurus-export/index'

const [input, output] = process.argv.slice(2)
const base = await realpath(input!)
const site = 'https://docs.example.org/docs/'
const snapshot = await collect(
  site,
  async (raw) => {
    const url = new URL(raw)
    assert.equal(url.origin, new URL(site).origin)
    if (url.pathname === '/robots.txt') return new Response(null, { status: 404 })
    const sitemap = url.pathname === '/sitemap.xml'
    const path = await realpath(join(base, url.pathname, sitemap ? '' : 'index.html'))
    assert.ok(path.startsWith(base + sep))
    const value = await readFile(path)
    return new Response(value, {
      headers: { 'Content-Type': sitemap ? 'application/xml' : 'text/html' },
    })
  },
  async () => {}
)
// Exercise the command's real piped input, keeping the network offline.
// Both runs use the same snapshot so only the output option can differ.
const load = async (root: string) => {
  assert.equal(root, site)
  return snapshot
}
const dir = dirname(output!)
const files = async () => (await readdir(dir, { recursive: true })).sort()
const before = await files()
const preview = await exportCommand(['--link-media'], undefined, load)
assert.deepEqual(await files(), before)
const saved = await exportCommand(['--link-media', '--out', output!], async () => site, load)
assert.equal(preview.code, saved.code)
const summary = JSON.parse(preview.output)
assert.equal(summary.saved, false)
assert.deepEqual(JSON.parse(saved.output), { ...summary, saved: true })
assert.doesNotMatch(
  [preview.output, preview.warning, saved.output, saved.warning].join(' '),
  /https?:|\.md\b/
)
for (const item of ['', ...(await readdir(output!, { recursive: true }))]) {
  const info = await stat(join(output!, item))
  assert.equal(info.mode & 0o777, info.isDirectory() ? 0o700 : 0o600)
}
console.log(JSON.stringify({ summary, exit: saved.code }))
