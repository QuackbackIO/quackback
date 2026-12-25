import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { zip } from '../../../../../packages/cli/tests/zip.mjs'
import { webhookIntegration } from '../integration.mjs'
import { lifecycle } from './lifecycle.mjs'
import { collectionImport } from './collections.mjs'
import { alertRecovery, teamDelivery } from './alerts.mjs'
import { delivery, lostReceipt } from './delivery.mjs'
import { restartWorkflow } from './restart.mjs'
import { simultaneous } from './simultaneous.mjs'
import { paging, queryCost } from './paging.mjs'
import { acknowledgementDelivery } from './acknowledgements.mjs'
import { voteContentionCase } from './voting.mjs'
import { incidentReads } from './incident-reads.mjs'
import { benchmark } from './latency.mjs'
import { uuid } from '../common.mjs'
import { formats, label, rows, table } from './generate.mjs'

const schema = getSchema([StarterKit, TableKit])
const tick = String.fromCharCode(96)
const fence = tick.repeat(3)

async function loadBatch(ctx, filename, from, n) {
  const { cli, phase } = ctx
  const flags = [filename, '--from', from, '--map', 'map.json']
  phase('offline inspection')
  const inspect = await cli(['import', 'inspect', ...flags], { key: null })
  assert.equal(inspect.meta.uploaded, false, 'inspection stays offline')
  assert.equal(inspect.meta.planning.status, 'ready', 'offline plan readiness')
  phase('stage')
  const original = await cli(['import', 'plan', ...flags, '--out', 'plan.json'])
  assert.deepEqual(original.data.totals, { rows: n, create: n, unchanged: 0 }, 'plan totals')
  phase('commit')
  const commit = ['import', 'apply', 'plan.json', '--yes']
  const {
    data: { runId },
  } = await cli(commit)
  assert.equal(runId, original.data.planId, 'run identity')
  phase('concurrent replay')
  const receipts = await Promise.all([cli(commit), cli(commit)])
  for (const item of receipts) assert.equal(item.data.runId, runId, 'stable receipt')
  phase('verify')
  const result = await cli(['import', 'verify', runId])
  assert.equal(result.meta.matched, n, 'verified record count')
  assert.equal(result.meta.complete, true, 'complete verification')
  assert.equal(new Set(result.data.records.map((x) => x.targetId)).size, n, 'distinct target count')
  return runId
}

async function feedbackImport(ctx) {
  const { seed, boardId, sql, r, cli, file, phase } = ctx
  const size = [1, 2, 7, 19, 47, 63, 97, 113, 127, 149, 197, 251, 291, 313, 377, 401, 499, 500][
    (seed - 1) % 18
  ]
  const records = rows(seed, size)
  const fmt = formats[(seed - 1) % formats.length]
  const input = table(seed, fmt, records)
  const zipped = seed % 2 === 0
  await file('map.json', {
    version: 1,
    source: 'feedback:pilot',
    columns: {},
    targetBoardId: boardId,
    visibility: 'private',
    votes: 'counts_only',
  })
  const first = zipped ? 'posts.zip' : input.filename
  await file(first, zipped ? zip({ [input.filename]: input.text }) : input.text)
  await loadBatch(ctx, first, input.from, size)
  phase('shuffle and change file representation')
  const revised = table(seed + 1, formats[(seed + 1) % formats.length], r.shuffle(records))
  await file(revised.filename, revised.text)
  const replay = await cli([
    'import',
    'plan',
    revised.filename,
    '--from',
    revised.from,
    '--map',
    'map.json',
    '--out',
    'replay.json',
  ])
  assert.deepEqual(
    replay.data.totals,
    { rows: size, create: 0, unchanged: size },
    'stable identities on shuffled replay'
  )
  phase('storage comparison')
  const targets = await sql.unsafe(
    'SELECT p.title,p.content,p.vote_count,p.created_at,s.slug,a.type,a.display_name,a.user_id,a.contact_email FROM posts p JOIN post_statuses s ON p.status_id=s.id JOIN principal a ON a.id=p.principal_id'
  )
  const byTitle = new Map(targets.map((t) => [t.title, t]))
  assert.equal(targets.length, size, 'no post duplicated')
  for (const row of records) {
    const t = byTitle.get(row.title)
    assert.ok(t, 'missing title')
    assert.equal(t.content, row.content, 'original body')
    assert.equal(t.vote_count, row.vote_count, 'original votes')
    assert.equal(t.slug, row.status, 'original status')
    assert.equal(
      t.created_at.toISOString(),
      new Date(row.created_at).toISOString(),
      'UTC timestamp'
    )
    assert.equal(t.display_name, row.author_name, 'display name')
    assert.equal(t.type, 'anonymous', 'historical profile type')
    assert.equal(t.user_id, null, 'historical profile user')
    assert.equal(t.contact_email, null, 'historical profile email')
  }
  phase('ordered CLI retrieval')
  for (const order of ['votes', 'newest', 'oldest']) {
    const response = await cli([
      'posts',
      'list',
      '--limit',
      '91',
      '--all',
      '--sort',
      order,
      '--fields',
      'title,voteCount',
    ])
    const ordering =
      order === 'votes'
        ? 'vote_count desc,created_at desc,id desc'
        : order === 'oldest'
          ? 'created_at,id'
          : 'created_at desc,id desc'
    const expected = await sql.unsafe(
      'SELECT title,vote_count AS "voteCount" FROM posts ORDER BY ' + ordering
    )
    assert.deepEqual(response.data, Array.from(expected), 'sorted full result')
  }
  return { rows: size, fmt, zipped, sortedRows: size * 3 }
}

function richPage(r, i, n) {
  const title = 'Example ' + String(i).padStart(3, '0')
  const next = (i + 1) % n
  const plain = 'parameter_' + i
  const code = tick + plain + tick
  const linked = '[See ' + code + ' here](entry-' + next + '.md#section)'
  const list = [
    '**' + code + '**',
    '*' + code + '*',
    '~~' + code + '~~',
    linked,
    '**Try ' + code + ' now**',
    code,
    '**text**',
  ][i % 7]
  const example = 'const a_' + i + ' = "✓"'
  const prose = label(r)
  const text = [
    '---',
    'title: ' + JSON.stringify(title),
    'locale: en',
    '---',
    '',
    '## Section',
    '',
    prose + ' ' + list + '.',
    '',
    '[Next](entry-' + next + '.md#section)',
    '',
    '| Choice | Value |',
    '| --- | --- |',
    '| ' + i + ' | ' + code + ' |',
    '',
    fence + 'js',
    example,
    fence,
    '',
  ]
  return {
    title,
    example,
    prose,
    plain,
    next,
    links: 1 + Number(i % 7 === 3),
    body: text.join(r.pick(['\n', '\r\n'])),
  }
}

async function draftImport(ctx) {
  const { seed, cli, file, dir, r, categoryId, authorId, phase, sql } = ctx
  const n = [7, 14, 28, 49, 98, 196, 350, 500][(seed - 1) % 8]
  const records = Array.from({ length: n }, (_, i) => richPage(r, i, n))
  await file('map.json', {
    version: 1,
    source: 'docs:pilot',
    columns: {},
    targetCategoryId: categoryId,
    authorId,
  })
  await mkdir(join(dir, 'manual'))
  for (const [i, record] of records.entries()) await file('manual/entry-' + i + '.md', record.body)
  await loadBatch(ctx, 'manual', 'markdown', n)
  phase('replan')
  const again = await cli([
    'import',
    'plan',
    'manual',
    '--from',
    'markdown',
    '--map',
    'map.json',
    '--out',
    'replay.json',
  ])
  assert.deepEqual(again.data.totals, { rows: n, create: 0, unchanged: n }, 'linked draft replay')
  phase('reader and editor')
  const stored = await sql.unsafe(
    'SELECT content_json,content,published_at,slug,url_id,title FROM kb_articles ORDER BY title'
  )
  assert.equal(stored.length, n, 'article count')
  const invalid = []
  let linkTotal = 0
  for (const [i, record] of records.entries()) {
    const row = stored[i]
    assert.equal(row.title, record.title, 'title order')
    assert.equal(row.published_at, null, 'no publication')
    const target = stored[record.next]
    const dest = '/hc/en/articles/' + target.url_id + '-' + target.slug + '#section'
    const links = []
    const blocks = []
    let tables = 0
    const node = schema.nodeFromJSON(row.content_json)
    try {
      node.check()
    } catch {
      invalid.push(i)
    }
    node.descendants((child) => {
      if (child.type.name === 'codeBlock') blocks.push(child.textContent)
      if (child.type.name === 'table') tables++
      for (const mark of child.marks) if (mark.type.name === 'link') links.push(mark.attrs.href)
    })
    assert.equal(tables, 1, 'one table per draft')
    assert.deepEqual(blocks, [record.example], 'code block')
    assert.ok(
      node.textContent.includes(record.prose) && node.textContent.includes(record.plain),
      'source text'
    )
    assert.ok(
      links.length >= record.links && links.every((url) => url === dest),
      'resolved destinations'
    )
    assert.ok(row.content.includes('](' + dest + ')'), 'projected link')
    linkTotal += record.links
  }
  assert.equal(invalid.length, 0, invalid.length + ' invalid editor documents of ' + n)
  return { drafts: n, links: linkTotal, tables: n, code: n }
}
export const models = {
  ...lifecycle,
  batch: { fixture: 'imports', run: feedbackImport },
  draft: { fixture: 'docs', run: draftImport },
  alertretry: { fixture: 'opsupport', optIn: true, withMail: true, run: alertRecovery },
  acknowledgements: {
    fixture: 'opsupport',
    optIn: true,
    withMail: true,
    run: acknowledgementDelivery,
  },
  alerts: { fixture: 'opsupport', optIn: true, withMail: true, run: teamDelivery },
  lostreceipt: { fixture: 'opsupport', optIn: true, withMail: true, run: lostReceipt },
  delivery: { fixture: 'opsupport', optIn: true, withMail: true, run: delivery },
  restarts: { fixture: 'opbridges', optIn: true, run: restartWorkflow },
  collections: { fixture: 'docs', optIn: true, run: (ctx) => collectionImport(ctx, schema) },
}

async function editorWrites({
  write,
  phase,
  file,
  cli,
  categoryId,
  authorId,
  boardId,
  r,
  seed,
  sql,
}) {
  const example = 'item_' + seed
  const url = 'https://docs.example.test/guide/' + seed
  const code = tick + example + tick
  const body = 'Read [' + code + '](' + url + ') and **' + code + '**. ' + label(r)
  const failed = []
  async function check(table, id, step) {
    const row = (
      await sql.unsafe('SELECT content_json, content FROM ' + table + ' WHERE id=$1', [uuid(id)])
    )[0]
    assert.ok(row?.content_json, 'rich text document persisted for ' + step)
    const doc = schema.nodeFromJSON(row.content_json)
    try {
      doc.check()
    } catch {
      failed.push(step)
    }
    assert.equal(doc.textContent.split(example).length, 3, 'both code labels preserved')
    const hrefs = []
    doc.descendants((n) => {
      for (const m of n.marks) if (m.type.name === 'link') hrefs.push(m.attrs.href)
    })
    assert.deepEqual(hrefs, [url], 'clickable label target')
  }
  phase('article create')
  await file('article.md', body)
  const a = await write(
    'articles',
    'create',
    '--author',
    authorId,
    '--category',
    categoryId,
    '--title',
    'Start here',
    '--file',
    'article.md'
  )
  await check('kb_articles', a.id, 'create')
  phase('article update')
  await write('articles', 'update', a.id, '--content', 'Revised ' + body)
  await check('kb_articles', a.id, 'update')
  const read = await cli(['articles', 'get', a.id])
  assert.equal(read.data.publishedAt, null, 'article still private')
  assert.ok(read.data.content.includes(url), 'article projection keeps URL')
  phase('changelog create')
  const release = await write('changelog', 'create', '--title', 'Notes', '--file', 'article.md')
  await check('changelog_entries', release.id, 'changelog')
  phase('feedback create')
  const post = await write(
    'posts',
    'create',
    '--board',
    boardId,
    '--title',
    'A request',
    '--file',
    'article.md'
  )
  await check('posts', post.id, 'post')
  phase('load saved content into editor')
  assert.equal(failed.length, 0, 'editor failed on ' + failed.join(','))
  return { writes: 4 }
}
models.editor = { fixture: 'opdocs', run: editorWrites }

async function feedback({ r, seed, boardId, authorId, cli, write, sql, phase, get }) {
  const statuses = (await cli(['statuses', 'list'])).data.filter((s) =>
    ['open', 'planned'].includes(s.slug)
  )
  assert.equal(statuses.length, 2, 'default and planned statuses')
  const posts = []
  for (let i = 0; i < 3; ++i) {
    const title = 'Request ' + seed + ' ' + i + ' ' + label(r)
    const { id } = await write(
      'posts',
      'create',
      '--board',
      boardId,
      '--title',
      title,
      '--content',
      'Description ' + i
    )
    const initial = await get('posts/' + id)
    assert.equal(initial.title, title, 'fresh post')
    // Creation adds the API principal's vote. The later proxy voter is a different person.
    assert.equal(initial.voteCount, 1, 'one automatic author vote')
    const [voter] = await sql.unsafe(
      'SELECT v.principal_id=p.principal_id AS owns,v.principal_id<>$2 AS distinct_proxy FROM post_votes v JOIN posts p ON p.id=v.post_id WHERE p.id=$1',
      [uuid(id), uuid(authorId)]
    )
    assert.ok(voter?.owns && voter.distinct_proxy, 'author owns the original vote')
    posts.push({ id, title, status: initial.statusId, comments: [], voted: 0 })
  }
  async function audit(p) {
    const comments = p.comments.filter((c) => !c.private).length
    const [row] = await sql.unsafe(
      'SELECT title, status_id, vote_count, comment_count, (SELECT count(*)::int FROM post_votes WHERE post_id=p.id) AS votes, (SELECT count(*)::int FROM post_comments WHERE post_id=p.id AND deleted_at IS NULL AND NOT is_private) AS visible FROM posts p WHERE id=$1',
      [uuid(p.id)]
    )
    assert.equal(row.title, p.title, 'stored title')
    assert.equal(row.status_id.replaceAll('-', ''), uuid(p.status), 'stored status')
    assert.equal(row.votes, 1 + p.voted, 'one vote per user')
    assert.equal(row.vote_count, row.votes, 'denormalized vote count')
    assert.equal(row.visible, comments, 'public comment rows')
    assert.equal(row.comment_count, row.visible, 'denormalized comment count')
  }
  const actions = r.shuffle([
    'comment',
    'note',
    'vote',
    'vote',
    'status',
    'rename',
    'remove',
    'comment',
    'status',
    'vote',
    'comment',
    'remove',
    'rename',
    'comment',
    'note',
    'edit',
    'remove',
  ])
  const exercised = {}
  let changes = 0
  for (const [i, action] of actions.entries()) {
    const editable = posts.filter((p) => p.comments.length > 0)
    const modify = ['remove', 'edit'].includes(action)
    const p = r.pick(modify && editable.length ? editable : posts)
    const op = modify && !editable.length ? 'comment' : action
    phase('feedback ' + op + ' ' + i)
    exercised[op] = (exercised[op] ?? 0) + 1
    if (op === 'rename') {
      p.title = 'Renamed ' + i + ' ' + label(r)
      await write('posts', 'update', p.id, '--title', p.title)
    } else if (op === 'vote') {
      await write('posts', p.voted ? 'unvote-for' : 'vote-for', p.id, '--voter', authorId)
      p.voted = 1 - p.voted
    } else if (op === 'status') {
      p.status = statuses.find((s) => s.id !== p.status).id
      await write('posts', 'update', p.id, '--status', p.status, '--notify', 'false')
    } else if (op === 'remove') {
      const [c] = p.comments.splice(r.int(p.comments.length), 1)
      await write('comments', 'delete', c.id)
    } else if (op === 'edit') {
      const comment = r.pick(p.comments)
      await write('comments', 'update', comment.id, '--content', 'Edited ' + i + ' ' + label(r))
    } else {
      const internal = op === 'note'
      const created = await write(
        'comments',
        'create',
        p.id,
        '--is-private',
        String(internal),
        '--content',
        'Note ' + i + ' ' + label(r)
      )
      p.comments.push({ id: created.id, private: internal })
    }
    await audit(p)
    changes++
  }
  phase('feedback independent read')
  for (const p of posts) {
    const read = (await cli(['posts', 'get', p.id])).data
    assert.equal(read.title, p.title, 'read after rename')
    assert.equal(read.statusId, p.status, 'last status')
    assert.equal(read.voteCount, 1 + p.voted, 'visible vote count')
  }
  phase('concurrent comments')
  const p = r.pick(posts)
  const added = await Promise.all(
    Array.from({ length: 3 }, (_, n) =>
      write('comments', 'create', p.id, '--content', 'Simultaneous ' + n)
    )
  )
  for (const c of added) p.comments.push({ id: c.id, private: false })
  await audit(p)
  phase('delete and enumerate')
  const removed = posts.splice(r.int(posts.length), 1)[0]
  await write('posts', 'delete', removed.id)
  const visible = await cli(['posts', 'list', '--all', '--limit', '1'])
  assert.deepEqual(
    visible.data.map((row) => row.id).sort(),
    posts.map((p) => p.id).sort(),
    'live post identities'
  )
  return { changes, exercised, concurrentComments: 3, softDeletes: 1 }
}
models.feedback = { fixture: 'opdocs', run: feedback }

async function support({ seed, r, cli, write, sql, phase }) {
  let messages = 0
  for (const kind of r.shuffle(['tickets', 'conversations'])) {
    const ticket = kind === 'tickets'
    const id = (await cli([kind, 'list'])).data[0].id
    const items = []
    const sequence = r.shuffle(['reply', 'note', 'note', 'reply', 'note', 'reply', 'reply'])
    for (const [i, verb] of sequence.entries()) {
      phase(kind + ' ' + verb + ' ' + i)
      const sentinel = 'Sample' + seed + 'r' + i + '-' + kind
      await write(kind, verb, id, '--content', sentinel + ' ' + label(r))
      items.push({ sentinel, internal: verb === 'note' })
      ++messages
    }
    phase(kind + ' independent storage and visibility')
    const links = ticket ? 'ticket_id' : 'conversation_id'
    const saved = await sql.unsafe(
      'SELECT content,is_internal FROM conversation_messages WHERE ' + links + '=$1',
      [uuid(id)]
    )
    for (const item of items) {
      const matched = saved.filter((row) => row.content.includes(item.sentinel))
      assert.equal(matched.length, 1, 'one message in correct thread')
      assert.equal(matched[0].is_internal, item.internal, 'note flag')
    }
    for (const internal of [false, true]) {
      const list = await cli([kind, 'messages', id, '--include-internal', String(internal)])
      const json = JSON.stringify(list.data)
      for (const item of items)
        assert.equal(json.includes(item.sentinel), internal || !item.internal, 'filtered messages')
    }
    phase(kind + ' close and reopen')
    await write(kind, ticket ? 'resolve' : 'close', id)
    await write(kind, 'reopen', id)
    const opened = (await cli([kind, 'get', id])).data
    assert.ok(
      opened.id === id && opened.status !== 'closed' && opened.status !== 'resolved',
      'thread reopened'
    )
  }
  return { messages, notes: 6, reopens: 2 }
}
models.support = { fixture: 'opsupport', run: support }

// Start with interleaved historical rows on both parents, then drive both
// entry points through a single live pair and compare to SQL independently.
models.paired = {
  fixture: 'opthread',
  optIn: true,
  async run({ seed, r, thread, cli, write, sql, phase }) {
    const { ticketId, conversationId, expected } = thread
    const sides = [
      ['tickets', ticketId],
      ['conversations', conversationId],
    ]
    const changes = r.shuffle(
      sides.flatMap(([kind, id]) =>
        ['note', 'reply', 'note', 'reply'].map((verb) => ({ kind, id, verb }))
      )
    )
    for (const [i, change] of changes.entries()) {
      const { kind, id, verb } = change
      phase('linked ' + kind + ' ' + verb + ' ' + i)
      change.body = 'Paired ' + seed + ' ' + i + ' ' + kind + ' ' + verb + ' example'
      await write(kind, verb, id, '--content', change.body)
    }
    phase('paired storage')
    const saved = await sql.unsafe(
      'SELECT id,content,is_internal FROM conversation_messages WHERE conversation_id=$1 OR ticket_id=$2 ORDER BY created_at,id',
      [uuid(conversationId), uuid(ticketId)]
    )
    assert.equal(saved.length, expected.length + changes.length, 'one row per new message')
    assert.deepEqual(
      saved.slice(0, expected.length).map((m) => m.content),
      expected,
      'history unchanged'
    )
    for (const change of changes) {
      const matched = saved.filter((msg) => msg.content === change.body)
      assert.equal(matched.length, 1, 'new message stored once')
      assert.equal(matched[0].is_internal, change.verb === 'note', 'new message visibility')
    }
    for (const [kind, id] of r.shuffle(sides)) {
      for (const include of r.shuffle([undefined, false, true])) {
        phase(kind + ' paired view ' + (include ?? 'default'))
        const args = include === undefined ? [] : ['--include-internal', String(include)]
        const result = await cli([kind, 'messages', id, '--all', ...args])
        const wanted = saved.filter((m) => include || !m.is_internal)
        assert.equal(result.meta.complete, true, 'complete history')
        assert.ok(result.meta.pages > 1, 'paged history')
        assert.deepEqual(
          result.data.map((m) => [uuid(m.id), m.content, m.isInternal]),
          wanted.map((m) => [m.id.replaceAll('-', ''), m.content, m.is_internal]),
          'paired history and visibility'
        )
      }
    }
    return {
      history: expected.length,
      added: changes.length,
      views: 6,
      staff: saved.length,
      public: saved.filter((m) => !m.is_internal).length,
    }
  },
}

async function settings({ seed, r, cli, sql, file, phase }) {
  const options = { key: 'automation' }
  const read = async () => (await cli(['settings', 'get', 'messenger'], { key: 'settings' })).data
  const getValue = async () =>
    (
      await sql.unsafe(
        "SELECT widget_config::jsonb->'messenger'->>'welcomeMessage' AS message FROM settings"
      )
    )[0].message
  const original = await read()
  const saved = []
  let current = original.value.welcomeMessage
  for (let i = 0; i < 3; i++) {
    phase('two competing reviews ' + i)
    const edits = r.shuffle(['First', 'Other']).map((k) => ({
      label: k + i,
      value: k + ' ' + seed + ' ' + i + ' ' + label(r) + '\nGood morning',
    }))
    for (const edit of edits) {
      await file(edit.label + '.patch.json', { welcomeMessage: edit.value })
      await cli(
        [
          'settings',
          'plan',
          'messenger',
          '--file',
          edit.label + '.patch.json',
          '--out',
          edit.label + '.json',
        ],
        options
      )
    }
    assert.equal((await read()).value.welcomeMessage, current, 'preview changed state')
    const [win, lose] = r.shuffle(edits)
    const apply = (e) => ['settings', 'apply', e.label + '.json', '--yes']
    const previous = current
    const result = await cli(apply(win), options)
    saved.push({ id: result.data.receipt.id, previous })
    current = win.value
    const stale = await cli(apply(lose), { ...options, exit: 1 })
    assert.equal(stale.error.code, 'stale_plan', 'losing patch stays stale')
    assert.equal(await getValue(), current, 'persisted setting')
    assert.equal((await read()).value.welcomeMessage, current, 'visible setting')
  }
  phase('undo guarded by revision')
  await cli(['settings', 'undo', saved[0].id, '--yes'], { ...options, exit: 1 })
  assert.equal(await getValue(), current, 'stale undo must leave latest change')
  const last = saved.at(-1)
  assert.equal(
    (await cli(['settings', 'undo', last.id, '--yes'], options)).data.undone,
    true,
    'undo result'
  )
  assert.equal(await getValue(), last.previous, 'undo reached previous setting')
  return { updates: 3, stalePlans: 3, undoAttempts: 2 }
}
models.settings = { fixture: 'settings', run: settings }

async function releases({ r, seed, cli, sql, phase, file }) {
  const keys = new Set()
  let calls = 0
  for (let j = 0; j < 3; j++) {
    phase('publish concurrently ' + j)
    const key = 'qa/notes@v' + seed + '.' + j + '.0'
    const title = 'Product ' + j + ' ' + label(r)
    const name = 'notes' + j + '.md'
    await file(name, '## News\n\n' + label(r) + ' and **new features**.')
    const args = ['changelog', 'publish', '--key', key, '--title', title, '--file', name, '--yes']
    const qty = 2 + r.int(4)
    const receipts = await Promise.all(
      Array.from({ length: qty }, () => cli(args, { key: 'automation' }))
    )
    for (const response of receipts)
      assert.deepEqual(response.data, receipts[0].data, 'one publishing receipt')
    calls += qty
    const id = receipts[0].data.id
    assert.ok(!keys.has(id), 'independent release IDs')
    keys.add(id)
    phase('read from second key ' + j)
    const read = (await cli(['changelog', 'get', id], { key: 'feedback' })).data
    assert.equal(read.title, title, 'published release title')
    await file(name, '## Different content\n')
    const conflict = await cli(args, { key: 'automation', exit: 1 })
    assert.equal(conflict.error.code, 'release_key_conflict', 'changed body blocked on replay')
  }
  const [summary] = await sql.unsafe(
    'SELECT count(*)::int AS releases, (SELECT count(*)::int FROM changelog_entries) AS entries FROM changelog_releases'
  )
  assert.deepEqual(summary, { releases: 3, entries: 3 }, 'one changelog entry per key')
  return { releases: 3, attempts: calls, conflicts: 3 }
}
models.releases = { fixture: 'releases', run: releases }

async function incidents({ r, write, cli, sql, phase }) {
  const jobs = []
  for (let i = 0; i < 3; i++) {
    phase('incident open ' + i)
    const title = 'Queue ' + i + ' ' + label(r)
    const monitor = await write('monitors', 'create', '--name', 'Service ' + i)
    const severity = r.pick(['degraded_performance', 'partial_outage', 'major_outage'])
    const affected = JSON.stringify([{ componentId: monitor.id, componentStatus: severity }])
    const incident = await write(
      'incidents',
      'create',
      '--kind',
      'incident',
      '--title',
      title,
      '--status',
      'investigating',
      '--body',
      'We are checking.',
      '--affected-components',
      affected,
      '--notify',
      'false'
    )
    jobs.push({
      title,
      monitor,
      incident,
      stages: r.pick([['identified', 'monitoring'], ['monitoring'], ['identified'], []]),
    })
  }
  let events = 0
  for (const { incident, title, stages, monitor } of r.shuffle(jobs)) {
    for (const stage of stages) {
      phase('incident ' + stage)
      await write(
        'incidents',
        'update',
        incident.id,
        '--status',
        stage,
        '--body',
        label(r),
        '--notify',
        'false'
      )
      assert.equal(
        (await cli(['incidents', 'get', incident.id])).data.status,
        stage,
        'visible incident status'
      )
    }
    phase('resolution timeline')
    await write('incidents', 'resolve', incident.id, '--body', 'Operational.', '--notify', 'false')
    const [row] = await sql.unsafe(
      'SELECT title,status,resolved_at, started_at FROM status_incidents WHERE id=$1',
      [uuid(incident.id)]
    )
    assert.equal(row.title, title, 'incident title')
    assert.equal(row.status, 'resolved', 'final incident state')
    assert.ok(row.resolved_at >= row.started_at, 'resolution time')
    const history = await sql.unsafe(
      'SELECT status FROM status_incident_updates WHERE incident_id=$1 ORDER BY created_at,id',
      [uuid(incident.id)]
    )
    assert.deepEqual(
      history.map((event) => event.status),
      ['investigating', ...stages, 'resolved'],
      'ordered status updates'
    )
    events += history.length
    await write('monitors', 'delete', monitor.id)
  }
  return { resolved: jobs.length, events }
}
models.incidents = { fixture: 'opstatus', run: incidents }

// runLab uses the synthetic billing responder in billing-server.mjs here.
// Never send a billing command outside this one disposable fixture.
async function billing({ r, cli, file, phase, dir, name }) {
  assert.equal(name, 'cloudpaid', 'local billing fixture')
  const { readFile } = await import('node:fs/promises')
  const recorded = async () =>
    readFile(join(dir, 'simulated-actions'), 'utf8').then((s) =>
      s.trim().split('\n').map(JSON.parse)
    )
  const options = { key: 'billing' }
  const concurrentReview = ['billing', 'upgrade', 'enterprise', '--period', 'annual', '--out']
  let held
  const outcomes = r.shuffle([
    ['', 'updated', 0],
    ['declined', 'declined', 1],
    ['checkout', 'checkout_required', 0],
  ])
  outcomes.push(['disconnect', 'unknown', 12])
  for (const [i, [mode, result, exit]] of outcomes.entries()) {
    phase('billing ' + result)
    await file('mode', mode)
    const review = 'review' + i + '.json'
    const period = r.pick(['monthly', 'annual'])
    const { data } = await cli(
      ['billing', 'upgrade', 'enterprise', '--period', period, '--out', review],
      options
    )
    if (mode === 'disconnect') {
      // A second terminal finished reviewing before this terminal submitted.
      const competing = await cli([...concurrentReview, 'held.json'], options)
      held = competing.data.reviewId
      assert.notEqual(held, data.reviewId)
    }
    const args = ['billing', 'apply', review, '--yes']
    for (let n = 0; n < 2; n++) {
      const response = await cli(args, { ...options, exit })
      assert.ok(
        !JSON.stringify(response).includes('private-'),
        'no raw test checkout or provider text'
      )
      if (exit === 0) {
        assert.equal(response.data.status, result, 'billing outcome')
        assert.equal(response.data.replayed, n === 1, 'receipt replay')
      } else if (exit === 12)
        assert.equal(response.error.retryable, false, 'unknown change requires reconciliation')
    }
    const read = await cli(['billing', 'review', data.reviewId], options)
    assert.equal(read.data.status, result, 'reviewed outcome')
    const actions = await recorded()
    assert.equal(actions.length, i + 1, 'only one provider call for each change')
    assert.deepEqual(
      actions.at(-1),
      { action: 'checkout', planId: 'enterprise', billingPeriod: period },
      'provider action and period'
    )
  }
  // A lost response prevents both new reviews and submission of reviews
  // already issued in the same generation until the outcome is reconciled.
  phase('new review while a previous outcome is unknown')
  await file('mode', '')
  const blocked = await cli([...concurrentReview, 'blocked.json'], {
    ...options,
    exit: 1,
  })
  assert.equal(blocked.error.serverCode, 'BILLING_PENDING')
  await assert.rejects(readFile(join(dir, 'blocked.json')), { code: 'ENOENT' })
  phase('submit an earlier review while an outcome is unknown')
  assert.ok(held)
  for (let i = 0; i < 2; i++) {
    const pending = await cli(['billing', 'apply', 'held.json', '--yes'], {
      ...options,
      exit: 1,
    })
    assert.equal(pending.error.serverCode, 'BILLING_PENDING', 'generation is reserved')
  }
  assert.equal(
    (await cli(['billing', 'review', held], options)).data.status,
    'reviewed',
    'later change stays unsubmitted'
  )
  assert.equal((await recorded()).length, 4, 'no provider call on an unresolved generation')
  return { reviews: 5, attempts: 10, simulatedActions: 4, blocked: 3 }
}
models.billing = { fixture: 'cloudpaid', run: billing }

for (const n of [100, 10000, 100000]) models['read' + n] = benchmark(n)

models.webhooks = {
  fixture: 'integration',
  optIn: true,
  async run(ctx) {
    const httpTests = await webhookIntegration({
      ...ctx,
      api: async (path) => ({ data: await ctx.get(path) }),
      check: async (_, run) => {
        ctx.phase('webhook HTTP suite')
        await run()
      },
    })
    assert.ok(httpTests > 0, 'Expected at least one HTTP test')
    return { httpTests }
  },
}
Object.assign(models, simultaneous, paging, queryCost, {
  incidentreads: incidentReads,
  voting: voteContentionCase,
})
