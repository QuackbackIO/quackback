import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { importPlan } from './common.mjs'

// Keep the application's real limit enabled. Work against a disposable
// database of 213 posts and wait for the server's stated retry window.
export async function throttle({ check, cli, sql, signal }) {
  const proof = { seeded: 213 }
  await check(
    'Rate-limited pagination retains all rows and resumes at the advertised cursor',
    async () => {
      const args = ['posts', 'list', '--all', '--sort', 'newest', '--fields', 'id,title']
      const head = await cli([...args, '--limit', '1', '--max-pages', '25'], { code: 11 })
      assert.equal(head.error.code, 'incomplete_results')
      assert.equal(head.data.length, 25)
      const partial = await cli(
        [...args, '--limit', '1', '--max-pages', '100', '--cursor', head.meta.pagination.cursor],
        { code: 11 }
      )
      assert.equal(partial.error.code, 'rate_limited')
      assert.equal(partial.meta.complete, false)
      const { cursor, pages, hasMore } = partial.meta.pagination
      assert.equal(hasMore, true)
      assert.equal(pages, partial.data.length)
      assert.ok(pages > 0 && pages < 100)
      assert.equal(cursor, partial.data.at(-1).id)
      const seconds = partial.error.retryAfterSeconds
      assert.ok(Number.isInteger(seconds) && seconds > 0 && seconds <= 60)
      Object.assign(proof, { readBefore429: 25 + pages, retryAfterSeconds: seconds })
      await delay((seconds + 1) * 1000, null, { signal })
      const rest = await cli([...args, '--limit', '100', '--cursor', cursor])
      assert.equal(rest.meta.complete, true)
      const rows = [...head.data, ...partial.data, ...rest.data]
      assert.equal(new Set(rows.map((r) => r.id)).size, 213)
      const order = await sql`select title from posts order by created_at desc,id desc`
      assert.deepEqual(
        rows.map((r) => r.title),
        order.map((r) => r.title)
      )
      proof.resumed = rest.data.length
    }
  )
  return proof
}

export async function limits({ check, file, cli, sql, boardId }) {
  const proof = {}
  const inspect = (name) => ['import', 'inspect', name, '--from', 'csv']
  const offline = { key: null }
  const map = 'map.json'
  await check(
    'Source visibility survives an ignore mapping and blocks public planning before login',
    async () => {
      const rows = [
        { isPublic: false },
        { isPublished: false },
        { isArchived: true },
        { draft: true },
        { public: 'unknown' },
        { isPublic: true },
      ].map((flags, id) => ({
        id,
        title: 'Post ' + id,
        authorName: 'Example',
        visibility: 'public',
        ...flags,
      }))
      await file('audiences.json', rows)
      const cmd = ['import', 'inspect', 'audiences.json', '--from', 'json']
      const initial = await cli(cmd, offline)
      await file('audiences.map.json', {
        version: 1,
        source: 'json:audience',
        columns: initial.data.mappings,
        targetBoardId: boardId,
        visibility: 'public',
      })
      const reviewed = await cli([...cmd, '--map', 'audiences.map.json'], offline)
      assert.equal(reviewed.data.readiness.ready, 1)
      assert.equal(reviewed.data.issueCounts.restricted_record, 5)
      assert.equal(reviewed.meta.planning.status, 'needs_review')
      const blocked = await cli(importPlan('audiences.json', 'audiences.map.json', 'never.json'), {
        ...offline,
        code: 1,
      })
      assert.equal(blocked.error.code, 'unsupported_selection')
      assert.match(blocked.error.message, /unrestricted posts/)
      proof.restricted = reviewed.data.issueCounts.restricted_record
    }
  )
  await check(
    'Ambiguous JSON fields and out-of-range numeric identifiers are refused',
    async () => {
      for (const values of ['"isPublic":false,"isPublic":true', '"id":1e309']) {
        await file('ambiguous.json', '[{"title":"Example","authorName":"A",' + values + '}]')
        const result = await cli(['import', 'inspect', 'ambiguous.json', '--from', 'json'], {
          ...offline,
          code: 1,
        })
        assert.equal(result.error.code, 'invalid_json')
      }
      proof.ambiguous = 2
    }
  )
  await file(map, {
    version: 1,
    source: 'csv:boundaries',
    columns: {},
    targetBoardId: boardId,
    visibility: 'private',
  })
  await check('Exactly 100,000 table rows pass. One more is an incomplete scan.', async () => {
    const header = 'id\ttitle\tauthor_name\r\n'
    const rows = Array.from(
      { length: 100000 },
      (_, i) => String(i).padStart(6, '0') + '\tRow ' + i + '\tCasey'
    ).join('\r\n')
    const tsv = '\ufeff' + header + rows + '\r\n'
    await file('input.tsv', tsv)
    const ok = await cli([...inspect('input.tsv'), '--map', map], offline)
    assert.equal(ok.data.inventory.posts, 100000)
    assert.equal(ok.meta.planning.status, 'needs_review')
    assert.match(ok.meta.planning.message, /500/)
    proof.inspected = 100000
    await file('over.tsv', tsv + '100000\tExtra\tLee\r\n')
    const over = await cli(inspect('over.tsv'), { ...offline, code: 11 })
    assert.equal(over.error.code, 'incomplete_scan')
    proof.overLimit = 100001
  })
  await check(
    'Reject a 501st row and an oversized plan before making any API request',
    async () => {
      const header = 'id,title,content,author_name\n'
      for (const [n, length, reason] of [
        [501, 9, /500/],
        [500, 9000, /4 MiB/],
      ]) {
        const body = 'x'.repeat(length)
        const name = 'batch' + n + '.csv'
        await file(
          name,
          header +
            Array.from({ length: n }, (_, i) => i + ',Row ' + i + ',' + body + ',Alex').join('\n')
        )
        const local = await cli([...inspect(name), '--map', map], offline)
        assert.equal(local.meta.planning.status, 'needs_review')
        assert.match(local.meta.planning.message, reason)
        const result = await cli(importPlan(name, map, 'never.json'), { ...offline, code: 1 })
        assert.equal(result.error.code, 'unsupported_selection')
        assert.match(result.error.message, reason)
      }
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
    }
  )
  return proof
}
