// Loaded in a packaged Node CLI process ONLY by the local lab. Count HTTP
// status codes against known operation templates. No URLs, headers, input,
// response data, command arguments or path parameters go into the report.
import { channel } from 'node:diagnostics_channel'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.TMPDIR
const origin = process.env.QUACKBACK_URL
if (root && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '')) {
  const file = new URL('../../../../../packages/cli/src/api/manifest.json', import.meta.url)
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const operations = Object.keys(manifest)
    .map((key) => {
      const [method, path] = key.split(' ')
      const parts = ('/api/v1' + path).split('/')
      const fixed = parts.filter((p) => !p.startsWith('{')).length
      return { key, method, parts, fixed }
    })
    .sort((a, b) => b.fixed - a.fixed)
  const matches = []
  channel('undici:request:headers').subscribe(({ request, response }) => {
    if (request.origin !== origin || typeof request.path !== 'string') return
    const path = request.path.split('?', 1)[0].split('/')
    const op = operations.find(
      (o) =>
        o.method === request.method &&
        o.parts.length === path.length &&
        o.parts.every((value, i) => value.startsWith('{') || value === path[i])
    )
    matches.push([op?.key ?? 'other', response.statusCode])
  })
  process.on('exit', () => {
    if (matches.length)
      appendFileSync(join(root, 'observed-routes.jsonl'), JSON.stringify(matches) + '\n', {
        mode: 0o600,
      })
  })
}
