import assert from 'node:assert/strict'
import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { checkWriteRoute, importPlan } from './common.mjs'

export async function imports({ cli, check, sql, boardId, lab, read, file, dir }) {
  const input = join(lab.examples, 'feedback')
  const key = 'automation'
  const inspect = ['import', 'inspect', input]
  const plan = (path) => importPlan(input, 'map.json', path)
  const apply = ['import', 'apply', 'run.json']
  let id
  await check('Discover CSV, edit its mapping and estimate historical votes offline', async () => {
    const inspected = await cli([...inspect, '--write-map', 'initial.json'], { key: null })
    assert.equal(inspected.data.inventory.historicalVotes, 34)
    const map = {
      ...(await read('initial.json')),
      source: 'csv:customer-feedback',
      targetBoardId: boardId,
    }
    await file('map.json', map)
    assert.equal(
      (await cli([...inspect, '--map', 'map.json'], { key: null })).data.inventory.posts,
      2
    )
    await cli(plan('unavailable.json'), { key: 'feedback', code: 1 })
  })
  await check('Plan creates a private reference and no content or identities', async () => {
    const before = await sql`select count(*)::int n from principal`
    const { data } = await cli([...plan('run.json'), '--exit-code'], { key, code: 10 })
    id = data.planId
    assert.deepEqual(data.totals, { rows: 2, create: 2, unchanged: 0 })
    assert.equal(data.historicalVotes, 34)
    const saved = await read('run.json')
    assert.doesNotMatch(JSON.stringify(saved), /Avery|idea-101|Filter by release/)
    assert.equal((await stat(join(dir, 'run.json'))).mode & 0o077, 0)
    assert.equal((await cli(apply, { key, code: 3 })).error.code, 'confirmation_required')
    await cli([...apply, '--yes'], { key: 'admin', code: 1 })
    assert.equal((await sql`select count(*)::int n from posts`)[0].n, 0)
    assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
    assert.deepEqual(await sql`select count(*)::int n from principal`, before)
  })
  await check('Concurrent apply returns one completed run and one copy of each post', async () => {
    const replies = await Promise.all([0, 1].map(() => cli([...apply, '--yes'], { key })))
    for (const { data } of replies) assert.equal(data.runId, id)
    assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 1)
    assert.equal((await sql`select count(*)::int n from posts`)[0].n, 2)
    const { data } = await cli(
      ['posts', 'list', '--board', boardId, '--sort', 'votes', '--fields', 'title,voteCount'],
      { key: 'feedback' }
    )
    assert.deepEqual(data, [
      { title: 'Filter by release', voteCount: 23 },
      { title: 'Saved board views', voteCount: 11 },
    ])
  })
  await check('Audit rows identify plan and apply routes without the imported data', async () => {
    await checkWriteRoute(sql, '/api/v1/imports/plans', 'Owner')
    await checkWriteRoute(sql, '/api/v1/imports/runs', 'Owner')
  })
  await check('Status, reconciliation and second pass agree', async () => {
    const status = await cli(['import', 'status', id, '--wait', '10'], { key })
    assert.equal(status.data.status, 'completed')
    const result = await cli(['import', 'verify', id, '--report', 'verified.json'], { key })
    assert.equal(result.meta.matched, 2)
    assert.equal(result.meta.complete, true)
    assert.deepEqual(await read('verified.json'), result)
    const next = await cli([...plan('again.json'), '--exit-code'], { key })
    assert.deepEqual(next.data.totals, { rows: 2, unchanged: 2, create: 0 })
  })
  await check(
    'Edited destination is identified and a new plan refuses to overwrite it',
    async () => {
      await sql`update posts set title='Changed by an editor' where title='Saved board views'`
      const verify = await cli(['import', 'verify', id], { key, code: 11 })
      assert.equal(verify.meta.matched, 1)
      assert.equal(verify.meta.complete, false)
      const changed = await cli(plan('edited.json'), { key, code: 1 })
      assert.equal(changed.error.code, 'import_target_changed')
      assert.equal(changed.error.record, 2)
    }
  )
}

export async function docs({ cli, check, categoryId, authorId, lab, read, file }) {
  const input = join(lab.examples, 'docs')
  const plan = (out) => importPlan(input, 'map.json', out)
  let id
  await check('Mintlify navigation and circular links are detected offline', async () => {
    const { data } = await cli(['import', 'inspect', input, '--write-map', 'drafts.json'], {
      key: null,
    })
    assert.equal(data.source.type, 'mintlify')
    assert.equal(data.inventory.internalLinks, 2)
    assert.equal(data.inventory.listedPages, 2)
    await file('map.json', {
      ...(await read('drafts.json')),
      source: 'mintlify:guides',
      targetCategoryId: categoryId,
      authorId,
    })
  })
  await check('Mapped articles are staged as drafts for an active author', async () => {
    const { data } = await cli(plan('docs.json'))
    assert.equal(data.destination.visibility, 'draft')
    assert.equal(data.totals.create, 2)
    assert.deepEqual((await cli(['articles', 'list'])).data, [])
    id = data.planId
    assert.equal((await cli(['import', 'apply', 'docs.json', '--yes'])).data.runId, id)
  })
  await check('Drafts remain hidden and both links resolve to Quackback articles', async () => {
    const drafts = await cli(['articles', 'list', '--status', 'draft', '--category', categoryId])
    assert.equal(drafts.data.length, 2)
    assert.deepEqual((await cli(['articles', 'list'], { key: 'reader' })).data, [])
    for (const draft of drafts.data) {
      const { data } = await cli(['articles', 'get', draft.id])
      assert.equal(data.publishedAt, null)
      const other = drafts.data.find((r) => r.id !== draft.id)
      assert.match(data.content, /\/hc\/en\/articles\//)
      assert.ok(data.content.includes(other.slug))
      assert.doesNotMatch(data.content, /\.md\)/)
    }
  })
  await check('Article reconciliation and idempotent replan', async () => {
    assert.equal((await cli(['import', 'verify', id])).meta.matched, 2)
    assert.equal((await cli(plan('again.json'))).data.totals.unchanged, 2)
  })
}

export async function audience({
  cli,
  check,
  boardId,
  publicId,
  signedId,
  closedId,
  sql,
  lab,
  read,
  file,
}) {
  const input = join(lab.examples, 'feedback')
  await cli(['import', 'inspect', input, '--write-map', 'sample.json'], { key: null })
  const map = await read('sample.json')
  async function review(targetBoardId, visibility, code = 1) {
    await file('map.json', { ...map, source: 'csv:audience', targetBoardId, visibility })
    return cli(importPlan(input, 'map.json', 'transfer.json'), { code })
  }
  for (const [name, target, access] of [
    ['team', boardId, 'public'],
    ['signed-in', signedId, 'private'],
    ['public', publicId, 'private'],
    ['closed', closedId, 'private'],
  ])
    await check('Reject mismatched or unavailable board ' + name, async () => {
      const { error } = await review(target, access)
      if (name !== 'closed') assert.equal(error.code, 'import_visibility')
      assert.equal((await sql`select count(*)::int n from posts`)[0].n, 0)
    })
  await check('Explicit public visibility requires confirmation', async () => {
    const { data } = await review(publicId, 'public', 0)
    assert.equal(data.destination.visibility, 'public')
    const apply = ['import', 'apply', 'transfer.json']
    await cli(apply, { code: 3 })
    assert.equal((await sql`select count(*)::int n from posts`)[0].n, 0)
    await cli([...apply, '--yes'])
    assert.equal((await cli(['posts', 'list', '--board', publicId])).data.length, 2)
    assert.equal((await cli(['posts', 'list', '--board', boardId])).data.length, 0)
  })
}

export async function archives({ cli, check, dir, file, sql }) {
  // Reading the suite list in an extracted evidence kit needs only Node.
  const { unzipSync, strFromU8 } = await import('fflate')
  const files = unzipSync(await readFile(join(dir, 'workspace.zip')))
  const manifest = JSON.parse(strFromU8(files['manifest.json']))
  const proof = {}
  await check(
    'Native archive contains every user and lead across the 5,000 row boundary',
    async () => {
      assert.equal(manifest.entities.users, 5010)
      const people = strFromU8(files['users.csv']).trimEnd().split('\n').slice(1)
      const emails = new Set(people.map((row) => row.split(',')[1].replaceAll('"', '')))
      assert.equal(people.length, 5010)
      assert.equal(emails.size, 5010)
      for (let i = 0; i < 5010; i++) assert.ok(emails.has('person' + i + '@example.test'))
    }
  )
  await check('Tied posts in a multi-page export are unique and exhaustive', async () => {
    const rows = strFromU8(files['posts.csv']).trimEnd().split('\n').slice(1)
    assert.equal(rows.length, 5013)
    const titles = new Set(rows.map((row) => row.split(',')[1].replaceAll('"', '')))
    assert.equal(titles.size, 5013)
    for (let i = 0; i < 5013; i++) assert.ok(titles.has('archives feedback ' + i))
  })
  await check('Native ZIP is recognized offline and all 12 entity counts match', async () => {
    const { data } = await cli(['import', 'inspect', 'workspace.zip'], { key: null })
    assert.equal(data.source.type, 'quackback')
    assert.equal(data.coverage.restore, 'inventory only')
    assert.equal(data.coverage.userRows, 7)
    assert.equal(data.coverage.leadRows, 5003)
    assert.match(data.coverage.peopleCheck, /both totals/)
    assert.equal(Object.keys(manifest.entities).length, 12)
    for (const [field, n] of Object.entries(manifest.entities))
      assert.equal(data.inventory[field], n, field)
    assert.equal(data.inventory.posts, 5013)
    Object.assign(proof, {
      type: data.source.type,
      entities: Object.keys(manifest.entities).length,
      users: data.coverage.userRows,
      leads: data.coverage.leadRows,
      posts: data.inventory.posts,
    })
  })
  await check(
    'A workspace export cannot be planned as a restore or reinterpreted as CSV',
    async () => {
      const offline = { key: null, code: 2 }
      await file('map.json', { version: 1, source: 'quackback:archive', columns: {} })
      const failure = await cli(importPlan('workspace.zip', 'map.json', 'never.json'), {
        key: null,
        code: 1,
      })
      assert.equal(failure.error.code, 'unsupported_selection')
      assert.match(failure.error.message, /inventory checks only/)
      const reinterpret = await cli(
        ['import', 'inspect', 'workspace.zip', '--from', 'csv'],
        offline
      )
      assert.equal(reinterpret.error.code, 'invalid_usage')
      assert.equal((await sql`select count(*)::int n from import_runs`)[0].n, 0)
      proof.refused = true
    }
  )
  return proof
}
