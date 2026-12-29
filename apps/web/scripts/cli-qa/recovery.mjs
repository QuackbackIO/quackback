import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { importPlan } from './common.mjs'

// Discard a response only after the real server has completed the request.
// Always connect to the fixture's original loopback address. Never log headers.
async function withInterruptedReplies(origin, key, exercise) {
  const fixture = new URL(origin)
  assert.equal(fixture.protocol, 'http:')
  assert.equal(fixture.hostname, '127.0.0.1')
  assert.ok(fixture.port)
  assert.equal(fixture.origin, origin)
  const requests = []
  let discard,
    remaining = 0
  const server = createServer(async (req, res) => {
    try {
      const route = new URL(req.url, fixture)
      assert.equal(route.origin, origin)
      assert.ok(route.pathname.startsWith('/api/v1/'))
      // Only the path and query come from the incoming request.
      const url = new URL(fixture)
      url.pathname = route.pathname
      url.search = route.search
      assert.equal(req.headers.authorization === 'Bearer ' + key, true)
      const headers = new Headers()
      for (const name of ['authorization', 'content-type', 'if-match'])
        if (req.headers[name]) headers.set(name, req.headers[name])
      const body = await buffer(req)
      const reply = await fetch(url, {
        headers,
        method: req.method,
        redirect: 'error',
        body: body.length ? body : undefined,
        signal: AbortSignal.timeout(15000),
      })
      const data = Buffer.from(await reply.arrayBuffer())
      const path = req.method + ' ' + url.pathname.slice('/api/v1'.length)
      requests.push({ path, status: reply.status, preview: url.searchParams.has('dry_run') })
      if (reply.ok && remaining > 0 && discard(path, url)) {
        remaining--
        res.destroy()
        return
      }
      for (const name of ['content-type', 'etag']) {
        const value = reply.headers.get(name)
        if (value) res.setHeader(name, value)
      }
      res.writeHead(reply.status)
      res.end(data)
    } catch {
      res.writeHead(502)
      res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await exercise({
      env: { QUACKBACK_URL: 'http://127.0.0.1:' + server.address().port },
      lose(predicate, count = 1) {
        discard = predicate
        remaining = count
      },
      committed(path) {
        return requests.filter((r) => r.path === path && !r.preview && r.status < 300).length
      },
    })
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
}

async function feedbackMap({ boardId, cli, lab, file, read }) {
  const input = join(lab.examples, 'feedback')
  await cli(['import', 'inspect', input, '--write-map', 'template.json'], { key: null })
  await file('map.json', {
    ...(await read('template.json')),
    source: 'csv:recovery',
    targetBoardId: boardId,
  })
  return (name) => importPlan(input, 'map.json', name + '.json')
}

export async function recovery(w) {
  const { cli, file, check, keys, origin, sql } = w
  const plan = await feedbackMap(w)
  await withInterruptedReplies(origin, keys.admin, async ({ env, lose, committed }) => {
    await check('A lost staging response leaves zero posts and no import history', async () => {
      lose((path) => path === 'POST /imports/plans')
      const lost = await cli(plan('lost'), { env, code: 1 })
      assert.equal(lost.error.code, 'preview_unconfirmed')
      assert.equal(committed('POST /imports/plans'), 1)
      const [row] =
        await sql`SELECT (SELECT count(*)::int FROM import_runs) AS runs, (SELECT count(*)::int FROM posts) AS posts`
      assert.deepEqual(row, { runs: 0, posts: 0 })
    })
    await check(
      'A committed import survives a lost receipt without a second automatic write',
      async () => {
        const id = (await cli(plan('fresh'), { env })).data.planId
        lose((path) => path === 'POST /imports/runs')
        const apply = ['import', 'apply', 'fresh.json', '--yes']
        const lost = await cli(apply, { env, code: 12 })
        assert.equal(lost.data.runId, id)
        assert.equal(lost.error.code, 'outcome_unknown')
        assert.equal(lost.error.retryable, false)
        assert.ok(lost.error.hint.includes('import status ' + id))
        assert.equal(committed('POST /imports/runs'), 1)
        assert.equal((await cli(['import', 'status', id], { env })).data.status, 'completed')
        const report = 'GET /imports/runs/' + id + '/report'
        lose((path) => path === report)
        assert.equal((await cli(['import', 'verify', id], { env })).meta.matched, 2)
        assert.equal(committed(report), 2)
        assert.equal(committed('POST /imports/runs'), 1)
        assert.equal((await cli(apply, { env })).data.runId, id)
        const [row] =
          await sql`SELECT (SELECT count(*)::int FROM import_runs) AS runs, (SELECT count(*)::int FROM posts) AS posts`
        assert.deepEqual(row, { runs: 1, posts: 2 })
      }
    )
    const second = (path, url) => path === 'GET /posts' && url.searchParams.has('cursor')
    await check('Retry just the dropped page with no gaps or duplicates', async () => {
      const before = committed('GET /posts')
      lose(second)
      const recovered = await cli(['posts', 'list', '--limit', '1', '--all'], { env })
      assert.equal(committed('GET /posts') - before, 3)
      assert.equal(recovered.meta.complete, true)
      assert.deepEqual(recovered.data, (await cli(['posts', 'list'])).data)
    })
    await check(
      'A missing second page after all three tries keeps the previous rows and an exact resume cursor',
      async () => {
        const before = committed('GET /posts')
        lose(second, 3)
        const part = await cli(['posts', 'list', '--limit', '1', '--all'], { env, code: 11 })
        assert.equal(committed('GET /posts') - before, 4)
        assert.equal(part.data.length, 1)
        assert.equal(part.meta.complete, false)
        assert.equal(part.meta.pagination.cursor, part.data[0].id)
        const rest = await cli(
          ['posts', 'list', '--cursor', part.meta.pagination.cursor, '--all'],
          { env }
        )
        assert.deepEqual([...part.data, ...rest.data], (await cli(['posts', 'list'])).data)
      }
    )
    await check('Recover a published release by key after the receipt was lost', async () => {
      await file('notes.md', '## Release notes\n\nA faster inbox.')
      const publish = [
        'changelog',
        'publish',
        '--key',
        'acme/cli@v1',
        '--title',
        'A faster inbox',
        '--file',
        'notes.md',
        '--yes',
      ]
      lose((path) => path === 'POST /changelog/releases')
      const lost = await cli(publish, { env, code: 12 })
      assert.equal(lost.error.code, 'outcome_unknown')
      assert.equal(lost.data.key, 'acme/cli@v1')
      assert.equal(committed('POST /changelog/releases'), 1)
      const recovered = await cli(publish, { env })
      assert.equal(recovered.data.payloadDigest, lost.data.payloadDigest)
      assert.equal((await sql`SELECT count(*)::int AS n FROM changelog_entries`)[0].n, 1)
    })
    await check(
      'A lost settings response can be reconciled without repeating the change',
      async () => {
        const welcomeMessage = 'Welcome after recovery'
        await file('patch.json', { welcomeMessage })
        await cli(
          ['settings', 'plan', 'messenger', '--file', 'patch.json', '--out', 'change.json'],
          { env }
        )
        lose(
          (path, url) => path === 'PATCH /settings/messenger' && !url.searchParams.has('dry_run')
        )
        const apply = ['settings', 'apply', 'change.json', '--yes']
        const lost = await cli(apply, { env, code: 12 })
        assert.equal(lost.error.code, 'outcome_unknown')
        assert.match(lost.error.hint, /quackback settings get messenger/)
        assert.equal(lost.error.retryable, false)
        assert.equal(
          (await cli(['settings', 'get', 'messenger'], { env })).data.value.welcomeMessage,
          welcomeMessage
        )
        assert.equal((await cli(apply, { env, code: 1 })).error.code, 'stale_plan')
        assert.equal(committed('PATCH /settings/messenger'), 1)
      }
    )
  })
}

export async function expiry(w) {
  const { cli, check, read, file, sql } = w
  const plan = await feedbackMap(w)
  const apply = (name) => ['import', 'apply', name + '.json', '--yes']
  await check('A staged snapshot expiring before apply requires a fresh plan', async () => {
    const id = (await cli(plan('short'))).data.planId
    const changed =
      await sql`UPDATE kv_store SET expires_at = now() - interval '1 second' WHERE key = ${'reviewed-import:v2:' + id}`
    assert.equal(changed.count, 1)
    const lost = await cli(apply('short'), { code: 1 })
    assert.equal(lost.error.serverCode, 'IMPORT_NOT_FOUND')
    assert.equal((await sql`SELECT count(*)::int AS n FROM posts`)[0].n, 0)
  })
  await check('Edited destination names cannot approve a different import', async () => {
    await cli(plan('clean'))
    const saved = await read('clean.json')
    saved.review.destination.name = 'Other destination'
    await file('edited.json', saved)
    const edited = await cli(apply('edited'), { code: 1 })
    assert.equal(edited.error.code, 'stale_plan')
    assert.equal((await sql`SELECT count(*)::int AS n FROM import_runs`)[0].n, 0)
  })
  await check('Completed run and reconciliation outlive the temporary preview', async () => {
    const id = (await cli(apply('clean'))).data.runId
    await sql`DELETE FROM kv_store WHERE key = ${'reviewed-import:v2:' + id}`
    assert.equal((await cli(apply('clean'))).data.runId, id)
    assert.equal((await cli(['import', 'verify', id])).meta.matched, 2)
    assert.equal((await sql`SELECT count(*)::int AS n FROM posts`)[0].n, 2)
  })
}
