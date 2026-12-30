import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const roadmap = 'roadmap_' + suffix
const status = 'post_status_' + suffix
const a = { id: 'post_' + suffix, title: 'Offline mode', statusId: status }
const b = { ...a, id: a.id.slice(0, -1) + 'r', title: 'Share drafts' }
const route = '/roadmaps/' + roadmap + '/posts'
const named = ['roadmaps', 'posts', roadmap]
const api = ['api', 'get', route]
const page = (items, total, hasMore) => ({ data: { items, total, hasMore } })

test('the named list and API agree about whether a single page exhausts the list', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) => {
    const last = url.searchParams.has('cursor')
    send({
      data: [last ? b : a],
      meta: { pagination: { hasMore: !last, cursor: last ? null : a.id } },
    })
  })
  for (const args of [
    ['posts', 'list'],
    ['api', 'get', '/posts'],
  ]) {
    const first = await cli(args, { env })
    assert.equal(first.meta.complete, false)
    assert.equal(first.meta.pagination.cursor, a.id)
    const all = await cli([...args, '--all'], { env })
    assert.equal(all.meta.complete, true)
    assert.deepEqual(
      all.data.map((p) => p.id),
      [a.id, b.id]
    )
  }
})

test('roadmap pages keep the existing object and support offset, fields, filters and --all', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) =>
    send(url.searchParams.get('offset') === '1' ? page([b], 2, false) : page([a], 2, true))
  )
  const first = await cli(named, { env })
  assert.deepEqual(first.data, page([a], 2, true).data)
  assert.equal(first.meta.complete, false)
  assert.equal(first.meta.pagination.nextOffset, 1)
  assert.equal(first.meta.pagination.mode, 'offset')
  const text = (await cli([...named, '--human'], { env })).stdout
  assert.match(text, /Offline mode/)
  assert.match(text, /--offset 1/)
  const raw = (await cli([...api, '--human'], { env })).stdout
  assert.match(raw, /--query/)
  assert.doesNotMatch(raw, /--offset /)
  const tail = await cli([...named, '--offset', '1', '--all', '--fields', 'items'], { env })
  assert.deepEqual(tail.data, { items: [b] })
  assert.equal(tail.meta.complete, true)
  assert.equal(tail.meta.pagination.nextOffset, null)
  for (const args of [
    [...named, '--limit', '1', '--status', status],
    [...api, '--query', JSON.stringify({ limit: 1, statusId: status })],
  ]) {
    const full = await cli([...args, '--all'], { env })
    assert.deepEqual(full.data, page([a, b], 2, false).data)
    assert.equal(full.meta.complete, true)
    assert.equal(full.meta.pagination.pages, 2)
    assert.equal(full.meta.pagination.nextOffset, null)
    assert.equal(calls.at(-1).url.searchParams.get('offset'), '1')
    for (const call of calls.slice(-2)) {
      assert.equal(call.url.pathname, '/api/v1' + route)
      assert.equal(call.url.searchParams.get('statusId'), status)
      assert.equal(call.url.searchParams.get('limit'), '1')
    }
    const cap = await cli([...args, '--all', '--max-pages', '1'], { env, code: 11 })
    assert.equal(cap.meta.complete, false)
    assert.equal(cap.meta.pagination.nextOffset, 1)
    assert.equal(cap.error.code, 'incomplete_results')
    assert.deepEqual(cap.data, page([a], 2, true).data)
    assert.match(cap.error.message, /offset.*1/i)
  }
})

for (const args of [named, api]) {
  test(args.join(' ') + ' keeps the retry delay and last good roadmap offset', async (t) => {
    const { cli } = await sandbox(t)
    let limited = true
    const { env } = await mock(t, ({ url }, send) => {
      if (!url.searchParams.has('offset')) return send(page([a], 2, true))
      assert.equal(url.searchParams.get('offset'), '1')
      if (limited) return send({}, 429, { 'Retry-After': '90' })
      send(page([b], 2, false))
    })
    const partial = await cli([...args, '--all'], { env, code: 11 })
    assert.equal(partial.meta.pagination.nextOffset, 1)
    assert.equal(partial.error.retryAfterSeconds, 90)
    const hint = partial.error.hint
    assert.match(hint, /^Retry after 90 seconds\..*Keep the same filters/)
    if (args === named) assert.match(hint, /--offset 1/)
    else {
      assert.match(hint, /"offset":1.*--query/)
      assert.doesNotMatch(hint, /--offset /)
    }
    const human = await cli([...args, '--all', '--human'], { env, code: 11 })
    assert.ok(human.stderr.includes(hint))
    limited = false
    const resume = args === named ? ['--offset', '1'] : ['--query', '{"offset":1}']
    const tail = await cli([...args, ...resume, '--all'], { env })
    assert.deepEqual(tail.data.items, [b])
    assert.equal(tail.meta.complete, true)
  })
}

test('roadmaps keep only trusted pages if continuation fails or the list changes', async (t) => {
  const { cli } = await sandbox(t)
  let next
  const { env } = await mock(t, ({ url }, send) => {
    if (!url.searchParams.has('offset')) return send(page([a], 2, true))
    if (!next) return send({ error: { code: 'BAD_REQUEST' } }, 400)
    return send(next)
  })
  for (next of [
    page([a], 2, false),
    page([b], 3, true),
    page([], 2, false),
    page([b], 2, true),
    page([{}], 2, false),
    { data: { items: [b] } },
    null,
  ]) {
    const result = await cli([...named, '--all'], { env, code: 11 })
    assert.equal(result.meta.complete, false)
    assert.equal(result.meta.pagination.pages, 1)
    assert.deepEqual(result.data, page([a], 2, true).data)
    assert.ok(result.error)
    assert.doesNotMatch(result.error.hint ?? '', /--offset|--query/)
    if (result.error.code === 'incomplete_results') {
      assert.equal(result.meta.pagination.nextOffset, null)
      assert.match(result.error.message, /restart/i)
    } else {
      assert.equal(result.meta.pagination.nextOffset, 1)
    }
  }
})

test('a contradictory first roadmap page never claims success', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) => send(page([a], 2, false)))
  const result = await cli(named, { env, code: 11 })
  assert.equal(result.error.code, 'incomplete_results')
  assert.equal(result.meta.complete, false)
  assert.equal(result.data, null)
})

test('a saved offset past the new total explains why to restart and retains the count', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) => send(page([], 2, false)))
  const result = await cli([...named, '--offset', '3'], { env, code: 11 })
  assert.deepEqual(result.data, page([], 2, false).data)
  assert.equal(result.meta.complete, false)
  assert.equal(result.meta.pagination.nextOffset, null)
  assert.match(result.error.message, /offset.*restart/i)
  const atEnd = await cli([...named, '--offset', '2'], { env })
  assert.equal(atEnd.meta.complete, true)
})

test('the 32 MiB limit keeps the last good roadmap offset before projecting fields', async (t) => {
  const { cli } = await sandbox(t)
  const title = 'x'.repeat(11 * 1024 * 1024)
  const { env, calls } = await mock(t, ({ url }, send) => {
    const offset = Number(url.searchParams.get('offset') || 0)
    const id = a.id.slice(0, -1) + offset
    send(page([{ id, title }], 3, offset < 2))
  })
  const result = await cli([...named, '--all', '--fields', 'total'], { env, code: 11 })
  assert.equal(calls.length, 3)
  assert.deepEqual(result.data, { total: 3 })
  assert.equal(result.meta.complete, false)
  assert.equal(result.meta.pagination.nextOffset, 2)
  assert.equal(result.meta.pagination.pages, 2)
  assert.match(result.error.message, /32 MiB/)
})

test('empty roadmaps are complete, invalid options make no request', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send(page([], 0, false)))
  for (const args of [
    [...named, '--max-pages', '5'],
    [...named, '--offset', '-1'],
    [...api, '--query', '{"offset":-1}'],
    ['api', 'get', '/boards', '--all'],
  ])
    await cli(args, { env, code: 2 })
  assert.equal(calls.length, 0)
  const empty = await cli([...named, '--all'], { env })
  assert.deepEqual(empty.data, page([], 0, false).data)
  assert.equal(empty.meta.complete, true)
  assert.equal(empty.meta.pagination.nextOffset, null)
  assert.equal(calls.length, 1)
})
