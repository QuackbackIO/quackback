import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { importPlan } from './common.mjs'
import { auditPosts, auditArticles, checkDestinations, sweep } from './scale-audit.mjs'

import {
  size as batchSize,
  articleBatches,
  postType,
  articleType,
  postBatch,
  articleBatch,
  mappedPost,
  expectedPost,
} from './scale-inputs.mjs'
import { packedFixture } from './packed-fixture.mjs'
const elapsed = (start) => Math.round(performance.now() - start)

// The web app uses 100 API requests per minute by default. Reserve a little
// headroom for setup. Space windows from completion of the last reservation
// to avoid assuming anything about server clock alignment.
function pacer(signal, stats) {
  let used = 2
  return async function reserve(requests) {
    signal.throwIfAborted()
    if (used + requests > 96) {
      const start = performance.now()
      await delay(61000, null, { signal })
      stats.pacingMs += elapsed(start)
      used = 0
    }
    used += requests
  }
}

export async function scale(w) {
  const { cli, signal, batches, mix, boardId, categoryId, authorId, check, file, read, sql } = w
  const stats = {
    mix,
    posts: 0,
    drafts: 0,
    planned: 0,
    verified: 0,
    replayed: 0,
    pacingMs: 0,
    sweeps: [],
    batches: [],
  }
  const reserve = pacer(signal, stats)
  await w.checkpoint(stats)
  const docs = articleBatches(batches, mix)
  const goal = batches * batchSize,
    articles = docs * batchSize
  let batchNo = 0
  const mapped = new Set()
  const samples = new Map()
  async function batch(kind, offset, create, unchanged = 0) {
    const article = kind === 'article'
    const type = article ? articleType(offset, mix) : postType(offset, mix)
    const map = type + '.json',
      out = 'plan-' + ++batchNo + '.json'
    const dir = join(w.dir, 'selection-' + batchNo)
    let inputRows = batchSize
    if (article) await articleBatch(dir, type, offset)
    else inputRows = await postBatch(dir, type, offset)
    const zip = mix && (batchNo % 3 === 0 || unchanged > 0)
    const source = zip ? 'input-' + batchNo + '.zip' : dir
    if (zip) await packedFixture(dir, join(w.dir, source))
    const flags = ['--from', type]
    const opts = ['import', 'inspect', source, ...flags]
    const initial = !mapped.has(type)
    // Plan and verify use two requests each. Apply also re-reads the reviewed plan.
    await reserve(7)
    const start = performance.now()
    const { data, meta } = await cli(
      [...opts, ...(initial ? ['--write-map', 'initial-' + map] : ['--map', map])],
      { key: null, code: initial && type === 'canny-ideas' ? 1 : 0 }
    )
    assert.equal(data.source.type, type)
    assert.equal(data.inventory[article ? 'articles' : 'posts'], create + unchanged)
    if (article) assert.equal(data.inventory.internalLinks, (create + unchanged) * 2)
    if (initial) {
      const template = await read('initial-' + map)
      const target = article
        ? { targetCategoryId: categoryId, authorId }
        : mappedPost(type, template, boardId)
      await file(map, { ...template, ...target, source: type + ':scale' })
      mapped.add(type)
      const ready = await cli([...opts, '--map', map], { key: null })
      assert.equal(ready.meta.planning.status, 'ready', ready.meta.planning.message)
    } else assert.equal(meta.planning.status, 'ready', meta.planning.message)
    const review = await cli([...importPlan(source, map, out), ...flags])
    assert.deepEqual(review.data.totals, { rows: create + unchanged, create, unchanged })
    assert.equal(review.data.destination.visibility, article ? 'draft' : 'private')
    const id = review.data.planId
    stats.planned += create + unchanged
    const applied = await cli(['import', 'apply', out, '--yes'])
    assert.equal(applied.data.runId, id)
    assert.equal(applied.meta.complete, true)
    const verified = await cli(['import', 'verify', id])
    assert.equal(verified.meta.complete, true)
    assert.equal(verified.meta.matched, create + unchanged)
    if (initial) {
      const records = verified.data.records
      assert.equal(records.length, batchSize)
      const ids = [records[0].targetId, records.at(-1).targetId]
      samples.set(type, { kind, ids, offset, size: batchSize })
    }
    stats.verified += verified.meta.matched
    stats[article ? 'drafts' : 'posts'] += create
    stats.replayed += unchanged
    stats.batches.push({
      kind,
      type,
      offset,
      inputRows,
      zip,
      sha256: data.source.sha256,
      create,
      unchanged,
      ms: elapsed(start),
    })
    await w.checkpoint(stats)
    if (batchNo === 1 || batchNo % 10 === 0)
      console.log(
        'Scale writes',
        stats.posts,
        'posts,',
        stats.drafts,
        'drafts,',
        stats.verified,
        'matches'
      )
    return { id, out }
  }
  await check('Start with no feedback or articles', async () => {
    assert.equal((await sql`select count(*)::int as n from posts`)[0].n, 0)
    assert.equal((await sql`select count(*)::int as n from kb_articles`)[0].n, 0)
  })
  let first
  await check(goal + ' feedback posts through inspect, plan, apply and verify', async () => {
    for (let i = 0; i < goal; i += batchSize) {
      const saved = await batch('post', i, batchSize)
      if (!i) first = saved
    }
  })
  await check(articles + ' draft articles with ' + articles * 2 + ' internal links', async () => {
    for (let i = 0; i < articles; i += batchSize) await batch('article', i, batchSize)
  })
  if (stats.posts !== goal || stats.drafts !== articles) return stats
  await check('Replay a full plan, overlap 499 posts and re-verify the first plan', async () => {
    await batch('post', 0, 0, batchSize)
    await batch('post', goal - batchSize + 1, 1, batchSize - 1)
    await reserve(5)
    assert.equal((await cli(['import', 'apply', first.out, '--yes'])).data.runId, first.id)
    assert.equal((await cli(['import', 'verify', first.id])).meta.matched, batchSize)
  })
  await check('Replan all 500 linked drafts in the first batch', async () => {
    await batch('article', 0, 0, batchSize)
  })
  await check('All stored post fields and historical authors agree with the input', async () => {
    stats.feedback = await auditPosts(sql, goal + 1, (n) => expectedPost(n, goal, mix))
  })
  await check(
    'Every article remains a draft and every link resolves to the intended page',
    async () => {
      stats.documents = await auditArticles(sql, articles, batchSize)
    }
  )
  await check('One distinct mapping per post and draft', async () => {
    const links =
      await sql`select kind,count(*)::int n,count(distinct target_id)::int ids from import_record_links group by kind order by kind`
    assert.deepEqual(
      [...links],
      [
        { kind: 'article', n: articles, ids: articles },
        { kind: 'post', n: goal + 1, ids: goal + 1 },
      ]
    )
  })
  await check('Read back two receipt targets per format after all replays', async () => {
    assert.equal(samples.size, mapped.size)
    stats.receiptTargets = await checkDestinations(w, samples, reserve, (n) =>
      expectedPost(n, goal, mix)
    )
  })
  await w.checkpoint(stats)
  await sweep(w, stats, reserve)
  return stats
}
