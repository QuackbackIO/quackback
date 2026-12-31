import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'
import { zip } from './zip.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const planId = 'import_run_' + suffix
const boardId = 'board_' + suffix
const identity = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: null,
  keyKind: 'workspace',
  scopes: ['read:feedback', 'write:settings', 'write:feedback'],
  capabilities: { importPosts: true, importDrafts: true },
}
const plan = ['import', 'plan', 'export', '--map', 'map.json', '--out', 'plan.json']
const apply = ['import', 'apply', 'plan.json']
const verify = ['import', 'verify', planId]
const status = ['import', 'status', planId]
const post =
  'id,title,author_email,votes,extra\n001,Requested feature,private@example.org,3,secret-cell\n'
const mapping = {
  version: 1,
  columns: { extra: 'ignore' },
  source: 'csv:acme',
  targetBoardId: boardId,
  visibility: 'private',
  votes: 'counts_only',
}

test('the CLI compatibility table names registered database migrations', async () => {
  const readme = await readFile(new URL('../docs/reference.md', import.meta.url), 'utf8')
  const directory = new URL('../../db/drizzle/', import.meta.url)
  const { entries } = JSON.parse(await readFile(new URL('meta/_journal.json', directory), 'utf8'))
  const migrations = [...readme.matchAll(/migration `(\d{4}_[a-z0-9_]+)`/g)]
  for (const name of ['reviewed_imports', 'changelog_releases']) {
    assert.ok(
      migrations.some(([, tag]) => tag.slice(5) === name),
      'Missing ' + name
    )
  }
  for (const [, tag] of migrations) {
    assert.ok(
      entries.some((entry) => entry.tag === tag),
      'Unknown migration ' + tag
    )
    assert.ok((await stat(new URL(tag + '.sql', directory))).isFile())
  }
})

async function setup(t) {
  const files = await sandbox(t)
  await files.file('export/posts.csv', post)
  await files.file('map.json', JSON.stringify(mapping))
  const state = { mode: 'ok', writes: 0, summary: null, selected: null }
  const api = await mock(t, ({ method, url, body }, send, res) => {
    const route = url.pathname.slice('/api/v1/'.length)
    if (
      (state.mode === 'oversizePreview' && route === 'imports/plans') ||
      (state.mode === 'oversizeApply' && route === 'imports/runs')
    )
      return res.writeHead(413, { 'content-length': 512, connection: 'close' }).end('partial')
    if (state.disconnect === route) return res.destroy()
    if (state.interrupt === route)
      return send({ data: { private: 'do not show' } }, state.status, { 'retry-after': '30' })
    if (state.mode === 'noRoute' && route.startsWith('imports/'))
      return send({ error: { message: 'private response' } }, 404)
    if (state.mode === 'noRun' && route.startsWith('imports/'))
      return send({ error: { code: 'IMPORT_NOT_FOUND', message: 'private response' } }, 404)
    if (route === 'me') {
      if (state.mode === 'different')
        return send({ data: { ...identity, workspaceId: 'workspace_' + '0'.repeat(26) } })
      if (state.mode === 'limited')
        return send({ data: { ...identity, capabilities: { importPosts: false } } })
      return send({ data: identity })
    }
    if (route === 'imports/plans' && method === 'POST') {
      if (state.issue) return send({ error: state.issue }, 409)
      if (state.mode === 'lostPreview') return res.destroy()
      if (state.mode === 'redirectPreview') return send({}, 307, { Location: '/elsewhere' })
      if (state.mode === 'invalidPreview') return send({ unexpected: true })
      if (state.mode === 'failedPreview') return send({ error: { code: 'PREVIEW_FAILURE' } }, 503)
      state.selected = body
      state.summary = {
        planId,
        snapshot: 'a'.repeat(64),
        workspaceId:
          state.mode === 'wrongPreviewWorkspace' ? 'workspace_' + '0'.repeat(26) : body.workspaceId,
        sourceDigest: body.sourceDigest,
        mappingDigest: body.mappingDigest,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        kind: body.kind,
        excluded: body.excluded,
        ...(body.kind === 'post'
          ? { historicalVotes: body.records.reduce((n, r) => n + r.voteCount, 0) }
          : {}),
        ...(state.mode === 'extra' ? { private: 'do not store' } : {}),
        totals: { rows: body.records.length, create: body.records.length, unchanged: 0 },
        destination:
          body.kind === 'post'
            ? {
                id: boardId,
                name: 'Feature requests',
                visibility: body.visibility,
                revision: 'b'.repeat(64),
              }
            : {
                id: body.categoryId,
                name: 'Documentation',
                visibility: 'draft',
                authorId: body.authorId,
                locale: 'en',
                revision: 'b'.repeat(64),
              },
      }
      if (body.updateDrafts) {
        const replace = state.mode === 'draftUpdate'
        state.summary.updates = replace
          ? [
              {
                record: body.records.length,
                articleId: 'article_' + suffix,
                previous: 'a'.repeat(64),
                proposed: 'b'.repeat(64),
              },
            ]
          : []
        if (state.secondDraft) {
          state.summary.updates.unshift({
            ...state.summary.updates[0],
            record: 2,
            articleId: 'article_' + '0'.repeat(26),
          })
        }
        state.summary.totals.update = state.summary.updates.length
        if (replace) {
          state.summary.totals.create = 0
          state.summary.totals.unchanged = body.records.length - state.summary.updates.length
        }
      }
      return send({ data: state.summary })
    }
    if (route === 'imports/plans/' + planId + '/diff') {
      if (state.reviewIssue) return send({ error: state.reviewIssue }, 409)
      const record = Number(url.searchParams.get('record'))
      const { title, content } = state.selected.records[record - 1]
      return send({
        data: {
          planId,
          workspaceId: identity.workspaceId,
          snapshot: state.summary.snapshot,
          articleId: state.summary.updates[0].articleId,
          record,
          before: { title: state.previousTitle, content: 'Previous private text' },
          source: { title, content },
        },
      })
    }
    if (route === 'imports/plans/' + planId)
      return send({
        data:
          state.mode === 'stale' ? { ...state.summary, snapshot: 'b'.repeat(64) } : state.summary,
      })
    const done = { runId: state.runId ?? planId, status: 'completed', summary: state.summary }
    if (route === 'imports/runs' && method === 'POST') {
      state.writes++
      if (state.mode === 'lost') return res.destroy()
      if (state.mode === 'bad')
        return send({ data: { ...done, summary: { ...state.summary, snapshot: 'c'.repeat(64) } } })
      if (state.mode === 'changed') return send({ error: { code: 'STALE_IMPORT' } }, 412)
      if (state.reviewIssue) return send({ error: state.reviewIssue }, 409)
      return send({ data: done })
    }
    if (route === 'imports/runs/' + planId) {
      if (state.mode === 'pending') return send({ data: { runId: planId, status: 'running' } })
      if (state.mode === 'failed')
        return send({ data: { runId: planId, status: 'failed', private: 'DO NOT ECHO' } })
      return send({ data: done })
    }
    if (route === 'imports/runs/' + planId + '/report') {
      const item = {
        record: 1,
        ...(state.summary.kind === 'post'
          ? { historicalVotes: state.mode === 'votes' ? 4 : 3, targetId: 'post_' + suffix }
          : { targetId: 'article_' + suffix }),
        sourceKey: 'c'.repeat(64),
        action: 'created',
        match: 'matched',
      }
      const records =
        state.mode === 'missing'
          ? []
          : state.mode === 'duplicate'
            ? [item, { ...item, record: 2 }]
            : state.mode === 'edited'
              ? [{ ...item, match: 'changed' }]
              : [item]
      if (state.second) records.push(state.second)
      return send({ data: { ...done, records, complete: true, matched: records.length } })
    }
    return send({}, 404)
  })
  return { ...files, ...api, state }
}

test('preview validates the selection before sending anything and requires explicit exclusions', async (t) => {
  const { cli, file, cwd, calls, env, state } = await setup(t)
  for (const [patch, code] of [
    [{ source: 'csv:replace-me' }, 2],
    [{ targetBoardId: 'no' }, 2],
    [{ votes: 'individual' }, 1],
    [{ columns: {} }, 1],
  ]) {
    await file('map.json', JSON.stringify({ ...mapping, ...patch }))
    await cli(plan, { env, code })
  }
  await file('map.json', JSON.stringify(mapping))
  await file('export/comments.csv', 'id,post_id,body\n123,001,not-selected\n')
  assert.equal((await cli(plan, { env, code: 1 })).error.code, 'unsupported_selection')
  assert.equal(calls.length, 0)
  const scan = await cli(['import', 'inspect', 'export', '--map', 'map.json', '--posts-only'], {
    env,
  })
  assert.equal(scan.meta.planning.status, 'ready')
  assert.equal(scan.data.inventory.comments, 1)
  assert.equal(calls.length, 0)
  const result = await cli([...plan, '--posts-only', '--exit-code'], { env, code: 10 })
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'POST']
  )
  assert.deepEqual(result.data.excluded, {
    authorEmails: 1,
    columns: 1,
    relatedRecords: 1,
    tables: 1,
    voteTotals: 0,
  })
  assert.equal(result.meta.applied, false)
  const body = state.selected
  assert.equal(body.records[0].title, 'Requested feature')
  assert.equal(body.records[0].authorName, 'Imported author')
  assert.equal(body.records[0].voteCount, 3)
  assert.match(body.records[0].id, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(
    JSON.stringify(body),
    /private@example|not-selected|csv:acme|secret-cell|qb_TEST/
  )
  const path = join(cwd, 'plan.json')
  assert.equal('batch' in JSON.parse(await readFile(path, 'utf8')), false)
  assert.doesNotMatch(
    await readFile(path, 'utf8'),
    /Requested feature|private@example|not-selected|csv:acme|secret-cell|qb_TEST/
  )
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await cli(plan, { env, code: 1 })).error.code, 'file_exists')
  assert.equal(calls.length, 2)
})

const inspectFeedback = ['import', 'inspect', 'export', '--map', 'map.json']
const sourceId = (i) => String(i).padStart(7, '0')
const makeExport = (size) =>
  'id,title,author_email,votes,extra\n' +
  Array.from(
    { length: size },
    (_, i) => sourceId(i) + ',Idea ' + i + ',synthetic@example.test,' + (i % 7) + ',ignored\n'
  ).join('')

function checkBatchProfile(text, articles = false) {
  assert.ok(text.includes('quackback import plan --profile "<name>"'), text)
  if (articles) assert.ok(text.includes('quackback docs plan --profile "<name>"'), text)
  assert.equal(text.split('Use the same profile name.').length, 2, text)
  assert.doesNotMatch(text, /work-private/)
}

test('feedback batches cover 1,201 stable IDs exactly once and stage only the selected posts', async (t) => {
  const { cli, file, cwd, env, calls, state } = await setup(t)
  await file('export/posts.csv', makeExport(1201))
  const report = await cli([
    ...inspectFeedback,
    '--profile',
    'work-private',
    '--report',
    'offline.json',
  ])
  const { planning } = report.meta
  assert.equal(planning.status, 'needs_review')
  checkBatchProfile(planning.message)
  assert.equal(planning.code, 'unsupported_selection')
  assert.match(planning.message, /500 posts.*4 MiB.*3 plans.*--batch/)
  const { batches } = planning
  assert.deepEqual(
    batches.map((b) => b.id),
    [1, 2, 3].map((n) => n + '-1cd0c8a26085b04c2f41')
  )
  assert.deepEqual(
    batches.map((b) => [b.firstRecord, b.lastRecord, b.records]),
    [
      [1, 500, 500],
      [501, 1000, 500],
      [1001, 1201, 201],
    ]
  )
  const saved = await readFile(join(cwd, 'offline.json'), 'utf8')
  assert.deepEqual(JSON.parse(saved).meta.planning.batches, batches)
  assert.doesNotMatch(saved, /synthetic@example|Idea 101/)
  const human = await cli([...inspectFeedback, '--human'], { env })
  assert.match(human.stdout.replace(/\s+/g, ' '), /500 posts.*4 MiB.*3 plans/)
  assert.ok(human.stdout.includes('Batch 3 of 3 · posts 1001–1201 · --batch ' + batches[2].id))
  const missing = await cli(plan, { env, code: 1 })
  assert.equal(missing.error.code, 'unsupported_selection')
  assert.match(missing.error.message, /500 posts.*4 MiB.*3 plans.*import inspect.*--batch/)
  assert.equal(calls.length, 0)
  const records = []
  for (const batch of batches) {
    const out = 'part-' + batch.number + '.json'
    const result = await cli([...plan.slice(0, -1), out, '--batch', batch.id], { env })
    assert.deepEqual(result.meta.batch, batch)
    const savedPlan = JSON.parse(await readFile(join(cwd, out), 'utf8'))
    assert.deepEqual(savedPlan.batch, batch)
    assert.equal(savedPlan.review.planId, result.data.planId)
    assert.equal(result.data.totals.rows, batch.records)
    assert.equal(result.meta.applied, false)
    const sent = state.selected
    assert.equal(sent.records.length, batch.records)
    assert.equal(sent.excluded.authorEmails, batch.records)
    assert.equal(sent.sourceDigest, report.data.source.sha256)
    assert.equal(sent.account, createHash('sha256').update(mapping.source).digest('hex'))
    assert.equal(sent.batch, undefined)
    assert.ok(!JSON.stringify(sent).includes(batch.id))
    assert.doesNotMatch(await readFile(join(cwd, out), 'utf8'), /Idea \d|synthetic@example/)
    records.push(...sent.records)
  }
  assert.equal(records.length, 1201)
  assert.equal(new Set(records.map((r) => r.id)).size, 1201)
  for (const [i, r] of records.entries()) {
    assert.equal(r.id, createHash('sha256').update(sourceId(i)).digest('hex'))
    assert.equal(r.title, 'Idea ' + i)
    assert.equal(r.voteCount, i % 7)
  }
  assert.equal(state.writes, 0)
  assert.equal(calls.filter((c) => c.method === 'POST').length, 3)
})

test('batch details stay local and older plans still apply without them', async (t) => {
  const { cli, file, cwd, env, calls } = await setup(t)
  await file('export/posts.csv', makeExport(501))
  const { batches } = (await cli(inspectFeedback)).meta.planning
  const args = [...plan, '--batch', batches[1].id]
  const { stdout } = await cli([...args, '--human'], { env })
  assert.match(stdout, /private plan file includes the batch ID and plan ID/)
  const path = join(cwd, 'plan.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(saved.batch, batches[1])
  assert.equal('batch' in saved.review, false)
  const expected = { planId: saved.review.planId, snapshot: saved.review.snapshot }
  const run = async () => {
    const done = await cli([...apply, '--yes'], { env })
    assert.equal(done.data.runId, expected.planId)
    assert.deepEqual(calls.at(-1).body, expected)
  }
  await run()
  saved.batch = batches[0]
  await file('plan.json', JSON.stringify(saved))
  await run()
  delete saved.batch
  await file('plan.json', JSON.stringify(saved))
  await run()
})

test('an unavailable run tells the caller what to check before a retry', async (t) => {
  const { cli, env, state } = await setup(t)
  await cli(plan, { env })
  state.mode = 'noRun'
  for (const args of [status, verify]) {
    const { error } = await cli(args, { env, code: 1 })
    assert.equal(error.code, 'import_not_found')
    assert.equal(error.serverCode, 'IMPORT_NOT_FOUND')
    assert.match(error.message, /could not confirm this import run/)
    assert.match(error.hint, /quackback auth status.*review\.planId.*expired.*destination/)
    assert.equal(error.serverMessage, 'private response')
    assert.equal(error.untrusted, true)
    assert.doesNotMatch(error.message + error.hint, /private response/)
  }
  const human = await cli([...status, '--human'], { env, code: 1 })
  assert.match(human.stderr, /review\.planId/)
  const missingPlan = await cli([...apply, '--yes'], { env, code: 1 })
  assert.equal(missingPlan.error.code, 'import_not_found')
  assert.doesNotMatch(missingPlan.error.hint, /review\.planId/)
  state.mode = 'noRoute'
  for (const args of [status, verify]) {
    const { error } = await cli(args, { env, code: 1 })
    assert.equal(error.code, 'not_found')
    assert.doesNotMatch(error.message + error.hint, /review\.planId|private response/)
  }
  assert.equal(state.writes, 0)
})

test('changed feedback, changed mapping and cross-batch duplicates stop before contact', async (t) => {
  const { cli, file, env, calls } = await setup(t)
  const original = makeExport(501)
  await file('export/posts.csv', original)
  const { batches } = (await cli(inspectFeedback)).meta.planning
  const args = [...plan, '--batch', batches[0].id]
  await file('export/posts.csv', original.replace('Idea 500', 'Different'))
  const stale = await cli(args, { env, code: 2 })
  assert.match(stale.error.message, /does not match.*import inspect.*--from/)
  await file('export/posts.csv', original)
  await file('map.json', JSON.stringify({ ...mapping, visibility: 'public' }))
  await cli(args, { env, code: 2 })
  await file('map.json', JSON.stringify(mapping))
  await cli([...plan, '--batch', '2'], { env, code: 2 })
  await file(
    'export/posts.csv',
    original.replace(sourceId(500) + ',Idea 500', sourceId(0) + ',Idea 500')
  )
  const duplicate = await cli(args, { env, code: 1 })
  assert.equal(duplicate.data.issueCounts.duplicate_source_id, 1)
  assert.equal(duplicate.meta.planning.batches, undefined)
  await file('export/posts.csv', makeExport(500))
  const single = (await cli(inspectFeedback)).meta.planning
  assert.equal(single.status, 'ready')
  assert.equal(single.batches, undefined)
  await cli(args, { env, code: 2 })
  await cli(
    [
      'import',
      'plan',
      'https://docs.example.test',
      '--map',
      'map.json',
      '--out',
      'website.json',
      '--batch',
      batches[0].id,
    ],
    { env, code: 2 }
  )
  assert.equal(calls.length, 0)
})

test('feedback batches use wire bytes, keep explicit exclusions and count omitted votes per plan', async (t) => {
  const { cli, file, env, state, calls } = await setup(t)
  // JSON doubles each backslash. The original file fits within 4 MiB.
  const body = '\\'.repeat(9000)
  const csv =
    'id,title,content,author_email,votes,extra\n' +
    Array.from(
      { length: 260 },
      (_, i) => sourceId(i) + ',Large,' + body + ',synthetic@example.test,3,ignored\n'
    ).join('')
  assert.ok(Buffer.byteLength(csv) < 4 * 1024 * 1024)
  await file('export/posts.csv', csv)
  await file('export/comments.csv', 'id,post_id,body\n1,0000001,Excluded\n')
  await file('map.json', JSON.stringify({ ...mapping, votes: 'none' }))
  const args = [...inspectFeedback, '--posts-only']
  const { batches, message } = (await cli(args)).meta.planning
  assert.equal(batches.length, 2)
  assert.match(message, /500 posts.*4 MiB.*2 plans.*--posts-only.*--batch/)
  const missing = await cli([...plan, '--batch', batches[0].id], { env, code: 1 })
  assert.match(missing.error.message, /--posts-only/)
  assert.equal(calls.length, 0)
  let rows = 0
  for (const batch of batches) {
    await cli(
      [...plan.slice(0, -1), 'part' + batch.number + '.json', '--posts-only', '--batch', batch.id],
      { env }
    )
    const sent = state.selected
    assert.ok(Buffer.byteLength(JSON.stringify(sent)) <= 4 * 1024 * 1024)
    assert.equal(sent.excluded.voteTotals, 3 * batch.records)
    assert.equal(sent.excluded.relatedRecords, 1)
    assert.ok(sent.records.every((row) => row.voteCount === 0 && row.content === body))
    rows += sent.records.length
  }
  assert.equal(rows, 260)
})

test('batch plan errors point to the post in the full export and leave no plan file', async (t) => {
  const { cli, file, env, state, cwd } = await setup(t)
  await file('export/posts.csv', makeExport(501))
  const { batches } = (await cli(inspectFeedback)).meta.planning
  const args = [...plan, '--batch', batches[1].id]
  state.issue = { code: 'IMPORT_SOURCE_CHANGED', message: 'private', details: { record: 1 } }
  const first = await cli(args, { env, code: 1 })
  assert.equal(first.error.record, 501)
  assert.match(first.error.message, /record 501.*batch 2, record 1/)
  assert.equal(first.error.code, 'import_source_changed')
  assert.match(first.error.hint, /source ID/)
  assert.equal(first.error.serverMessage, 'private')
  assert.doesNotMatch(JSON.stringify(first), /Idea 500/)
  state.issue.code = 'INVALID_IMPORT_ROW'
  assert.equal((await cli(args, { env, code: 1 })).error.record, 501)
  state.issue.details.record = 2
  const invalid = await cli(args, { env, code: 1 })
  assert.equal(invalid.error.record, undefined)
  assert.match(invalid.error.message, /invalid record number/)
  await file('export/posts.csv', post)
  state.issue.details.record = 1
  const single = await cli(plan, { env, code: 1 })
  assert.equal(single.error.record, 1)
  assert.equal(single.error.message, 'Check import record 1.')
  await assert.rejects(stat(join(cwd, 'plan.json')), { code: 'ENOENT' })
})

test('a malformed preview cannot inject arbitrary content into the saved reference', async (t) => {
  const { cli, env, state } = await setup(t)
  state.mode = 'extra'
  const error = await cli(plan, { env, code: 1 })
  assert.equal(error.error.code, 'invalid_response')
  assert.doesNotMatch(JSON.stringify(error), /do not store/)
  state.mode = 'ok'
  assert.equal((await cli(plan, { env })).data.historicalVotes, 3)
})

test('restricted records, missing source IDs and unsupported assets cannot be staged', async (t) => {
  const { file, cli, env, calls } = await setup(t)
  await file('map.json', JSON.stringify({ ...mapping, columns: { is_private: 'ignore' } }))
  await file('export/posts.csv', 'id,title,author_name,is_private\n1,Title,Author,true')
  await cli(plan, { env, code: 1 })
  await file('export/posts.csv', 'id,title,author_name,is_private\n,Title,Author,false')
  await cli(plan, { env, code: 1 })
  await file('docs/index.md', '# Guide\n![Photo](https://example.org/photo.png)')
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      columns: {},
      source: 'md:docs',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  await cli(['import', 'plan', 'docs', '--map', 'map.json', '--out', 'plan.json'], { env, code: 1 })
  assert.equal(calls.length, 0)
})

const articleMap = {
  version: 1,
  columns: {},
  source: 'docs:manual',
  targetCategoryId: 'kb_category_' + suffix,
  authorId: identity.principalId,
}
const inspectArticles = ['import', 'inspect', 'manual', '--map', 'articles.json']
const planArticles = ['import', 'plan', 'manual', '--map', 'articles.json', '--out', 'plan.json']

async function manual(t, count, content = () => 'Text') {
  const tools = await setup(t)
  await tools.file('articles.json', JSON.stringify(articleMap))
  const page = (n, text) =>
    tools.file('manual/' + sourceId(n) + '.md', '# Page ' + n + '\n\n' + text + '\n')
  for (let n = 1; n <= count; n++) await page(n, content(n))
  return { ...tools, page }
}

test('article batches keep linked pages together and share IDs between import and sync', async (t) => {
  const { cli, page, calls, env, state, cwd } = await manual(t, 501)
  const isolated = (await cli([...inspectArticles, '--profile', 'work-private'])).meta.planning
  checkBatchProfile(isolated.message, true)
  assert.equal(isolated.status, 'needs_review')
  assert.match(isolated.message, /500 articles.*4 MiB.*2 plans.*--batch.*verify/i)
  assert.deepEqual(
    isolated.batches.map((b) => b.recordRanges),
    [[[1, 500]], [[501, 501]]]
  )
  assert.ok(isolated.batches.every((b) => !b.reordered))
  await page(1, '[Last](0000501.md)')
  await page(501, '[First](0000001.md)')
  await page(2, '[Self](0000002.md)')
  await page(4, '[Back](0000003.md)')
  const { batches, message } = (await cli([...inspectArticles, '--report', 'report.json'])).meta
    .planning
  assert.deepEqual(
    batches.map((b) => b.recordRanges),
    [
      [
        [1, 499],
        [501, 501],
      ],
      [[500, 500]],
    ]
  )
  assert.deepEqual(
    batches.map((b) => b.records),
    [500, 1]
  )
  assert.ok(batches.every((b) => b.reordered && !('firstRecord' in b) && !('lastRecord' in b)))
  assert.match(message, /order.*docs plan/)
  const saved = await readFile(join(cwd, 'report.json'), 'utf8')
  assert.deepEqual(JSON.parse(saved).meta.planning.batches, batches)
  assert.doesNotMatch(saved, /Page 501|\[Last\]/)
  const human = await cli([...inspectArticles, '--human'], {
    env: { QUACKBACK_PROFILE: 'work-private' },
  })
  checkBatchProfile(human.stdout, true)
  assert.ok(human.stdout.includes('articles 1–499, 501 · --batch ' + batches[0].id))
  const missing = await cli(planArticles, { env, code: 1 })
  assert.match(missing.error.message, /500 articles.*import inspect.*--batch/)
  await cli([...planArticles, '--batch', isolated.batches[1].id], { env, code: 2 })
  assert.equal(calls.length, 0)

  const first = [...planArticles, '--batch', batches[0].id]
  state.issue = { code: 'IMPORT_SOURCE_CHANGED', message: 'private', details: { record: 500 } }
  const problem = (await cli(first, { env, code: 1 })).error
  assert.equal(problem.record, 501)
  assert.equal(problem.file, '0000501.md')
  assert.match(problem.message, /record 501.*batch 1, record 500.*0000501\.md/)
  assert.equal(problem.serverMessage, 'private')
  assert.doesNotMatch(JSON.stringify(problem), /Page 501/)
  state.issue.details.record = 501
  const invalid = (await cli(first, { env, code: 1 })).error
  assert.equal(invalid.record, undefined)
  assert.equal(invalid.file, undefined)
  state.issue = undefined
  const staged = await cli(first, { env })
  assert.deepEqual(staged.meta.batch, batches[0])
  const savedPlan = await readFile(join(cwd, 'plan.json'), 'utf8')
  assert.deepEqual(JSON.parse(savedPlan).batch, batches[0])
  assert.doesNotMatch(savedPlan, /Page 501|0000501\.md|\[Last\]/)
  assert.equal(staged.data.totals.rows, 500)
  const { records } = state.selected
  assert.equal(records[499].title, 'Page 501')
  assert.equal(records[0].links[0].target, records[499].id)
  assert.equal(records[499].links[0].target, records[0].id)
  assert.equal(records[1].links[0].target, records[1].id)
  assert.equal(records[3].links[0].target, records[2].id)
  assert.doesNotMatch(JSON.stringify(state.selected), /recordRanges|0000500\.md/)
  assert.ok(!JSON.stringify(state.selected).includes(batches[0].id))

  const rest = ['docs', ...planArticles.slice(1, -1), 'sync.json', '--batch', batches[1].id]
  const sync = await cli(rest, { env })
  assert.deepEqual(sync.meta.batch, batches[1])
  const savedSync = JSON.parse(await readFile(join(cwd, 'sync.json'), 'utf8'))
  assert.deepEqual(savedSync.batch, batches[1])
  assert.equal(savedSync.review.planId, sync.data.planId)
  assert.equal(state.selected.updateDrafts, true)
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Page 500']
  )
  assert.equal(new Set([...records, ...state.selected.records].map((row) => row.id)).size, 501)
  assert.equal(sync.data.sourceDigest, staged.data.sourceDigest)
  assert.equal(state.writes, 0)
})

test('article batches reject changed sources, incomplete selections and URLs before contact', async (t) => {
  const { cli, page, env, calls, file, cwd } = await manual(t, 501)
  const { batches } = (await cli(inspectArticles)).meta.planning
  const args = [...planArticles, '--batch', batches[0].id]
  await file('articles.json', JSON.stringify({ ...articleMap, source: 'docs:other' }))
  await cli(args, { env, code: 2 })
  await file('articles.json', JSON.stringify(articleMap))
  await page(501, 'Different')
  await cli(args, { env, code: 2 })
  await page(501, '[Missing](absent.md)')
  const blocked = await cli(args, { env, code: 1 })
  assert.equal(blocked.meta.planning.status, 'blocked')
  assert.equal(blocked.meta.planning.batches, undefined)
  await rm(join(cwd, 'manual', '0000501.md'))
  assert.equal((await cli(inspectArticles)).meta.planning.status, 'ready')
  await cli(args, { env, code: 2 })
  for (const verb of ['import', 'docs']) {
    await cli([verb, 'plan', 'https://example.org/docs/', ...args.slice(3)], { env, code: 2 })
  }
  assert.equal(calls.length, 0)
})

test('interleaved navigation keeps every article number in JSON and limits the human summary', async (t) => {
  const { cli, file, env, calls, state } = await manual(t, 503, (n) =>
    n <= 2 ? 'Start' : '[Previous](' + sourceId(n - 2) + '.md)'
  )
  const names = Array.from({ length: 503 }, (_, i) => sourceId(i + 1))
  const menu = (pages) =>
    file(
      'manual/docs.json',
      JSON.stringify({ name: 'Handbook', navigation: { groups: [{ group: 'Topics', pages }] } })
    )
  await menu(names)
  const offline = (await cli(['import', 'inspect', 'manual'])).meta.planning
  assert.equal(offline.status, 'needs_mapping')
  assert.equal(offline.batches, undefined)
  const { batches } = (await cli(inspectArticles)).meta.planning
  assert.deepEqual(
    batches.map((b) => b.records),
    [252, 251]
  )
  assert.deepEqual(
    batches[1].recordRanges,
    Array.from({ length: 251 }, (_, i) => [2 * i + 2, 2 * i + 2])
  )
  const human = (await cli([...inspectArticles, '--human'])).stdout
  assert.ok(
    human.includes(
      'articles 2, 4, 6, 8 … (251 total, see --json for all ranges) · --batch ' + batches[1].id
    )
  )
  assert.equal(calls.length, 0)
  const second = [...planArticles, '--batch', batches[1].id]
  state.issue = { code: 'INVALID_IMPORT_ROW', message: 'private', details: { record: 251 } }
  const failure = (await cli(second, { env, code: 1 })).error
  assert.equal(failure.record, 502)
  assert.equal(failure.file, '0000502.md')
  assert.match(failure.message, /record 502.*batch 2, record 251/)
  state.issue = { code: 'IMPORT_TARGET_CHANGED' }
  const mapping = await cli(['docs', ...second.slice(1)], { env, code: 1 })
  assert.equal(mapping.error.record, undefined)
  assert.match(mapping.error.hint, /targetCategoryId.*authorId.*mapping/)
  state.issue.details = { record: 251 }
  const relabelled = await cli(['docs', ...second.slice(1)], { env, code: 1 })
  assert.equal(relabelled.error.record, 502)
  assert.equal(relabelled.error.file, '0000502.md')
  assert.match(
    relabelled.error.hint,
    /import verify.*main workspace language.*settings get languages/
  )
  assert.doesNotMatch(relabelled.error.hint, /targetCategoryId|authorId/)
  state.issue = null
  state.mode = 'draftUpdate'
  const preview = await cli(
    [
      'docs',
      'plan',
      ...inspectArticles.slice(2),
      '--batch',
      batches[1].id,
      '--out',
      'sync.json',
      '--human',
    ],
    { env }
  )
  // The last page in this group is source page 502 and record 251 in the plan.
  assert.equal(state.summary.updates[0].record, 251)
  assert.match(preview.stdout, /Record 251 in this plan → article_/)
  assert.match(preview.stdout, /--record 251\b/)
  const before = calls.length
  await menu(names.reverse())
  await cli(second, { env, code: 2 })
  assert.equal(calls.length, before)
})

test('a connected group can fill a plan but cannot cross its record limit', async (t) => {
  const { cli, page, env, calls } = await manual(t, 500, (n) =>
    n === 1 ? 'First' : '[Previous](' + sourceId(n - 1) + '.md)'
  )
  assert.equal((await cli(inspectArticles)).meta.planning.status, 'ready')
  await page(1, '[Self](0000001.md) '.repeat(4))
  await page(2, '[Previous](0000001.md) '.repeat(4))
  await page(501, '[Previous](0000500.md) and [First](0000001.md)')
  const result = await cli(inspectArticles.slice(0, 3))
  const { blockers, message, batches } = result.meta.planning
  assert.equal(blockers[0].code, 'article_count')
  assert.match(message, /501.*500.*0000501\.md.*optional links.*copy.*import inspect/)
  assert.equal(batches, undefined)
  await cli(planArticles, { env, code: 1 })
  assert.equal(calls.length, 0)
})

test('a page over the link limit stops every batch with a repair for that page', async (t) => {
  const { cli, env, calls, page } = await manual(t, 501)
  const link = '[Start](0000001.md)\n\n'
  await page(501, link.repeat(2000))
  const { batches } = (await cli(inspectArticles)).meta.planning
  assert.deepEqual(
    batches.map((b) => b.records),
    [500, 1]
  )
  await page(501, link.repeat(2001))
  const blocked = await cli(inspectArticles, { code: 1 })
  assert.equal(blocked.meta.planning.status, 'blocked')
  assert.equal(blocked.meta.planning.batches, undefined)
  const issue = blocked.data.issues.find((r) => r.code === 'invalid_document')
  assert.equal(issue.file, '0000501.md')
  assert.match(issue.message, /2,000.*links.*images.*[Ss]plit/)
  const plan = await cli([...planArticles, '--batch', batches[1].id], { code: 1, env })
  assert.equal(plan.data.issueCounts.invalid_document, 1)
  assert.equal(calls.length, 0)
})

test('article batches count escaped UTF-8 bytes and reject a linked group above 4 MiB', async (t) => {
  const text = '漢'.repeat(105000) + '"'.repeat(70000)
  const { cli, page, env, state, calls } = await manual(t, 10, () => text)
  const { batches } = (await cli(inspectArticles)).meta.planning
  assert.deepEqual(
    batches.map((b) => b.records),
    [9, 1]
  )
  const args = [...planArticles, '--batch', batches[0].id, '--update-drafts']
  await cli(args, { env })
  assert.equal(state.selected.records.length, 9)
  assert.ok(Buffer.byteLength(JSON.stringify(state.selected)) <= 4 * 1024 * 1024)
  for (let i = 2; i <= 10; i++) await page(i, text + '\n\n[Start](0000001.md)')
  const tooBig = (await cli(inspectArticles)).meta.planning
  assert.equal(tooBig.status, 'needs_review')
  assert.equal(tooBig.batches, undefined)
  assert.match(tooBig.message, /10.*4 MiB.*0000002\.md.*optional links/)
  const before = calls.length
  await cli([...planArticles.slice(0, -1), 'another.json', '--batch', batches[0].id], {
    env,
    code: 1,
  })
  assert.equal(calls.length, before)
})

test('import and sync agree at the exact JSON budget and one byte over it', async (t) => {
  const body = '漢'.repeat(128000) + '"'.repeat(15000)
  const { cli, page, env, state, calls } = await manual(t, 10, () => body)
  const budget = 4 * 1024 * 1024 - 128
  const bytes = () =>
    Buffer.byteLength(
      JSON.stringify({
        ...state.selected,
        workspaceId: undefined,
        updateDrafts: undefined,
      })
    )
  await cli(planArticles, { env })
  assert.ok(state.selected.records.every((row) => row.content.includes(body)))
  const extra = budget - bytes()
  assert.ok(extra > 0 && extra + body.length < 200000)
  const exact = body + 'x'.repeat(extra)
  await page(10, exact)
  assert.equal((await cli(inspectArticles)).meta.planning.status, 'ready')
  const args = ['docs', ...planArticles.slice(1, -1), 'sync.json']
  const at = await cli(args, { env })
  assert.equal(at.data.totals.rows, 10)
  assert.ok(state.selected.records.at(-1).content.includes(exact))
  assert.equal(bytes(), budget)
  assert.ok(Buffer.byteLength(JSON.stringify(state.selected)) <= 4 * 1024 * 1024)

  await page(10, exact + 'x')
  const before = calls.length
  const { batches } = (await cli(inspectArticles)).meta.planning
  assert.deepEqual(
    batches.map((b) => b.records),
    [9, 1]
  )
  await cli([...args.slice(0, -1), 'over.json'], { env, code: 1 })
  assert.equal(calls.length, before)
})

test('documents follow Mintlify order and include only selected bodies and link targets', async (t) => {
  const { file, cli, env, state } = await setup(t)
  await file(
    'docs/docs.json',
    JSON.stringify({
      name: 'Secret project name',
      navigation: { groups: [{ group: 'Docs', pages: ['z', 'a'] }] },
    })
  )
  await file('docs/a.md', '# A\n[Back](z)')
  await file('docs/z.md', '# Z\n[Next](a.md)')
  await file('docs/.env', 'SECRET=never-sent')
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      columns: {},
      source: 'docs:example',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  const r = await cli(['import', 'plan', 'docs', '--map', 'map.json', '--out', 'plan.json'], {
    env,
  })
  assert.equal(r.data.destination.visibility, 'draft')
  const refused = await cli(apply, { env, code: 3 })
  assert.match(refused.error.warnings[0], /unpublished drafts/)
  assert.match(refused.error.warnings[1], /no import undo/)
  assert.equal(state.writes, 0)
  const { records } = state.selected
  assert.deepEqual(
    records.map((row) => row.title),
    ['Z', 'A']
  )
  assert.equal(records[0].links[0].target, records[1].id)
  assert.equal(records[1].links[0].target, records[0].id)
  assert.doesNotMatch(JSON.stringify(state.selected), /never-sent|Secret project name|docs:example/)
})

test('a draft sync command keeps the profile when given a feedback plan', async (t) => {
  const { cli, env, calls } = await setup(t)
  await cli(plan, { env })
  const before = calls.length
  for (const action of ['diff', 'apply']) {
    const { error } = await cli(['docs', action, 'plan.json', '--profile', 'work-private'], {
      code: 2,
    })
    assert.equal(error.code, 'invalid_usage')
    assert.match(error.message, /quackback docs plan --profile "<name>" /)
    assert.match(error.message, /Use the same profile name/)
    assert.doesNotMatch(error.message, /work-private/)
    assert.equal(calls.length, before)
  }
})

test('docs apply warns about replacing an existing draft only for a reviewed update', async (t) => {
  const { cli, env, state, file } = await setup(t)
  await file('docs/intro.md', '# Introduction')
  await file('docs/page.md', '# Welcome')
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      columns: {},
      source: 'docs:example',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  for (const mode of ['create', 'draftUpdate']) {
    state.mode = mode
    const output = mode + '.json'
    const { meta } = await cli(['docs', 'plan', 'docs', '--map', 'map.json', '--out', output], {
      env,
    })
    const { error } = await cli(['docs', 'apply', output], { env, code: 3 })
    if (mode === 'draftUpdate') {
      assert.deepEqual(meta.warnings, error.warnings)
      assert.match(meta.warnings.join(' '), /quackback docs diff "\$PLAN_FILE" --record 2\b/)
    } else {
      assert.equal(meta.warnings, undefined)
      assert.doesNotMatch(error.warnings.join(' '), /relative path|docs diff/)
    }
    assert.equal(error.code, 'confirmation_required')
    assert.equal(error.resource, planId)
    assert.match(error.warnings[0], /unpublished drafts/)
    assert.equal(error.warnings[0].includes('replaces the drafts'), mode === 'draftUpdate')
    assert.match(error.warnings[1], /no import undo/)
    assert.equal(state.writes, 0)
  }
})

for (const titleChanged of [true, false]) {
  test(
    'two index pages in different folders need review with ' +
      (titleChanged ? 'different titles' : 'the same title'),
    async (t) => {
      const { cli, env, file, cwd, state } = await setup(t)
      await file('guides/index.md', '# User guide\n\nPrevious private text')
      await file(
        'api/index.md',
        '# ' + (titleChanged ? 'API guide' : 'User guide') + '\n\nIncoming private text'
      )
      await file(
        'map.json',
        JSON.stringify({
          version: 1,
          source: 'docs:internal',
          columns: {},
          targetCategoryId: 'kb_category_' + suffix,
          authorId: identity.principalId,
        })
      )
      const args = ['--from', 'markdown', '--map', 'map.json', '--out']
      await cli(['docs', 'plan', 'guides', ...args, 'old.json'], { env })
      const prior = state.selected.records[0]
      state.previousTitle = prior.title
      state.mode = 'draftUpdate'
      const human = await cli(['docs', 'plan', 'api', ...args, 'text.json', '--human'], { env })
      const staged = await cli(['import', 'plan', 'api', '--update-drafts', ...args, 'sync.json'], {
        env,
      })
      assert.equal(state.selected.records[0].id, prior.id)
      assert.doesNotMatch(
        await readFile(join(cwd, 'sync.json'), 'utf8'),
        /private text|index\.md|docs:internal|warnings/
      )
      const blocked = await cli(['import', 'apply', 'sync.json'], { env, code: 3 })
      assert.deepEqual(staged.meta.warnings, blocked.error.warnings)
      const diff = ['docs', 'diff', 'sync.json', '--record', '1']
      const view = await cli(diff, { env })
      const saved = await cli([...diff, '--out', 'diff.json'], { env })
      assert.deepEqual(JSON.parse(await readFile(join(cwd, 'diff.json'), 'utf8')), view.data)
      const printed = await cli([...diff, '--human'], { env })
      const quiet = await cli([...diff, '--out', 'quiet.json', '--human'], { env })
      const diffs = [
        view.meta.warnings.join(' '),
        saved.meta.warnings.join(' '),
        printed.stdout,
        quiet.stdout,
      ]
      for (const text of diffs) assert.equal(/title changed/i.test(text), titleChanged)
      for (const text of [staged.meta.warnings.join(' '), human.stdout, ...diffs]) {
        assert.match(text, /relative path/)
        assert.match(text, /different collection/i)
        assert.match(text, /copy the mapping file/i)
        assert.match(text, /"source" in the copy/)
        assert.match(text, /keep the original mapping/i)
      }
      for (const reply of [staged.meta, blocked.error, view.meta, saved, quiet]) {
        assert.doesNotMatch(
          JSON.stringify(reply),
          /User guide|API guide|private text|index\.md|docs:internal/
        )
      }
      assert.equal(state.writes, 0)
    }
  )
}

for (const visibility of ['private', 'public']) {
  test(
    'applying a ' + visibility + ' post import explains who can see it before approval',
    async (t) => {
      const { cli, file, env, state, calls } = await setup(t)
      await file('map.json', JSON.stringify({ ...mapping, visibility }))
      const saved = await cli(plan, { env })
      const before = calls.length
      const { error } = await cli(apply, { env, code: 3 })
      assert.equal(error.code, 'confirmation_required')
      assert.match(
        error.warnings[0],
        visibility === 'public' ? /^PUBLIC.*visible to everyone immediately/ : /team only/i
      )
      assert.match(error.warnings[1], /no import undo/)
      assert.equal(saved.data.destination.visibility, visibility)
      assert.doesNotMatch(
        JSON.stringify(error),
        /example.org|secret-cell|Feature requests|Requested feature/
      )
      assert.ok(calls.slice(before).every((c) => c.method === 'GET'))
      assert.equal(state.writes, 0)
    }
  )
}

// Expire one request budget before fetch without waiting 15 seconds in the test.
function expireRequest(env, request) {
  const hook = `
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    let count = 0
    AbortSignal.timeout = ms => ++count === ${request} ? AbortSignal.abort() : timeout(ms)
  `
  return { ...env, NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook) }
}

for (const command of ['import', 'docs']) {
  test(`${command} apply distinguishes a read failure before submission from a lost receipt`, async (t) => {
    const { cli, env, state, calls, cwd } = await manual(t, 1)
    if (command === 'docs') state.mode = 'draftUpdate'
    await cli(command === 'docs' ? ['docs', ...planArticles.slice(1)] : plan, { env })
    const args = [command, 'apply', 'plan.json', '--yes']
    const saved = await readFile(join(cwd, 'plan.json'))
    for (const request of [1, 2]) {
      const before = calls.length
      const options = { env: expireRequest(env, request), code: 1 }
      const result = await cli(args, options)
      assert.equal(result.error.code, 'timeout')
      assert.equal(result.error.retryable, true)
      assert.match(result.error.hint, /did not send.*apply request/)
      assert.ok(result.error.hint.includes('quackback import status ' + planId + ' before'))
      assert.match(result.error.hint, /same plan file/)
      const { stdout, stderr } = await cli([...args, '--human'], options)
      assert.equal(stdout, '')
      assert.ok(stderr.includes(result.error.hint))
      assert.equal(calls.length - before, (request - 1) * 2)
      assert.ok(calls.slice(before).every((call) => call.method === 'GET'))
      assert.equal(state.writes, 0)
      assert.deepEqual(await readFile(join(cwd, 'plan.json')), saved)
    }
    if (command === 'docs') {
      const diff = await cli(['docs', 'diff', 'plan.json', '--record', '1'], {
        env: expireRequest(env, 2),
        code: 1,
      })
      assert.equal(diff.error.code, 'timeout')
      assert.doesNotMatch(diff.error.hint ?? '', /apply request|import status/)
    }
    for (const route of ['me', 'imports/plans/' + planId]) {
      state.disconnect = route
      const offline = await cli(args, { env, code: 1 })
      assert.equal(offline.error.code, 'connection_failed')
      assert.equal(offline.error.retryable, true)
      assert.match(offline.error.hint, /did not send.*apply request/)
      assert.match(offline.error.hint, /workspace URL.*TLS certificate/)
      assert.match(offline.error.hint, /original workspace and key/)
      assert.ok(offline.error.hint.includes('quackback import status ' + planId))
      const { stderr } = await cli([...args, '--human'], { env, code: 1 })
      assert.ok(stderr.includes(offline.error.hint))
      assert.equal(state.writes, 0)
    }
    delete state.disconnect
    state.mode = 'lost'
    const lost = await cli(args, { env, code: 12 })
    assert.equal(lost.error.code, 'outcome_unknown')
    assert.equal(lost.error.retryable, false)
    assert.doesNotMatch(lost.error.hint, /did not send/)
    assert.equal(state.writes, 1)
  })
}

test('an interrupted import check preserves the server advice and does not send a write', async (t) => {
  const { cli, env, state, calls } = await setup(t)
  await cli(plan, { env })
  for (const route of ['me', 'imports/plans/' + planId]) {
    state.interrupt = route
    for (const [http, expected] of [
      [429, 'rate_limited'],
      [503, 'server_error'],
      [200, 'invalid_response'],
    ]) {
      state.status = http
      const before = calls.length
      const { error } = await cli([...apply, '--yes'], { env, code: 1 })
      assert.equal(error.code, expected)
      assert.match(error.hint, /did not send an apply request/)
      assert.match(error.hint, /same profile or environment settings/)
      assert.ok(error.hint.includes('quackback import status ' + planId))
      assert.doesNotMatch(error.hint, /--profile|do not show|qb_TEST/)
      if (http === 429) {
        assert.equal(error.retryAfterSeconds, 30)
        assert.match(error.hint, /30 seconds/)
      }
      if (http === 503) assert.match(error.hint, /workspace administrator/)
      assert.equal(calls.length - before, route === 'me' ? 1 : 2)
      assert.equal(state.writes, 0)
    }
  }
})

test('an HTTP 413 on import apply keeps the refusal and does not repeat the write', async (t) => {
  const { cli, env, state, calls } = await setup(t)
  await cli(plan, { env })
  state.mode = 'oversizeApply'
  const before = calls.length
  const { error } = await cli([...apply, '--yes'], { env, code: 1 })
  assert.equal(error.code, 'too_large')
  assert.equal(error.retryable, false)
  assert.deepEqual(
    calls
      .slice(before)
      .filter((call) => call.method === 'POST')
      .map((call) => call.url.pathname),
    ['/api/v1/imports/runs']
  )
  assert.equal(state.writes, 0)
  assert.match(error.hint, /proxy/)
  assert.doesNotMatch(error.hint, /fewer items|shorten the text|smaller file/i)
})

test('a rate limit on the import write preserves the retry delay and never resends the request', async (t) => {
  const { cli, calls, env, state } = await setup(t)
  await cli(plan, { env })
  state.interrupt = 'imports/runs'
  state.status = 429
  const before = calls.length
  const { error } = await cli([...apply, '--yes'], { env, code: 1 })
  assert.equal(error.code, 'rate_limited')
  assert.equal(error.retryAfterSeconds, 30)
  assert.match(error.hint, /30 seconds/)
  assert.doesNotMatch(error.hint, /did not send|do not show|qb_TEST/)
  assert.deepEqual(
    calls.slice(before).map((c) => [c.method, c.url.pathname]),
    [
      ['GET', '/api/v1/me'],
      ['GET', '/api/v1/imports/plans/' + planId],
      ['POST', '/api/v1/imports/runs'],
    ]
  )
})

if (process.platform === 'linux') {
  const store = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
  test('permission hints for an unavailable import name the selected profile', async (t) => {
    const { cli, origin, state, calls } = await manual(t, 1)
    await cli(['auth', 'login', '--profile', 'work', '--url', origin, '--with-token'], {
      env: store,
      input: 'qb_SYNTHETIC_LOGIN\n',
    })
    state.mode = 'limited'
    for (const [command, capability] of [
      [plan, 'importPosts'],
      [planArticles, 'importDrafts'],
    ]) {
      const { error } = await cli(command, { env: store, code: 1 })
      assert.equal(error.code, 'import_unavailable')
      assert.match(error.hint, /quackback auth status --profile work /)
      assert.ok(error.hint.includes(capability))
    }
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0)
  })

  test('recovery hints replace a profile name containing the active key', async (t) => {
    const { cli, origin, state } = await setup(t)
    const name = 'work.qb_SYNTHETIC_LOGIN.team'
    await cli(['auth', 'login', '--profile', name, '--url', origin, '--with-token'], {
      env: store,
      input: 'qb_SYNTHETIC_LOGIN\n',
    })
    await cli(plan, { env: store })
    state.interrupt = 'imports/plans/' + planId
    for (const http of [429, 403]) {
      state.status = http
      const { error } = await cli([...apply, '--profile', name, '--yes'], { env: store, code: 1 })
      assert.match(error.hint, /--profile "<name>"/)
      assert.doesNotMatch(JSON.stringify(error), /qb_SYNTHETIC_LOGIN|work\.qb_|do not show/)
      const human = await cli([...apply, '--profile', name, '--yes', '--human'], {
        env: store,
        code: 1,
      })
      assert.doesNotMatch(human.stdout + human.stderr, /qb_SYNTHETIC_LOGIN|work\.qb_|do not show/)
    }
    assert.equal(state.writes, 0)
  })

  test('import recovery never copies a key-like profile name into a command', async (t) => {
    const { cli, origin, state } = await setup(t)
    await cli(['auth', 'login', '--profile', 'qb_PRIVATE', '--url', origin, '--with-token'], {
      env: store,
      input: 'qb_SYNTHETIC_LOGIN\n',
    })
    await cli(plan, { env: store })
    state.disconnect = 'me'
    const { error } = await cli([...apply, '--profile', 'qb_PRIVATE', '--yes'], {
      env: store,
      code: 1,
    })
    assert.match(error.hint, /--profile "<name>"/)
    assert.doesNotMatch(error.hint, /qb_PRIVATE|qb_SYNTHETIC_LOGIN/)
    assert.equal(state.writes, 0)
  })
  for (const command of ['import', 'docs']) {
    test(`${command} recovery keeps the selected profile when another workspace is the default`, async (t) => {
      const { cli, origin, state } = await manual(t, 1)
      const other = await mock(t, (_, send) =>
        send({ data: { ...identity, workspaceId: 'workspace_' + '0'.repeat(26) } })
      )
      const name = 'Team.qa-7_work'
      const profile = ['--profile', name]
      for (const [label, url] of [
        ['other', other.origin],
        [name, origin],
      ]) {
        await cli(['auth', 'login', '--profile', label, '--url', url, '--with-token'], {
          input: 'qb_SYNTHETIC_LOGIN\n',
          env: store,
        })
      }
      const env = { ...store, QUACKBACK_PROFILE: 'other' }
      const args = [command, 'apply', 'plan.json', '--yes', ...profile]
      const check = 'quackback import status ' + planId + ' --profile ' + name
      if (command === 'docs') state.mode = 'draftUpdate'
      const review = await cli(
        [...(command === 'docs' ? ['docs', ...planArticles.slice(1)] : plan), ...profile],
        {
          env,
        }
      )
      if (command === 'docs') {
        assert.ok(
          review.meta.warnings.some((warning) =>
            warning.endsWith('quackback docs diff "$PLAN_FILE" --record 1 --profile ' + name)
          )
        )
        state.reviewIssue = { code: 'IMPORT_TARGET_CHANGED', details: { record: 1 } }
        const changed = await cli(['docs', 'diff', 'plan.json', '--record', '1', ...profile], {
          env,
          code: 1,
        })
        assert.ok(
          changed.error.hint.includes('quackback settings get languages --profile ' + name + ' ')
        )
        assert.ok(changed.error.hint.includes('quackback import verify --profile ' + name + ' '))
        delete state.reviewIssue
      }

      state.mode = 'lost'
      const lost = await cli(args, { env, code: 12 })
      assert.equal(lost.error.code, 'outcome_unknown')
      const printed = lost.error.hint.match(/quackback import status \S+(?: --profile \S+)?/)?.[0]
      assert.equal(printed, check)
      const recovered = await cli(printed.split(' ').slice(1), { env: store })
      assert.equal(recovered.data.runId, planId)
      assert.equal(recovered.data.status, 'completed')
      assert.equal(state.writes, 1)
      const again = await cli([...args, '--human'], { env, code: 12 })
      assert.ok(again.stderr.includes(lost.error.hint))
      for (const route of ['me', 'imports/plans/' + planId]) {
        state.disconnect = route
        const { stderr } = await cli([...args, '--human'], { env, code: 1 })
        assert.match(stderr, /connection_failed/)
        assert.match(stderr, /did not send an apply request/)
        assert.ok(stderr.includes(check))
        assert.doesNotMatch(stderr, /qb_SYNTHETIC_LOGIN/)
      }
      delete state.disconnect
      assert.equal(state.writes, 2)

      if (command === 'docs') {
        state.interrupt = 'imports/plans/' + planId
        state.status = 503
        const diff = await cli(['docs', 'diff', 'plan.json', '--record', '1', ...profile], {
          env,
          code: 1,
        })
        assert.equal(diff.error.code, 'server_error')
        assert.doesNotMatch(diff.error.hint, /apply request|import status/)
        delete state.interrupt
      }

      state.mode = 'pending'
      const active = { ...store, QUACKBACK_PROFILE: name }
      const waiting = await cli([...status, '--human'], { env: active, code: 13 })
      assert.ok(waiting.stdout.includes(check))
      state.mode = 'ok'
      const completed = await cli([...status, ...profile, '--human'], { env: store })
      assert.ok(
        completed.stdout.includes('quackback import verify ' + planId + ' --profile ' + name)
      )
      state.mode = 'noRun'
      const missing = await cli([...status, ...profile], { env, code: 1 })
      assert.equal(missing.error.code, 'import_not_found')
      assert.ok(missing.error.hint.includes('quackback auth status --profile ' + name))
      await cli(['auth', 'switch', name], { env: store })
      const fromDefault = await cli(verify, { env: store, code: 1 })
      assert.ok(fromDefault.error.hint.includes('quackback auth status --profile ' + name))
      assert.equal(other.calls.length, 1)
    })
  }
}

test('a limited credential, changed workspace and different snapshot fail closed', async (t) => {
  const { cli, env, state, calls } = await setup(t)
  state.mode = 'limited'
  assert.equal((await cli(plan, { env, code: 1 })).error.code, 'import_unavailable')
  assert.equal(calls.length, 1)
  state.mode = 'ok'
  await cli(plan, { env })
  assert.equal((await cli(apply, { env, code: 3 })).error.code, 'confirmation_required')
  for (const [mode, code] of [
    ['different', 'wrong_workspace'],
    ['stale', 'stale_plan'],
  ]) {
    state.mode = mode
    assert.equal((await cli([...apply, '--yes'], { env, code: 1 })).error.code, code)
  }
  assert.equal(state.writes, 0)
  state.mode = 'changed'
  assert.equal((await cli([...apply, '--yes'], { env, code: 1 })).error.code, 'stale_plan')
  assert.equal(state.writes, 1)
})

test('a lost or inconsistent acknowledgement returns the preassigned run ID without retrying', async (t) => {
  const { cli, env, state, calls } = await setup(t)
  await cli(plan, { env })
  for (const mode of ['lost', 'bad']) {
    state.mode = mode
    const unknown = await cli([...apply, '--yes'], { env, code: 12 })
    assert.equal(unknown.data.runId, planId)
    assert.equal(unknown.error.code, 'outcome_unknown')
    assert.equal(unknown.error.retryable, false)
    assert.match(unknown.error.hint, /import status/)
    assert.deepEqual(calls.at(-1).body, { planId, snapshot: state.summary.snapshot })
  }
  assert.equal(state.writes, 2)
  state.mode = 'pending'
  assert.equal((await cli([...status, '--wait', '0'], { env, code: 13 })).meta.complete, false)
  state.mode = 'failed'
  assert.doesNotMatch(JSON.stringify(await cli(status, { env, code: 1 })), /DO NOT ECHO/)
  state.mode = 'ok'
  assert.equal((await cli(status, { env })).data.status, 'completed')
  assert.equal(state.writes, 2)
})

test('a vote mismatch explains why verification failed even when every post matched', async (t) => {
  const { cli, env, state, cwd } = await setup(t)
  await cli(plan, { env })
  state.mode = 'votes'
  const result = await cli([...verify, '--report', 'totals.json'], { env, code: 11 })
  assert.equal(result.error.code, 'incomplete_transfer')
  assert.equal(result.meta.complete, false)
  assert.equal(result.meta.matched, result.meta.expected)
  assert.match(result.error.message, /historical vote totals.*3.*4/i)
  assert.match(result.error.hint, /Keep this output private.*workspace admin/)
  assert.doesNotMatch(result.error.hint, /Check the workspace before you retry/)
  assert.match(result.error.hint, /data\.summary\.historicalVotes.*data\.records.*saved report/)
  assert.deepEqual(JSON.parse(await readFile(join(cwd, 'totals.json'))), result)
  const human = await cli([...verify, '--human'], { env, code: 11 })
  assert.match(human.stderr, /historical vote totals.*3.*4/i)
  assert.match(human.stderr, /Keep this output private.*workspace admin/)
  assert.doesNotMatch(human.stdout, /Verified 1 of 1/)
  assert.match(human.stderr, /data\.summary\.historicalVotes.*data\.records.*--json/)
  state.mode = 'missing'
  const missing = await cli(verify, { env, code: 11 })
  assert.doesNotMatch(missing.error.message, /vote/)
  state.mode = 'ok'
  assert.equal((await cli(verify, { env })).meta.complete, true)
  assert.equal(state.writes, 0)
})

test('verification independently reconciles selected counts, identities and matches', async (t) => {
  const { cli, env, cwd, state } = await setup(t)
  await cli(plan, { env })
  for (const mode of ['missing', 'duplicate', 'edited', 'votes']) {
    state.mode = mode
    const name = mode + '.json'
    const check = await cli([...verify, '--report', name], { env, code: 11 })
    assert.equal(check.error.code, 'incomplete_transfer')
    assert.match(check.error.hint, /data\.records.*saved report.*workspace/)
    assert.doesNotMatch(check.error.hint, /draft|published|later sync/)
    assert.equal(check.meta.complete, false)
    assert.deepEqual(JSON.parse(await readFile(join(cwd, name))), check)
  }
  state.mode = 'ok'
  assert.equal((await cli(verify, { env })).meta.complete, true)
})

test('a plan, run status and verification report must identify the selected workspace and run', async (t) => {
  const { cli, env, state, cwd } = await setup(t)
  state.mode = 'wrongPreviewWorkspace'
  const bad = await cli(plan, { env, code: 1 })
  assert.equal(bad.error.code, 'invalid_response')
  await assert.rejects(readFile(join(cwd, 'plan.json')), { code: 'ENOENT' })
  state.mode = 'ok'
  await cli(plan, { env })
  state.summary.workspaceId = 'workspace_' + '0'.repeat(26)
  for (const args of [status, verify])
    assert.equal((await cli(args, { env, code: 1 })).error.code, 'invalid_response')
  state.summary.workspaceId = identity.workspaceId
  state.runId = 'import_run_' + '0'.repeat(26)
  for (const args of [status, verify])
    assert.equal((await cli(args, { env, code: 1 })).error.code, 'invalid_response')
  assert.equal(state.writes, 0)
})

test('docs diff lists record numbers in this plan when more than one draft needs review', async (t) => {
  const { cli, env, state, calls } = await manual(t, 4)
  state.mode = 'draftUpdate'
  state.secondDraft = true
  await cli(['docs', 'plan', ...planArticles.slice(2)], { env })
  const args = ['docs', 'diff', 'plan.json']
  const result = await cli(args, { env, code: 2 })
  assert.equal(result.error.code, 'invalid_usage')
  assert.match(result.error.message, /--record.*in this plan.*2, 4\./)
  const human = await cli([...args, '--human'], { env, code: 2 })
  assert.match(human.stderr, /--record.*in this plan.*2, 4\./)
  assert.ok(!calls.some((call) => call.url.pathname.endsWith('/diff')))
  assert.equal(state.writes, 0)
})

test('a rejected draft sync points to the mapping without assuming an edit', async (t) => {
  const { cli, env, state } = await manual(t, 1)
  state.issue = { code: 'IMPORT_TARGET_CHANGED', message: 'private response' }
  for (const args of [
    ['docs', 'plan', ...planArticles.slice(2)],
    [...planArticles, '--update-drafts'],
  ]) {
    const { error } = await cli(args, { env, code: 1 })
    assert.equal(error.code, 'import_target_changed')
    assert.match(error.hint, /targetCategoryId.*authorId.*mapping/)
    assert.match(error.hint, /main workspace language.*settings get languages/)
    assert.doesNotMatch(error.hint, /item changed or is missing|import verify|private response/)
  }
  const post = await cli(plan, { env, code: 1 })
  assert.doesNotMatch(post.error.hint, /draft|targetCategoryId|authorId|workspace language/)
  state.issue.details = { record: 1 }
  const numbered = await cli(plan, { env, code: 1 })
  assert.match(numbered.error.hint, /import verify/)
  assert.doesNotMatch(numbered.error.hint, /workspace language/)
  assert.equal(state.writes, 0)
})

test('a draft sync checks the language even when an article has a record number', async (t) => {
  const { cli, env, state } = await manual(t, 1)
  state.mode = 'draftUpdate'
  await cli(['docs', 'plan', ...planArticles.slice(2)], { env })
  const diff = ['docs', 'diff', 'plan.json', '--record', '1']
  state.reviewIssue = { code: 'IMPORT_TARGET_CHANGED' }
  for (const args of [diff, ['docs', 'apply', 'plan.json', '--yes'], [...apply, '--yes']]) {
    const result = await cli(args, { env, code: 1 })
    assert.equal(result.error.code, 'import_target_changed')
    assert.match(result.error.hint, /main workspace language.*draft.*settings get languages/i)
    assert.match(result.error.hint, /workspace admin.*restore the original main language/)
    assert.doesNotMatch(
      result.error.hint,
      /changed or is missing|targetCategoryId|authorId|import verify/
    )
  }
  state.reviewIssue.details = { record: 1 }
  for (const args of [diff, [...apply, '--yes']]) {
    const edited = await cli(args, { env, code: 1 })
    assert.equal(edited.error.record, 1)
    assert.match(edited.error.hint, /changed or is missing.*import verify/)
    assert.match(
      edited.error.hint,
      /main workspace language.*settings get languages.*defaultLanguage/
    )
    assert.match(edited.error.hint, /workspace admin.*restore the original main language/)
    assert.doesNotMatch(edited.error.hint, /targetCategoryId|authorId/)
  }
  assert.equal(state.writes, 3)
})

for (const sync of [true, false]) {
  const action = sync ? 'sync' : 'import'
  test(`an article ${action} with no planned replacements keeps both recovery steps`, async (t) => {
    const { cli, env, state } = await manual(t, 1)
    const args = sync ? ['docs', 'plan', ...planArticles.slice(2)] : planArticles
    const conflict = {
      code: 'IMPORT_TARGET_CHANGED',
      details: { record: 1 },
      message: 'private response',
    }
    state.issue = conflict
    const rejected = await cli(args, { env, code: 1 })
    assert.equal(rejected.error.file, '0000001.md')
    delete state.issue
    await cli(args, { env })
    assert.deepEqual(state.summary.updates, sync ? [] : undefined)
    state.reviewIssue = conflict
    const attempt = await cli([sync ? 'docs' : 'import', 'apply', 'plan.json', '--yes'], {
      env,
      code: 1,
    })
    for (const { error } of [rejected, attempt]) {
      assert.equal(error.code, 'import_target_changed')
      assert.equal(error.record, 1)
      assert.match(error.hint, /changed or is missing.*import verify.*earlier run ID/)
      assert.match(error.hint, /main workspace language.*settings get languages.*defaultLanguage/)
      assert.doesNotMatch(error.hint, /targetCategoryId|authorId|private response/)
    }
    assert.equal(state.writes, 1)
  })
}

test('an unnumbered conflict on a plain article import gives no replacement advice', async (t) => {
  const { cli, env, state } = await manual(t, 1)
  state.issue = { code: 'IMPORT_TARGET_CHANGED' }
  const rejected = await cli(planArticles, { env, code: 1 })
  state.reviewIssue = state.issue
  delete state.issue
  await cli(planArticles, { env })
  const attempt = await cli([...apply, '--yes'], { env, code: 1 })
  for (const { error } of [rejected, attempt]) {
    assert.equal(error.code, 'import_target_changed')
    assert.match(error.hint, /import verify/)
    assert.doesNotMatch(error.hint, /workspace language|targetCategoryId|authorId/)
  }
  assert.equal(state.writes, 1)
})

test('a different draft sync error keeps its own guidance', async (t) => {
  const { cli, env, state } = await manual(t, 1)
  state.mode = 'draftUpdate'
  const args = ['docs', 'plan', ...planArticles.slice(2)]
  const issue = { code: 'IMPORT_SOURCE_CHANGED', message: 'private response' }
  state.issue = issue
  const rejected = await cli(args, { env, code: 1 })
  delete state.issue
  await cli(args, { env })
  state.reviewIssue = issue
  const diff = await cli(['docs', 'diff', 'plan.json', '--record', '1'], { env, code: 1 })
  const attempt = await cli(['docs', 'apply', 'plan.json', '--yes'], { env, code: 1 })
  for (const { error } of [rejected, diff, attempt]) {
    assert.equal(error.code, 'import_source_changed')
    assert.match(error.hint, /reused source ID or article path/)
    assert.doesNotMatch(error.hint, /workspace language|targetCategoryId|authorId|private response/)
  }
  assert.equal(state.writes, 1)
})

test('verification explains a changed draft without implying that the original run failed', async (t) => {
  const { cli, env, state } = await manual(t, 1)
  await cli(planArticles, { env })
  state.mode = 'edited'
  const result = await cli(verify, { env, code: 11 })
  assert.equal(result.data.status, 'completed')
  assert.equal(result.error.code, 'incomplete_transfer')
  assert.match(result.error.hint, /data\.records.*--json.*later sync.*published.*workspace/)
  const human = await cli([...verify, '--human'], { env, code: 11 })
  assert.match(human.stderr, /data\.records.*--json.*later sync/)
  const saved = await cli([...verify, '--report', 'older.json'], { env, code: 11 })
  assert.match(saved.error.hint, /saved report.*later sync/)
  state.mode = 'missing'
  const absent = await cli(verify, { env, code: 11 })
  assert.doesNotMatch(absent.error.hint, /later sync/)
  state.mode = 'ok'
  state.issue = { code: 'IMPORT_TARGET_CHANGED', details: { record: 1 } }
  const conflict = await cli(['docs', 'plan', ...planArticles.slice(2, -1), 'sync.json'], {
    env,
    code: 1,
  })
  assert.equal(conflict.error.code, 'import_target_changed')
  assert.equal(conflict.error.record, 1)
  assert.match(
    conflict.error.hint,
    /changed or is missing.*quackback import verify.*earlier run ID/
  )
  assert.doesNotMatch(conflict.error.hint, /targetCategoryId|authorId/)
  assert.match(conflict.error.hint, /main workspace language.*settings get languages/)
  assert.match(conflict.error.hint, /workspace admin.*restore the original main language/)
  assert.equal(state.writes, 0)
})

test('verification checks each side of the source to destination mapping independently', async (t) => {
  const { cli, env, state } = await setup(t)
  await cli(plan, { env })
  // Only one created row, even when the report claims another unchanged row.
  state.summary.totals = { rows: 2, create: 1, unchanged: 1 }
  async function incomplete() {
    const result = await cli(verify, { env, code: 11 })
    assert.equal(result.error.code, 'incomplete_transfer')
    assert.equal(result.meta.complete, false)
  }
  await incomplete()
  const second = {
    record: 2,
    sourceKey: 'e'.repeat(64),
    targetId: 'post_' + '0'.repeat(26),
    action: 'unchanged',
    historicalVotes: 0,
    match: 'matched',
  }
  state.second = { ...second, sourceKey: 'c'.repeat(64) }
  await incomplete()
  state.second = { ...second, targetId: 'post_' + suffix }
  await incomplete()
  state.second = second
  const valid = await cli(verify, { env })
  assert.equal(valid.meta.complete, true)
  assert.equal(valid.meta.matched, 2)
  assert.equal(state.writes, 0)
})

test('website discovery is explicit, rejects unsafe roots locally, and requires its own capability', async (t) => {
  const { cli, env, file, calls } = await setup(t)
  const root = 'https://docs.example.org'
  const args = ['--map', 'site.json', '--out', 'plan.json']
  await file(
    'site.json',
    JSON.stringify({
      version: 1,
      columns: {},
      source: 'docs:example',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  for (const site of [
    'http://localhost:3333',
    'https://127.0.0.1',
    'https://user:pass@host.com',
    root + '?secret=hello',
    root + '/#link',
    root + '/./a',
    root + '/%2e%2e',
    root + ':9000/docs',
  ]) {
    const error = await cli(['import', 'plan', site, '--from', 'website', ...args], {
      env,
      code: 2,
    })
    assert.doesNotMatch(JSON.stringify(error), /secret=hello|user:pass/)
  }
  await cli(['import', 'plan', root, ...args], { env, code: 2 })
  await cli(['import', 'plan', root, '--from', 'canny', ...args], { env, code: 2 })
  await cli(['import', 'plan', root, '--from', 'website', ...args, '--report', './plan.json'], {
    env,
    code: 2,
  })
  assert.equal(calls.length, 0)
  const result = await cli(['import', 'plan', root, '--from', 'mintlify', ...args], {
    env,
    code: 1,
  })
  assert.equal(result.error.code, 'import_unavailable')
  assert.deepEqual(
    calls.map((c) => c.url.pathname),
    ['/api/v1/me']
  )
  const guide = await cli(['guide', 'import', 'website'])
  assert.equal(guide.data.support, 'plan')
  assert.equal(guide.data.website, true)
  assert.equal(guide.data.transfer, 'draft_articles')
})

test('a website inventory is kept separate from the redacted reference and a partial discovery cannot produce a plan', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  const root = 'https://docs.example.org/guides/'
  const { websitePlan } = (await cli(['guide', 'import', 'website'])).data
  await file(
    'articles.json',
    JSON.stringify({
      ...websitePlan.mapping,
      source: 'site:example',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  let mode = 'incomplete'
  let approved
  const { env, calls } = await mock(t, ({ url, body }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({ data: { ...identity, capabilities: { importWebsite: true } } })
    if (url.pathname === '/api/v1/imports/runs/' + planId + '/report') {
      const record = {
        record: 1,
        action: 'created',
        sourceKey: 'f'.repeat(64),
        targetId: 'article_' + suffix,
        match: 'matched',
        ...(mode === 'located' ? { targetPath: '/hc/en/articles/123-guide' } : {}),
      }
      return send({
        data: {
          runId: planId,
          status: 'completed',
          summary: approved,
          records: [record],
          complete: true,
          matched: 1,
        },
      })
    }
    if (url.pathname === '/api/v1/imports/plans/' + planId) return send({ data: approved })
    if (url.pathname === '/api/v1/imports/runs')
      return send({ data: { runId: planId, status: 'completed', summary: approved } })
    if (url.pathname !== '/api/v1/imports/websites') return send({}, 404)
    if (mode === 'oversize') return send({}, 413)
    if (mode === 'mapping') return send({ error: { code: 'IMPORT_TARGET_CHANGED' } }, 409)
    const discovery = {
      root,
      adapter: 'website',
      complete: false,
      reason: mode === 'limit' ? 'page_limit' : 'incomplete_pages',
      sitemap: 'missing',
      urlsInSitemap: 0,
      urlsInNavigation: 0,
      outsideScope: 0,
      duplicates: 0,
      pages: [{ path: '/guides/', status: 'blocked' }],
    }
    if (mode === 'incomplete' || mode === 'limit')
      return send({ data: { discovery, review: null } })
    const review = {
      planId,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      workspaceId: identity.workspaceId,
      snapshot: 'a'.repeat(64),
      sourceDigest: 'b'.repeat(64),
      mappingDigest: body.mappingDigest,
      kind: 'article',
      totals: { rows: 1, create: 1, unchanged: 0 },
      excluded: { authorEmails: 0, tables: 0, columns: 0, relatedRecords: 0, voteTotals: 0 },
      destination: {
        id: body.categoryId,
        name: 'Articles',
        visibility: 'draft',
        revision: 'c'.repeat(64),
        authorId: body.authorId,
        locale: 'en',
      },
    }
    if (body.updateDrafts) {
      review.totals = { rows: 1, create: 0, update: 1, unchanged: 0 }
      review.updates = [
        {
          record: 1,
          articleId: 'article_' + suffix,
          previous: 'a'.repeat(64),
          proposed: 'b'.repeat(64),
        },
      ]
    }
    const inventory = {
      ...discovery,
      complete: true,
      reason: null,
      contentDigest: 'd'.repeat(64),
      pages: [
        {
          path: mode === 'other' ? '/guides-other' : '/guides/',
          status: 'draft',
          sourceKey: 'f'.repeat(64),
        },
      ],
    }
    review.sourceDigest = createHash('sha256').update(JSON.stringify(inventory)).digest('hex')
    approved = review
    return send({ data: { review, discovery: inventory } })
  })
  const args = [
    'import',
    'plan',
    root,
    '--from',
    'website',
    '--map',
    'articles.json',
    '--out',
    'plan.json',
  ]
  const incomplete = await cli([...args, '--report', 'issues.json'], { env, code: 11 })
  assert.equal(incomplete.meta.planWritten, false)
  assert.equal(incomplete.error.code, 'incomplete_discovery')
  assert.equal(JSON.parse(await readFile(join(cwd, 'issues.json'))).data.pages[0].status, 'blocked')
  mode = 'limit'
  const limited = await cli(args, { env, code: 11 })
  assert.match(limited.error.hint, /25 paths/)
  assert.match(limited.error.hint, /Markdown/)
  assert.equal(limited.meta.planWritten, false)
  mode = 'oversize'
  const before = calls.length
  const { error } = await cli(args, { env, code: 1 })
  assert.equal(error.code, 'too_large')
  assert.equal(error.retryable, false)
  assert.deepEqual(
    calls.slice(before).map((c) => c.method),
    ['GET', 'POST']
  )
  await assert.rejects(stat(join(cwd, 'plan.json')), { code: 'ENOENT' })
  assert.match(error.hint, /server and any proxy/)
  assert.doesNotMatch(error.hint, /text|fewer items/)
  mode = 'other'
  assert.equal((await cli(args, { env, code: 1 })).error.code, 'invalid_response')
  mode = 'ok'
  const example = websitePlan.example.replace('https://docs.example.org/', root).split(' ')
  assert.equal(example.shift(), 'quackback')
  const preview = await cli([...example, '--exit-code'], {
    env,
    code: 10,
  })
  assert.equal(preview.meta.applied, false)
  assert.equal(preview.meta.discovery.complete, true)
  const artifact = await readFile(join(cwd, 'plan.json'), 'utf8')
  assert.doesNotMatch(artifact, /docs\.example|guides|site:example|qb_TEST/)
  assert.equal(JSON.parse(await readFile(join(cwd, 'urls.json'))).meta.planId, planId)
  const applied = await cli([...apply, '--human', '--yes'], { env })
  assert.match(applied.stderr, /experimental/i)
  const verifySite = [...verify, '--inventory', 'urls.json']
  const missing = await cli([...verifySite, '--report', 'checked.json'], { env, code: 11 })
  assert.equal(missing.meta.matched, 1)
  assert.equal(missing.meta.complete, false)
  assert.equal(missing.data.urls[0].targetPath, null)
  assert.equal(missing.error.code, 'incomplete_transfer')
  assert.match(missing.error.message, /website URLs/)
  assert.match(missing.error.hint, /data\.urls.*data\.records.*saved report/)
  assert.deepEqual(JSON.parse(await readFile(join(cwd, 'checked.json'))), missing)
  const human = await cli([...verifySite, '--human'], { env, code: 11 })
  assert.match(human.stdout, /guides\/ → No draft URL/)
  assert.match(human.stderr, /data\.urls.*--json/)
  mode = 'located'
  const located = await cli(verifySite, { env })
  assert.equal(located.meta.complete, true)
  assert.equal(located.data.urls[0].targetPath, '/hc/en/articles/123-guide')

  const request = calls.findLast((call) => call.url.pathname === '/api/v1/imports/websites')
  assert.equal(request.body.root, root)
  assert.doesNotMatch(JSON.stringify(request.body), /site:example|qb_TEST/)
  assert.equal(preview.meta.warnings, undefined)
  const sync = await cli(['docs', ...args.slice(1, -1), 'sync.json'], { env })
  assert.match(sync.meta.warnings.join(' '), /URL.*different collection/i)
  assert.doesNotMatch(sync.meta.warnings.join(' '), /docs\.example|guides|site:example/)
  mode = 'mapping'
  const conflict = await cli(['docs', ...args.slice(1, -1), 'rejected.json'], { env, code: 1 })
  assert.equal(conflict.error.code, 'import_target_changed')
  assert.match(conflict.error.hint, /targetCategoryId.*authorId.*mapping.*main workspace language/)
  assert.doesNotMatch(conflict.error.hint, /changed or is missing|import verify/)
})

test('a rejected import preview keeps HTTP 413 and does not save a plan', async (t) => {
  const { cli, env, state, calls, cwd } = await setup(t)
  state.mode = 'oversizePreview'
  const { error } = await cli(plan, { env, code: 1 })
  assert.equal(error.code, 'too_large')
  assert.equal(error.retryable, false)
  assert.match(error.hint, /fewer items/)
  assert.deepEqual(
    calls.filter((call) => call.method === 'POST').map((call) => call.url.pathname),
    ['/api/v1/imports/plans']
  )
  assert.equal(state.writes, 0)
  await assert.rejects(stat(join(cwd, 'plan.json')), { code: 'ENOENT' })
})

test('offline API help gives the 24-hour import review window', async (t) => {
  const { cli } = await sandbox(t)
  const { data } = await cli(['api', 'describe', 'POST', '/imports/plans'])
  assert.match(data.summary, /24 hours/)
})

test('an interrupted preview cannot imply applied posts or trigger a write retry', async (t) => {
  const { cli, state, calls, env } = await setup(t)
  for (const mode of ['lostPreview', 'invalidPreview', 'failedPreview', 'redirectPreview']) {
    state.mode = mode
    const result = await cli(plan, { env, code: 1 })
    assert.equal(result.error.code, 'preview_unconfirmed')
    assert.match(result.error.message, /No records were applied/)
    assert.match(result.error.message, /24 hours/)
    assert.equal(result.error.retryable, true)
  }
  assert.equal(calls.filter((c) => c.method === 'POST').length, 4)
  assert.ok(!calls.some((call) => call.url.pathname === '/elsewhere'))
  assert.equal(state.writes, 0)
})

test('a wait budget includes the identity round trip', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) =>
    setTimeout(() => send({ data: identity }), 1250)
  )
  const waiting = await cli([...status, '--wait', '1'], { env, code: 1 })
  assert.equal(waiting.error.code, 'timeout')
  assert.equal(calls.length, 1)
})

test('private map references stay local and only post totals reach the review', async (t) => {
  const { file, cli, env, state, cwd, calls } = await setup(t)
  await file(
    'export/posts.csv',
    'id,title,author_name,votes,API key,status,board\n1,Example,Author,7,extra-cell,label@example.org,Team\n2,Second,Author,0,extra-cell,Pending,API key management'
  )
  await file('export/votes.csv', 'post_id,voter_id\n1,user-one\n1,user-two')
  await cli(['import', 'inspect', 'export', '--write-map', 'draft.json', '--include-labels'], {
    env,
  })
  const draft = JSON.parse(await readFile(join(cwd, 'draft.json')))
  for (const key of Object.keys(draft.boards)) draft.boards[key] = boardId
  for (const key of Object.keys(draft.statuses))
    draft.statuses[key] = key === 'Pending' ? 'pending' : 'open'
  await file('map.json', JSON.stringify({ ...draft, source: 'csv:team', targetBoardId: boardId }))
  await cli(plan, { env, code: 1 })
  assert.equal(calls.length, 0)
  const result = await cli([...plan, '--posts-only'], { env })
  assert.equal(result.data.historicalVotes, 7)
  assert.equal(result.data.excluded.relatedRecords, 2)
  assert.deepEqual(
    state.selected.records.map(({ voteCount, status }) => [voteCount, status]),
    [
      [7, 'open'],
      [0, 'pending'],
    ]
  )
  assert.doesNotMatch(
    JSON.stringify(state.selected),
    /extra-cell|API key|label@example|user-one|user-two|@status|@column|@board|Team/
  )
})

test('a visibility conflict or duplicate mapping key refuses a plan before authentication', async (t) => {
  const { file, cli, env, calls } = await setup(t)
  const columns = { 'Is Public': 'ignore', visibility: 'ignore' }
  const options = { ...mapping, visibility: 'public', columns }
  const records = 'id,title,author_name,visibility,Is Public\n1,Test,Author,public,'
  await file('export/posts.csv', records + 'false')
  await file('map.json', JSON.stringify(options))
  const blocked = await cli(plan, { env, code: 1 })
  assert.equal(blocked.error.code, 'unsupported_selection')
  assert.match(blocked.error.message, /unrestricted posts/)
  await file('export/posts.csv', records + 'true')
  await file('map.json', '{"visibility":"private",' + JSON.stringify(options).slice(1))
  const invalid = await cli(plan, { env, code: 2 })
  assert.equal(invalid.error.code, 'invalid_file')
  assert.match(invalid.error.message, /Duplicate JSON/)
  assert.equal(calls.length, 0)
})

test('ReadMe category order, implied index and sibling page links survive staging', async (t) => {
  const { file, cli, env, state } = await setup(t)
  await file('docs/_order.yaml', '- Zed\n- Alpha')
  await file('docs/Alpha/_order.yaml', '- first')
  await file('docs/Alpha/first.md', '# Last\n\n[Home](../Zed/home.md)')
  await file('docs/Zed/_order.yaml', '- home\n- examples\n- closing')
  await file('docs/Zed/home.md', '# Home\n\n[Samples](examples/)')
  await file('docs/Zed/examples/_order.yaml', '- b\n- a')
  await file('docs/Zed/examples/index.md', '# Examples')
  await file('docs/Zed/examples/a.md', '# A')
  await file('docs/Zed/examples/b.md', '# B')
  await file('docs/Zed/closing.md', '# Closing')
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      columns: {},
      source: 'readme:one',
      targetCategoryId: 'kb_category_' + suffix,
      authorId: identity.principalId,
    })
  )
  const args = ['import', 'plan', 'docs', '--map', 'map.json', '--out', 'first.json']
  await cli(args, { env })
  const { records } = state.selected
  assert.deepEqual(
    records.map((r) => r.title),
    ['Home', 'Examples', 'B', 'A', 'Closing', 'Last']
  )
  assert.equal(records[0].links[0].target, records[1].id)
  assert.equal(records.at(-1).links[0].target, records[0].id)
  await file('docs/_order.yaml', '- Alpha\n- Zed')
  await cli([...args.slice(0, -1), 'second.json'], { env })
  const next = state.selected.records
  assert.deepEqual(
    next.map((r) => r.title),
    ['Last', 'Home', 'Examples', 'B', 'A', 'Closing']
  )
  assert.deepEqual(next.map((r) => r.id).sort(), records.map((r) => r.id).sort())
})

test('each excluded collection needs explicit approval, including nested configured paths', async (t) => {
  const { file, cli, env, calls, state, cwd } = await manual(t, 0)
  await file(
    'manual/docusaurus.config.js',
    `
    require('node:fs').writeFileSync('ran', 'yes')
    module.exports = { plugins: [
      ['@docusaurus/plugin-content-docs', { path: 'collections/reference' }],
      ['@docusaurus/plugin-content-docs', { path: 'collections/tutorials' }]
    ] }
  `
  )
  for (const page of [
    'docs/start',
    'api-docs/a',
    'api-docs/nested/b',
    'collections/reference/a',
    'collections/tutorials/b',
  ])
    await file('manual/' + page + '.md', '# Guide')
  const folders = [
    { folder: 'api-docs', pages: 2 },
    { folder: 'collections/reference', pages: 1 },
    { folder: 'collections/tutorials', pages: 1 },
  ]
  const checked = await cli(inspectArticles, { env })
  assert.equal(checked.meta.planning.status, 'needs_review')
  assert.deepEqual(checked.data.omissions, folders)
  for (const { folder, pages } of folders) {
    const issue = checked.data.issues.find((item) => item.file === folder)
    assert.ok(issue.message.includes(pages + ' page'))
    assert.match(issue.message, /separately.*--allow-excluded-pages/)
  }
  await cli(planArticles, { env, code: 1 })
  await cli([...planArticles, '--skip-unsupported-pages'], { env, code: 1 })
  assert.equal(calls.length, 0)
  await assert.rejects(stat(join(cwd, 'ran')))
  const planned = await cli([...planArticles, '--allow-excluded-pages'], { env })
  assert.deepEqual(planned.meta.omissions, folders)
  assert.equal(state.selected.records.length, 1)
  assert.doesNotMatch(JSON.stringify(state.selected), /api-docs|collections/)
  const receipt = await cli([...apply, '--yes'], { env })
  assert.deepEqual(receipt.data.omissions, folders)
  const human = await cli(
    [...planArticles.slice(0, -1), 'second.json', '--allow-excluded-pages', '--human'],
    { env }
  )
  assert.doesNotMatch(human.stdout, /Excluded +None/)
  for (const { folder } of folders) assert.ok(human.stdout.includes(folder))
})

test('unsupported pages are listed beyond the issue cap and skipped before draft planning', async (t) => {
  const { file, cli, env, calls, state, cwd } = await manual(t, 1)
  await file('manual/component.mdx', '# Demo\n\n<Playground />')
  await file('manual/html.md', '# Details\n\n' + '<b>More</b>\n\n'.repeat(101))
  await file('manual/image.md', '# Image\n\n![Shot](missing.png)')
  await file('manual/remote.md', '# Remote\n\n![Shot](https://example.test/image.png)')
  await file('manual/widget.mdx', '# Widget\n\n{value}')
  const omissions = [
    { file: 'component.mdx', reasons: ['Component'] },
    { file: 'html.md', reasons: ['Raw HTML'] },
    { file: 'image.md', reasons: ['Image'] },
    { file: 'remote.md', reasons: ['Image'] },
    { file: 'widget.mdx', reasons: ['Dynamic content'] },
  ]
  const stopped = await cli(planArticles, { env, code: 1 })
  assert.deepEqual(stopped.data.omissions, omissions)
  assert.match(stopped.meta.planning.message, /--skip-unsupported-pages/)
  assert.equal(calls.length, 0)
  const flag = '--skip-unsupported-pages'
  const checked = await cli([...inspectArticles, flag, '--report', 'report.json'], { env })
  assert.equal(checked.meta.planning.status, 'ready')
  assert.equal(checked.data.inventory.selectedArticles, 1)
  assert.deepEqual(JSON.parse(await readFile(join(cwd, 'report.json'))).data.omissions, omissions)
  const planned = await cli(['docs', ...planArticles.slice(1), flag], { env })
  assert.deepEqual(planned.meta.omissions, omissions)
  const unknown = await cli([...apply, '--yes'], { env: expireRequest(env, 3), code: 12 })
  assert.deepEqual(unknown.data.omissions, omissions)
  assert.equal(unknown.error.code, 'outcome_unknown')
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Page 1']
  )
  assert.doesNotMatch(JSON.stringify(state.selected), /missing.png|html.md|widget.mdx/)
  const receipt = await cli(['docs', 'apply', 'plan.json', '--yes'], { env })
  assert.deepEqual(receipt.data.omissions, omissions)
  const human = await cli([...apply, '--yes', '--human'], { env })
  for (const item of omissions) assert.ok(human.stdout.includes(item.file))
})

test('skipping HTML leaves the matching Markdown identity and route available', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file('manual/guide.html', '<h1>Old</h1>')
  await file('manual/guide.md', '# Guide')
  await file('manual/start.md', '# Start\n\n[Guide](guide)')
  await cli([...planArticles, '--skip-unsupported-pages'], { env })
  const [guide, start] = state.selected.records
  assert.equal(guide.title, 'Guide')
  assert.deepEqual(start.links, [{ url: 'guide', target: guide.id }])
  await file('manual/guide.mdx', '# Duplicate')
  const duplicate = await cli([...inspectArticles, '--skip-unsupported-pages'], { env, code: 1 })
  assert.equal(duplicate.data.issueCounts.duplicate_article_id, 1)
  assert.equal(duplicate.data.issueCounts.ambiguous_link, 1)
})

test('skipped pages do not have to meet draft title, size and content limits', async (t) => {
  const { file, cli, env, state } = await manual(t, 1)
  await file('manual/empty.html', '')
  await file('manual/large.html', '<p>' + 'x'.repeat(265537) + '</p>')
  await file('manual/title.mdx', '# ' + 'x'.repeat(201) + '\n\n<Demo />')
  await file('manual/long.md', '![Dot](dot.png)\n\n' + 'x'.repeat(200001))
  const checked = await cli([...inspectArticles, '--skip-unsupported-pages'], { env })
  assert.equal(checked.data.inventory.skippedPages, 4)
  assert.equal(checked.data.issueCounts.article_limit, undefined)
  assert.equal(checked.data.issueCounts.empty_article, undefined)
  await cli([...planArticles, '--skip-unsupported-pages'], { env })
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Page 1']
  )
  const strict = await cli(inspectArticles, { env, code: 1 })
  assert.equal(strict.data.issueCounts.article_limit, 3)
  assert.equal(strict.data.issueCounts.empty_article, 1)
})

test('skipping pages cannot leave a dangling link or an empty plan', async (t) => {
  const { file, cli, env, calls } = await manual(t, 0)
  const args = [...planArticles, '--skip-unsupported-pages']
  await file('manual/image.md', '# Photo\n\n![Image](a.png)')
  assert.equal((await cli(args, { env, code: 1 })).data.issueCounts.no_articles, 1)
  await file('manual/start.md', '# Start\n\n[Photo](image.md#photo)')
  const result = await cli(args, { env, code: 1 })
  const link = result.data.issues.find((issue) => issue.code === 'skipped_page_link')
  assert.equal(link.file, 'start.md')
  assert.equal(link.line, 3)
  assert.match(link.message, /image.md/)
  assert.equal(calls.length, 0)
})

test('comments stay private and footnotes survive as text, including single-word notes', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file(
    'manual/notes.mdx',
    '# Notes\n\nHi[^1]. Also[^more]. <!-- private -->\n\n<!--\n<Demo /> {secret}\n-->\n\n[^1]: Example\n[^more]: Some words here.\n\n`<!-- sample -->`'
  )
  const result = await cli(inspectArticles, { env })
  assert.equal(result.meta.planning.status, 'ready')
  assert.match(result.data.coverage.footnotes, /plain text/)
  assert.equal(result.data.inventory.htmlBlocks, undefined)
  await cli(planArticles, { env })
  const [record] = state.selected.records
  assert.deepEqual(record.links, [])
  assert.doesNotMatch(record.content, /secret|private/)
  assert.ok(record.content.includes('`<!-- sample -->`'))
  assert.ok(record.content.includes('\\[^1]: Example'))
  assert.ok(record.content.includes('[^more]: Some words here.'))
})

test('escaped footnotes stay separate from the following Markdown block', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file('manual/notes.md', '[^a]: Alpha\n---\n\n[^b]: Beta\n===\n\n[^c]: Gamma\n# Notes')
  await cli(planArticles, { env })
  const [record] = state.selected.records
  assert.equal(
    record.content,
    '\\[^a]: Alpha\n\n---\n\n\\[^b]: Beta\n\n===\n\n\\[^c]: Gamma\n# Notes'
  )
  assert.equal(record.title, 'Notes')
})

test('a footnote keeps its indented line and its quote', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file(
    'manual/notes.md',
    '# Notes\n\n[^a]: https://example.com\n    Accessed in May.\n\n> [^b]: One\n> [^c]: Two'
  )
  await cli(planArticles, { env })
  assert.equal(
    state.selected.records[0].content,
    '# Notes\n\n\\[^a]: https://example.com\n    Accessed in May.\n\n> \\[^b]: One\n> \\[^c]: Two'
  )
})

test('safe HTML comments leave the surrounding Markdown and source lines intact', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  const source =
    '<!-- top -->\n\n# Steps\n\nOne<!-- inline --> two.\n\n<!-- between\nparagraphs -->\n\nThree.\n<!-- before -->\n- Four'
  await file('manual/steps.md', source)
  await cli(planArticles, { env })
  const [record] = state.selected.records
  assert.equal(record.content, '# Steps\n\nOne two.\n\nThree.\n\n- Four')
  const broken = source + '\n\n[Missing](missing.md)'
  await file('manual/steps.md', broken)
  const { data } = await cli(inspectArticles, { env, code: 1 })
  assert.equal(
    data.issues.find((issue) => issue.code === 'broken_link').line,
    broken.split('\n').length
  )
})

test('a later safe comment in the same paragraph does not hide the unsafe line', async (t) => {
  const { file, cli, env } = await manual(t, 0)
  await file('manual/steps.md', '#<!-- first --> Steps\nMore <!-- second --> text')
  const { data } = await cli(inspectArticles, { env })
  assert.equal(data.issues.find((issue) => issue.code === 'html_comment').line, 1)
})

test('a page containing only comments is listed and can be skipped', async (t) => {
  const { file, cli, env, state } = await manual(t, 1)
  await file('manual/notes.md', '<!-- first -->\n\n<!-- second -->\n')
  const { data } = await cli(inspectArticles, { env })
  assert.deepEqual(data.omissions, [{ file: 'notes.md', reasons: ['HTML comment'] }])
  assert.equal(data.issueCounts.empty_article, undefined)
  await cli([...planArticles, '--skip-unsupported-pages'], { env })
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Page 1']
  )
})

test('unsafe HTML comments are reported by source line and skipped only on request', async (t) => {
  const { file, cli, env, state } = await manual(t, 1)
  const pages = [
    ['code', '- One\n\n<!-- private -->\n\n    sample', 6],
    ['heading', '# Title <!-- private -->', 4],
    ['item', '- One <!-- private --> two', 4],
    ['lists', '- One\n\n<!-- -->\n\n- Two', 6],
    ['mixed', '<div>\n<!-- private -->\n</div>', 5],
    ['paragraph', '- One\n\n<!-- private -->\n\n  Two', 6],
    ['quote', '> <!-- private\n> note -->\n> Two', 4],
    ['structure', '<!-- top -->\n#<!-- private --> Title', 5],
    ['trailing', '<!-- private --> Visible', 4],
  ]
  const omissions = []
  for (const [name, body] of pages) {
    await file('manual/' + name + '.md', '---\ntitle: Steps\n---\n' + body)
    omissions.push({ file: name + '.md', reasons: ['HTML comment'] })
  }
  const { data, meta } = await cli(inspectArticles, { env })
  assert.deepEqual(data.omissions, omissions)
  assert.equal(meta.planning.status, 'needs_review')
  for (const [name, , line] of pages) {
    const issue = data.issues.find((item) => item.file === name + '.md')
    assert.equal(issue.line, line, name)
    assert.match(issue.message, new RegExp('remove.*comment.*line ' + line, 'i'))
  }
  assert.doesNotMatch(JSON.stringify(data), /private/)
  await cli(planArticles, { env, code: 1 })
  const plan = await cli([...planArticles, '--skip-unsupported-pages'], { env })
  assert.deepEqual(plan.meta.omissions, omissions)
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Page 1']
  )
})

test('a bad Docusaurus slug on a skipped page does not stop the plan', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file('manual/docusaurus.config.js', 'module.exports = {}')
  await file('manual/docs/start.md', '# Start')
  await file('manual/docs/old.md', '---\nslug: ../../elsewhere\n---\n![Dot](dot.png)')
  const plan = await cli([...planArticles, '--skip-unsupported-pages'], { env })
  assert.deepEqual(plan.meta.omissions, [{ file: 'docs/old.md', reasons: ['Image'] }])
  assert.deepEqual(
    state.selected.records.map((row) => row.title),
    ['Start']
  )
})

test('source drafts are named separately from other restricted articles', async (t) => {
  const { file, cli, env, state } = await manual(t, 0)
  await file('manual/draft.md', '---\ndraft: true\n---\n# Draft')
  await file('manual/hidden.md', '---\nhidden: true\n---\n# Hidden')
  const scan = await cli(inspectArticles, { env })
  assert.deepEqual(scan.data.sourceDrafts, ['draft.md'])
  assert.match(
    (await cli([...inspectArticles, '--human'], { env })).stdout,
    /Source draft.*draft.md/
  )
  await cli(planArticles, { env })
  assert.equal(state.selected.records.length, 2)
  assert.ok(state.selected.records.every((row) => !('publishedAt' in row)))
})

test('only staging and applying local imports get a minute, and an apply timeout names the receipt', async (t) => {
  const { cli, env, cwd } = await manual(t, 1)
  const hook = `
    import { appendFileSync } from 'node:fs'
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    AbortSignal.timeout = ms => {
      appendFileSync('timeouts', ms + '\\n')
      return timeout(ms)
    }
  `
  const timed = {
    ...env,
    NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook),
  }
  await cli(planArticles, { env: timed })
  const lost = await cli([...apply, '--yes'], { env: expireRequest(env, 3), code: 12 })
  assert.equal(lost.error.code, 'outcome_unknown')
  assert.ok(lost.error.hint.includes('quackback import status ' + planId))
  await cli([...apply, '--yes'], { env: timed })
  const times = (await readFile(join(cwd, 'timeouts'), 'utf8')).trim().split('\n').map(Number)
  assert.deepEqual(
    times.map((ms) => Math.round(ms / 1000)),
    [15, 60, 15, 15, 60]
  )
})

test('a long omission list survives the private plan and a malformed entry stops approval', async (t) => {
  const { file, cli, cwd, env, state } = await manual(t, 0)
  const files = { 'start.md': '# Guide' }
  for (let i = 0; i < 1400; i++) files[i + '目'.repeat(238) + '.md'] = '# Example\n\n<Note />'
  await file('manual.zip', zip(files))
  await cli(
    ['import', 'plan', 'manual.zip', ...planArticles.slice(3), '--skip-unsupported-pages'],
    { env }
  )
  const saved = JSON.parse(await readFile(join(cwd, 'plan.json')))
  assert.equal(saved.omissions.length, 1400)
  assert.ok((await stat(join(cwd, 'plan.json'))).size > 1024 * 1024)
  const receipt = await cli([...apply, '--yes'], { env })
  assert.deepEqual(receipt.data.omissions, saved.omissions)
  saved.omissions[0].reasons = [42]
  await file('bad.json', JSON.stringify(saved))
  await cli(['import', 'apply', 'bad.json', '--yes'], { env, code: 2 })
  assert.equal(state.writes, 1)
})

test('page flags apply only to local documentation', async (t) => {
  const { file, cli, env, calls } = await setup(t)
  await file('articles.json', JSON.stringify(articleMap))
  for (const flag of ['--allow-excluded-pages', '--skip-unsupported-pages']) {
    for (const args of [
      ['import', 'inspect', 'export'],
      plan,
      ['docs', 'plan', 'https://example.test/docs', ...planArticles.slice(3)],
    ]) {
      const result = await cli([...args, flag], { env, code: 2 })
      assert.match(result.error.message, /local documentation/)
    }
  }
  assert.equal(calls.length, 0)
})
