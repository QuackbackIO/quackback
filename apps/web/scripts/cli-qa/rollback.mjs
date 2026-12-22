// Force a failure at the final insert, after a full selection and all record
// links exist inside the transaction. Only installed in a new QA database.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { importPlan } from './common.mjs'
import { auditArticles, auditPosts } from './scale-audit.mjs'
import { articleBatch, mappedPost, postBatch, size, syntheticPost } from './scale-inputs.mjs'

async function count(sql) {
  const [row] = await sql`select
    (select count(*)::int from posts) posts,
    (select count(*)::int from principal) people,
    (select count(*)::int from post_tag_assignments) tags,
    (select count(*)::int from kb_articles) articles,
    (select count(*)::int from import_runs) runs,
    (select count(*)::int from import_record_links) links,
    (select count(*)::int from import_run_reviews) reviews`
  return row
}

async function failReceipt(sql) {
  // Unlike application rows, sequence increments survive a rollback. Count
  // attempts here to detect any automatic retry of a write that returned 500.
  const [db] = await sql`select current_database() as name`
  assert.match(db.name, /^qb_cli_test_[0-9a-f]{12}_rollback(posts|drafts)$/)
  await sql`create sequence qa_receipt_attempts`
  await sql`create function qa_receipt_failure() returns trigger language plpgsql as $$
    begin
      if (select count(*) from import_record_links) = 500
        and (select count(*) from import_runs) = 1
        and ((select count(*) from posts) + (select count(*) from kb_articles)) = 500
      then
        perform nextval('qa_receipt_attempts');
      end if;
      raise exception 'qa_receipt_failure';
    end $$`
  await sql`create trigger qa_stop before insert on import_run_reviews
    for each row execute function qa_receipt_failure()`
}

async function rehearse(w, article) {
  const { sql, cli, read, file, dir, check, categoryId, boardId, authorId } = w
  const type = article ? 'markdown' : 'csv'
  const source = join(dir, 'input')
  if (article) await articleBatch(source, type, 0)
  else await postBatch(source, type, 0)
  const proof = { type }
  let id
  const initial = await count(sql)
  const apply = ['import', 'apply', 'review.json', '--yes']
  await check('Stage 500 rows without making them visible', async () => {
    const scan = await cli(
      ['import', 'inspect', source, '--from', type, '--write-map', 'original.json'],
      { key: null }
    )
    proof.sha256 = scan.data.source.sha256
    const template = await read('original.json')
    const target = article
      ? { targetCategoryId: categoryId, authorId }
      : mappedPost(type, template, boardId)
    await file('map.json', { ...template, ...target, source: type + ':rollback' })
    const { data } = await cli([...importPlan(source, 'map.json', 'review.json'), '--from', type])
    assert.deepEqual(data.totals, { rows: size, create: size, unchanged: 0 })
    id = data.planId
    assert.deepEqual(await count(sql), initial)
    proof.staged = size
  })
  if (!id) return proof
  await failReceipt(sql)
  await check(
    'Fail the last insert and return the review ID without retrying the write',
    async () => {
      const result = await cli(apply, { code: 12 })
      assert.equal(result.data.runId, id)
      assert.equal(result.error.code, 'outcome_unknown')
      assert.equal(result.error.retryable, false)
      assert.ok(result.error.hint.includes('import status ' + id))
      assert.ok(!JSON.stringify(result).includes('qa_receipt_failure'))
      const [seq] =
        await sql`select last_value::int as attempts, is_called from qa_receipt_attempts`
      assert.deepEqual(seq, { attempts: 1, is_called: true })
      proof.attempts = seq.attempts
      proof.exit = 12
    }
  )
  await check('Roll back content, people, mappings, tags, run and review together', async () => {
    assert.deepEqual(await count(sql), initial)
    for (const cmd of ['status', 'verify']) {
      const state = await cli(['import', cmd, id], { code: 1 })
      assert.equal(state.error.code, 'import_not_found')
      assert.equal(state.error.serverCode, 'IMPORT_NOT_FOUND')
    }
    proof.rolledBack = size
  })
  await sql`drop trigger qa_stop on import_run_reviews`
  await check(
    'Three clients explicitly retry the same review and receive one completed run',
    async () => {
      const responses = await Promise.all(Array.from({ length: 3 }, () => cli(apply)))
      assert.ok(responses.every((r) => r.data.runId === id && r.data.status === 'completed'))
      const final = await count(sql)
      assert.deepEqual([final.runs, final.reviews, final.links], [1, 1, size])
      assert.equal((await cli(['import', 'status', id])).data.status, 'completed')
      proof.retries = responses.length
      proof.runs = final.runs
    }
  )
  await check('Verify every receipt destination and compare the stored records', async () => {
    const result = await cli(['import', 'verify', id])
    assert.equal(result.meta.matched, size)
    assert.equal(new Set(result.data.records.map((row) => row.targetId)).size, size)
    assert.ok(
      result.data.records.every((row) => row.match === 'matched' && row.action === 'created')
    )
    proof.verified = size
    proof.stored = article
      ? await auditArticles(sql, size, size)
      : await auditPosts(sql, size, syntheticPost)
    const final = await count(sql)
    assert.equal(final.people - initial.people, article ? 0 : proof.stored.historicalProfiles)
  })
  return proof
}

export const rollback = {
  rollbackposts: (w) => rehearse(w, false),
  rollbackdrafts: (w) => rehearse(w, true),
}
