// Small independent workflows for endpoints that don't appear in the main
// customer journeys, including the supported compatibility routes.
import assert from 'node:assert/strict'
import { uuid } from '../common.mjs'
import { label } from './generate.mjs'

function scenario(fixture, run) {
  return {
    fixture,
    optIn: true,
    async run(ctx) {
      const read = async (...argv) => (await ctx.cli(argv)).data
      return run({ ...ctx, read })
    },
  }
}

async function aliases({ cli, phase, accessMember }) {
  assert.ok(accessMember, 'seeded teammate')
  const path = '/members/' + accessMember
  const api = async (method, url, ...args) =>
    (await cli(['api', method, url, ...args], { key: method === 'get' ? 'admin' : 'fullGranter' }))
      .data
  phase('list and compare old and current names')
  const members = await api('get', '/members')
  assert.ok(
    members.some((m) => m.id === accessMember),
    'member in list'
  )
  assert.deepEqual(
    await api('get', path),
    await api('get', '/principals/' + accessMember),
    'equivalent account'
  )
  phase('change and verify role')
  for (const role of ['admin', 'member']) {
    await api('patch', path, '--data', JSON.stringify({ role }), '--yes')
    assert.equal(
      (await api('get', '/principals/' + accessMember)).role,
      role,
      'role after compatibility update'
    )
  }
  phase('remove teammate')
  await api('delete', path, '--yes')
  assert.ok(!(await api('get', '/members')).some((m) => m.id === accessMember), 'removed from list')
  return { roleChanges: 2, removed: 1 }
}

async function customers({ phase, r, seed, read, write }) {
  const email = 'entry-' + seed + '@example.test'
  const { principalId } = await write('users', 'identify', '--email', email, '--name', 'Example')
  phase('rename customer')
  const name = 'Customer ' + label(r)
  await write('users', 'update', principalId, '--name', name)
  const found = await read('users', 'get', principalId)
  assert.ok(JSON.stringify(found).includes(name), 'updated contact name')
  phase('remove customer')
  await write('users', 'delete', principalId)
  const rows = await read('users', 'list', '--search', email)
  assert.ok(
    !rows.some((row) => row.id === principalId || row.principalId === principalId),
    'no longer listed'
  )
  return { updated: 1, deleted: 1 }
}

async function columns({ phase, r, read, write }) {
  const roadmap = await write('roadmaps', 'create', '--name', 'Roadmap', '--slug', 'roadmap')
  phase('add an independent status and column')
  const status = await write(
    'statuses',
    'create',
    '--name',
    'Testing',
    '--slug',
    'testing_stage',
    '--category',
    'active',
    '--color',
    '#112233'
  )
  const list = () => read('roadmaps', 'columns', roadmap.id)
  const original = await list()
  const title = 'Under review ' + label(r)
  const column = await write(
    'roadmaps',
    'add-column',
    roadmap.id,
    '--data',
    JSON.stringify({
      statusId: status.id,
      name: title,
      color: '#112233',
      icon: null,
      position: original.length,
    })
  )
  assert.ok(
    (await list()).some((c) => c.id === column.id && c.name === title),
    'added column'
  )
  phase('rename and remove')
  await write('roadmaps', 'update-column', roadmap.id, column.id, '--name', 'Reviewed')
  assert.equal((await list()).find((c) => c.id === column.id).name, 'Reviewed', 'updated column')
  await write('roadmaps', 'remove-column', roadmap.id, column.id)
  assert.deepEqual(
    (await list()).map((c) => c.id),
    original.map((c) => c.id),
    'previous order'
  )
  return { added: 1, updated: 1, removed: 1 }
}

async function moderation({ phase, publicId, read, write, sql, r }) {
  phase('seed four independent items')
  const create = async (title) =>
    (await write('posts', 'create', '--board', publicId, '--title', title)).id
  const parent = await create('Existing request')
  const cases = []
  for (const verb of ['approve', 'reject']) {
    cases.push(['post', await create(verb + ' this post'), verb])
    const comment = await write('comments', 'create', parent, '--content', verb + ' this comment')
    cases.push(['comment', comment.id, verb])
  }
  for (const [type, id] of cases) {
    const table = type === 'post' ? 'posts' : 'post_comments'
    await sql.unsafe('UPDATE ' + table + " SET moderation_state='pending' WHERE id=$1::uuid", [
      uuid(id),
    ])
  }
  await sql.unsafe('UPDATE posts SET comment_count=0 WHERE id=$1::uuid', [uuid(parent)])
  const queue = async () => {
    const { posts, comments } = await read('moderation', 'pending')
    return [...posts, ...comments].map((row) => row.id).sort()
  }
  const waiting = new Set(cases.map((a) => a[1]))
  assert.deepEqual(await queue(), [...waiting].sort(), 'pending queue matches fixture')
  for (const [type, id, verb] of r.shuffle(cases)) {
    phase(verb + ' ' + type)
    const flags = verb === 'reject' ? ['--reason', 'Duplicate entry'] : []
    await write('moderation', verb + '-' + type, id, ...flags)
    waiting.delete(id)
    assert.deepEqual(await queue(), [...waiting].sort(), 'only the current item leaves pending')
    const table = type === 'post' ? 'posts' : 'post_comments'
    const [saved] = await sql.unsafe(
      'SELECT moderation_state,deleted_at IS NOT NULL AS removed FROM ' +
        table +
        ' WHERE id=$1::uuid',
      [uuid(id)]
    )
    assert.equal(
      saved?.moderation_state,
      verb === 'approve' ? 'published' : 'pending',
      'persisted moderation result'
    )
    assert.equal(saved.removed, verb === 'reject', 'only rejected items were removed')
  }
  const [post] = await sql.unsafe('SELECT comment_count FROM posts WHERE id=$1::uuid', [
    uuid(parent),
  ])
  assert.equal(post.comment_count, 1, 'only approved comment counted')
  return { approved: 2, rejected: 2 }
}

async function statusAliases({ read, write, phase, r }) {
  for (const name of r.shuffle(['services', 'components'])) {
    phase('legacy ' + name)
    const path = '/status/' + name
    const title = 'Service ' + label(r)
    const created = await write('api', 'post', path, '--data', JSON.stringify({ name: title }))
    const url = path + '/' + created.id
    assert.equal((await read('api', 'get', url)).name, title, 'legacy name')
    await write('api', 'patch', url, '--data', JSON.stringify({ name: 'Revised ' + name }))
    const list = await read('api', 'get', path)
    assert.ok(
      list.some((row) => row.id === created.id && row.name === 'Revised ' + name),
      'visible via alias'
    )
    assert.equal(
      (await read('monitors', 'get', created.id)).name,
      'Revised ' + name,
      'visible as monitor'
    )
  }
  assert.equal((await read('monitors', 'list')).length, 2, 'shared monitor list')
  assert.equal((await read('maintenance', 'list')).length, 0, 'no maintenance windows')
  return { legacyMonitors: 2 }
}

async function apps({ phase, publicId, read, write, seed }) {
  phase('app board selector')
  assert.ok(
    (await read('apps', 'boards')).boards.some((b) => b.id === publicId),
    'available board'
  )
  const title = 'Dahlia layout ' + seed
  phase('post from app')
  const created = await write(
    'apps',
    'create-post',
    '--board',
    publicId,
    '--title',
    title,
    '--content',
    'Dahlia layout improvements'
  )
  assert.equal((await read('posts', 'get', created.id)).title, title, 'created in feedback')
  const search = await read('apps', 'search', '--q', 'Dahlia')
  assert.ok(
    search.posts.some((p) => p.id === created.id),
    'available in app search'
  )
  phase('suggest using the built-in text fallback')
  const matches = await read('apps', 'suggest', '--text', 'Dahlia')
  assert.ok(
    matches.posts.some((p) => p.id === created.id && p.similarity === null),
    'local text results'
  )
  phase('attach and detach a local reference')
  const flags = ['--integration-type', 'zendesk', '--external-id', 'synthetic-' + seed]
  const linked = async () => (await read('apps', 'linked', ...flags)).posts.map((p) => p.id)
  assert.deepEqual(await linked(), [], 'no initial link')
  await write('apps', 'link', '--post-id', created.id, ...flags)
  assert.deepEqual(await linked(), [created.id], 'linked once')
  await write('apps', 'unlink', '--post-id', created.id, ...flags)
  assert.deepEqual(await linked(), [], 'unlinked')
  return { created: 1, linked: 1, unlinked: 1 }
}

async function webhookEdit({ phase, cli, read }) {
  const save = async (args, data) =>
    (await cli(['webhooks', ...args, '--data', '-', '--yes'], { input: JSON.stringify(data) })).data
  const initial = await save(['create'], {
    url: 'https://example.invalid/test',
    events: ['post.created'],
  })
  phase('disable hook without delivery')
  await save(['update', initial.id], { status: 'disabled', events: ['comment.created'] })
  const current = await read('webhooks', 'get', initial.id)
  assert.equal(current.status, 'disabled', 'disabled')
  assert.deepEqual(current.events, ['comment.created'], 'changed events')
  return { updated: 1 }
}

export const lifecycle = {
  aliases: scenario('opgrants', aliases),
  customers: scenario('oppeople', customers),
  columns: scenario('opdocs', columns),
  moderation: scenario('opreviews', moderation),
  statusaliases: scenario('opstatus', statusAliases),
  apps: scenario('opreviews', apps),
  webhookedit: scenario('opdocs', webhookEdit),
}

lifecycle.ratings = scenario(
  'oppublish',
  async ({ write, read, phase, sql, authorId, categoryId }) => {
    const article = await write(
      'articles',
      'create',
      '--title',
      'Help page',
      '--author',
      authorId,
      '--category',
      categoryId,
      '--content',
      'Printed manual.'
    )
    await write('articles', 'publish', article.id)
    const all = await read('articles', 'list')
    assert.ok(
      all.some((a) => a.id === article.id),
      'listed'
    )
    assert.ok(
      (await read('categories', 'list')).some((a) => a.id === categoryId),
      'category listed'
    )
    for (const value of [true, true, false, false, true]) {
      phase('vote ' + value)
      await write('articles', 'rate', article.id, '--helpful', String(value))
      const [row] = await sql.unsafe(
        'SELECT helpful_count,not_helpful_count FROM kb_articles WHERE id=$1::uuid',
        [uuid(article.id)]
      )
      assert.deepEqual(
        [row.helpful_count, row.not_helpful_count],
        value ? [1, 0] : [0, 1],
        'one vote per actor'
      )
      const votes = await sql.unsafe(
        'SELECT helpful FROM kb_article_feedback WHERE article_id=$1::uuid',
        [uuid(article.id)]
      )
      assert.deepEqual(
        votes.map((v) => v.helpful),
        [value],
        'stored feedback'
      )
    }
    return { votes: 5, uniqueVotes: 1 }
  }
)

lifecycle.locales = scenario(
  'oppublish',
  async ({ write, read, phase, sql, authorId, categoryId }) => {
    const article = await write(
      'articles',
      'create',
      '--title',
      'Help page',
      '--author',
      authorId,
      '--category',
      categoryId,
      '--content',
      'Simple steps.'
    )
    await write('articles', 'publish', article.id)
    await write(
      'articles',
      'translate',
      article.id,
      'fr',
      '--title',
      'Étapes',
      '--content',
      'Installez le logiciel.',
      '--status',
      'published'
    )
    // Simulate the persisted result of a translator. No AI provider is involved.
    const versions = () =>
      sql.unsafe(
        "SELECT status,title,pending_title,source_revision,pending_source_revision FROM kb_article_translations WHERE article_id=$1::uuid AND locale='fr'",
        [uuid(article.id)]
      )
    let live = 'Étapes'
    for (const [i, verb] of ['discard', 'publish', 'discard'].entries()) {
      const proposed = 'Révision ' + i
      phase('stage ' + verb)
      const prepared = await sql.unsafe(
        "UPDATE kb_article_translations SET pending_title=$2,pending_content=content,pending_content_json=content_json,pending_source_revision=source_revision,pending_source_text=source_text,pending_at=now() WHERE article_id=$1::uuid AND locale='fr' AND status='published' RETURNING title",
        [uuid(article.id), proposed]
      )
      assert.equal(prepared[0]?.title, live, 'visible version while waiting')
      phase(verb + ' proposed translation')
      const result = await write('articles', verb + '-translation', article.id, 'fr')
      if (verb === 'publish') live = proposed
      assert.equal(result.title, live, 'review response title')
      const [row] = await versions()
      assert.equal(row.pending_title, null, 'review consumed')
      assert.equal(row.status, 'published', 'public status preserved')
      assert.equal(row.title, live, 'expected published title')
      assert.equal(
        (await read('articles', 'translations', article.id)).find((t) => t.locale === 'fr')?.title,
        live,
        'current localized version'
      )
    }
    return { decisions: 3, published: 1, discarded: 2 }
  }
)

lifecycle.releasecopy = scenario('oppublish', async ({ write, read, phase }) => {
  const release = await write(
    'changelog',
    'create',
    '--title',
    'Demo entry',
    '--content',
    'Descriptions.'
  )
  const { id } = release
  await write(
    'changelog',
    'translate',
    id,
    'fr',
    '--title',
    'Notes',
    '--content',
    'Un ajout.',
    '--status',
    'draft'
  )
  const localized = () => read('changelog', 'translation', id, 'fr')
  const first = await localized()
  assert.equal(first.title, 'Notes', 'translation title')
  assert.equal(first.needsUpdate, false, 'translation starts current')
  phase('change source')
  await write('changelog', 'update', id, '--title', 'New change')
  assert.equal((await localized()).needsUpdate, true, 'source edit marks language outdated')
  phase('mark checked')
  await write('changelog', 'mark-current', id, 'fr')
  const last = await localized()
  assert.equal(last.needsUpdate, false, 'language current')
  assert.equal(last.status, 'draft', 'review preserves draft')
  assert.equal(last.content, first.content, 'text preserved')
  return { sourceChanges: 1, checked: 1 }
})

lifecycle.monitorfiles = scenario('opstatus', async ({ write, read, phase }) => {
  const list = () => read('monitors', 'list')
  const load = async (format, content, dryRun = false) =>
    write(
      'monitors',
      'import',
      '--format',
      format,
      '--content',
      content,
      '--validate-only',
      String(dryRun)
    )
  const names = []
  for (const [format, content] of [
    ['csv', 'name,type\n"Manual, one",manual\n"Manual, two",manual\n'],
    [
      'json',
      JSON.stringify([
        { name: '監視', type: 'manual' },
        { name: 'Vérification', type: 'manual' },
      ]),
    ],
  ]) {
    phase('preview ' + format + ' monitors')
    const preview = await load(format, content, true)
    assert.deepEqual(preview.errors, [], 'no validation errors')
    assert.equal(preview.created, 0, 'validation writes nothing')
    assert.equal((await list()).length, names.length, 'preview leaves store unchanged')
    phase('import ' + format + ' monitors')
    const actual = await load(format, content)
    names.push(...(format === 'csv' ? ['Manual, one', 'Manual, two'] : ['監視', 'Vérification']))
    assert.equal(actual.created, 2, 'two monitors created')
    assert.deepEqual(
      (await list()).map((m) => m.name).sort(),
      [...names].sort(),
      'names as supplied'
    )
  }
  return { imported: 4, previews: 2 }
})

lifecycle.monitorlinks = scenario('opstatus', async ({ write, read, phase }) => {
  for (const [checkType, verb, extra] of [
    ['heartbeat', 'rotate-ping', {}],
    [
      'inbound',
      'rotate-webhook',
      { inbound: { statePath: 'state', downValues: ['down'], upValues: ['up'] } },
    ],
  ]) {
    phase('create ' + checkType)
    const m = await write(
      'monitors',
      'create',
      '--data',
      JSON.stringify({ name: 'Synthetic ' + checkType, checkType, ...extra })
    )
    phase(verb)
    await write('monitors', verb, m.id)
    assert.equal(
      (await read('monitors', 'get', m.id)).checkType,
      checkType,
      'monitor kind preserved'
    )
  }
  return { localRotations: 2 }
})

lifecycle.mailprefs = scenario('opsettings', async ({ cli, phase, r }) => {
  const request = async (...args) => (await cli(['email', ...args], { key: 'settingsOnly' })).data
  const available = await request('switches')
  const changeable = available.filter((row) => row.canChange)
  assert.ok(changeable.length, 'editable preferences for this workspace')
  const chosen = r.pick(changeable)
  phase('change and restore email preference')
  for (const on of [!chosen.on, chosen.on]) {
    await request('switch', chosen.id, '--on', String(on), '--yes')
    const next = await request('switches')
    assert.equal(next.find((item) => item.id === chosen.id).on, on, 'preference persisted')
    assert.deepEqual(
      next.filter((row) => row.id !== chosen.id),
      available.filter((row) => row.id !== chosen.id),
      'unrelated preferences'
    )
  }
  phase('personalize the footer')
  const body = 'Support team ' + label(r)
  await request('set-footer', '--footer', body, '--yes')
  assert.ok(JSON.stringify(await request('footer')).includes(body), 'footer persisted')
  return { switches: available.length, editable: changeable.length, changes: 3 }
})

async function textPdf(text) {
  const pdf = await import('mupdf')
  const doc = new pdf.PDFDocument()
  try {
    const font = doc.addSimpleFont(new pdf.Font('Helvetica'))
    const resources = doc.addObject({ Font: { F1: font } })
    doc.insertPage(
      -1,
      doc.addPage([0, 0, 612, 792], 0, resources, 'BT /F1 12 Tf 72 720 Td (' + text + ') Tj ET')
    )
    return Buffer.from(doc.saveToBuffer('compress').asUint8Array())
  } finally {
    doc.destroy()
  }
}

lifecycle.upload = scenario(
  'opassets',
  async ({ phase, file, write, sql, seed, stored, denyUpload, cli }) => {
    phase('generate a local pdf')
    const bytes = await textPdf('Guide ' + seed)
    await file('guide.pdf', bytes)
    phase('unavailable object store')
    denyUpload(true)
    try {
      const failed = await cli(['files', 'upload', '--file', 'guide.pdf', '--yes'], { exit: 12 })
      assert.equal(
        failed.error.serverCode,
        'INTERNAL_ERROR',
        'storage failure has server error code'
      )
      assert.equal(failed.error.code, 'outcome_unknown', 'uncertain write is explicit')
    } finally {
      denyUpload(false)
    }
    const [{ n }] = await sql.unsafe('SELECT count(*)::int AS n FROM files')
    assert.equal(n, 0, 'failed storage creates no record')
    phase('upload to local object store')
    const uploaded = await write('files', 'upload', '--file', 'guide.pdf')
    assert.equal(uploaded.size, bytes.length, 'file size')
    assert.equal(uploaded.contentType, 'application/pdf', 'recognized pdf')
    assert.ok(uploaded.fileId, 'file receipt')
    assert.ok(Date.parse(uploaded.expiresAt) > Date.now(), 'unattached file expiry')
    const [row] = await sql.unsafe('SELECT storage_key FROM files WHERE id=$1::uuid', [
      uuid(uploaded.fileId),
    ])
    assert.deepEqual(stored(row.storage_key), bytes, 'stored PDF identical')
    return { uploadedBytes: bytes.length, storageFailures: 1 }
  }
)

lifecycle.documents = scenario(
  'opassets',
  async ({ phase, file, write, read, seed, stored, sql }) => {
    phase('upload an assistant document')
    const first = await textPdf('Local onboarding handbook ' + seed)
    const second = await textPdf('Updated local handbook ' + seed + ' with more steps')
    await file('handbook.pdf', first)
    const created = await write(
      'documents',
      'create',
      '--file',
      'handbook.pdf',
      '--title',
      'Local handbook'
    )
    const id = created.id
    assert.ok(id, 'document identifier')
    const current = () => read('documents', 'get', id)
    const uploaded = async () => {
      const [row] = await sql.unsafe(
        'SELECT coalesce(pending_storage_key,storage_key) AS key FROM assistant_documents WHERE id=$1::uuid',
        [uuid(id)]
      )
      return stored(row.key)
    }
    assert.deepEqual(await uploaded(), first, 'initial file in storage')
    assert.equal((await current()).title, 'Local handbook', 'uploaded title')
    phase('rename and replace')
    await write('documents', 'update', id, '--title', 'Revised')
    assert.equal((await current()).title, 'Revised', 'new title')
    await file('replacement.pdf', second)
    await write('documents', 'replace', id, '--file', 'replacement.pdf')
    assert.equal((await current()).id, id, 'replace keeps identity')
    assert.deepEqual(await uploaded(), second, 'replacement bytes in storage')
    phase('remove from knowledge')
    await write('documents', 'delete', id)
    assert.ok(!(await read('documents', 'list')).some((row) => row.id === id), 'removed document')
    return { created: 1, replaced: 1, deleted: 1 }
  }
)

async function syntheticDowntime({ write, read, sql }, recovered) {
  const m = await write(
    'monitors',
    'create',
    '--data',
    JSON.stringify({
      name: 'Local incidents',
      checkType: 'inbound',
      inbound: { statePath: 'state', downValues: ['down'], upValues: ['up'] },
    })
  )
  const id = uuid(m.id)
  // A fresh alert is a complete local check. There is no outbound monitor URL.
  await sql.unsafe(
    "UPDATE status_components SET first_up_at=now()-interval '2 days' WHERE id=$1::uuid",
    [id]
  )
  await sql.unsafe(
    'UPDATE status_monitor_state SET state=$2,last_alert_verdict=$2,last_alert_at=now() WHERE component_id=$1::uuid',
    [id, recovered ? 'up' : 'down']
  )
  await sql.unsafe(
    'INSERT INTO status_monitor_downtimes(id,component_id,started_at,confirmed_at,post_at,ended_at,end_reason,confirming_sources,config_revision) ' +
      "SELECT gen_random_uuid(),id,now()-interval '15 minutes',now()-interval '13 minutes',now()+interval '8 minutes'," +
      "CASE WHEN $2::boolean THEN now()-interval '1 minute' END, CASE WHEN $2::boolean THEN 'recovered' END,'[\"inbound\"]'::jsonb,config_revision FROM status_components WHERE id=$1::uuid",
    [id, recovered]
  )
  const visible = async () => (await read('monitors', 'downtimes', m.id))[0]
  const item = await visible()
  assert.equal(item.state, 'not_posted', 'initial incident state')
  return { id: item.id, visible }
}
lifecycle.outage = scenario('oplinks', async (ctx) => {
  const { id, visible } = await syntheticDowntime(ctx, false)
  const { phase, write, sql } = ctx
  const until = new Date(Date.now() + 25 * 60000).toISOString()
  phase('reschedule incident')
  await write('downtimes', 'snooze', id, '--until', until)
  assert.equal((await visible()).snoozedUntil, until, 'deferred publication')
  phase('dismiss and restore')
  await write('downtimes', 'dismiss', id)
  assert.equal((await visible()).state, 'dismissed', 'dismissed incident')
  await write('downtimes', 'restore', id)
  assert.equal((await visible()).state, 'not_posted', 'restored incident')
  phase('respect snooze after restore')
  const held = await ctx.cli(['downtimes', 'post', id, '--notify', 'false', '--yes'], { exit: 1 })
  assert.equal(held.error.serverCode, 'BLOCKED', 'human snooze wins')
  assert.equal((await visible()).state, 'not_posted', 'held back until the agreed time')
  phase('advance past the scheduled time and confirm the alert')
  await sql.unsafe(
    "UPDATE status_monitor_downtimes SET snoozed_until=now()-interval '1 minute',post_at=now()-interval '1 minute' WHERE id=$1::uuid",
    [uuid(id)]
  )
  await sql.unsafe(
    "UPDATE status_monitor_state SET last_alert_at=now() WHERE last_alert_verdict='down'"
  )
  await sql.unsafe(
    "INSERT INTO status_ingest_liveness(role,alive_at,alive_since) VALUES ('web',now(),now()) ON CONFLICT(role) DO UPDATE SET alive_at=now()"
  )
  await write('downtimes', 'post', id, '--notify', 'false')
  const result = await visible()
  assert.equal(result.state, 'posted', 'incident posted')
  assert.ok(result.incidentId, 'incident created')
  return { snoozed: 1, dismissed: 1, restored: 1, posted: 1 }
})

lifecycle.history = scenario('oplinks', async (ctx) => {
  const { id, visible } = await syntheticDowntime(ctx, true)
  const { phase, write, read, cli } = ctx
  phase('retry completed incident with no conversations')
  const retry = await cli(['downtimes', 'retry-replies', id, '--yes'], { key: 'links' })
  assert.equal(retry.data.queued, 0, 'no recipients')
  phase('post a resolved incident')
  await write('downtimes', 'past-incident', id, '--notify', 'false')
  const row = await visible()
  assert.equal(row.state, 'posted', 'incident recorded')
  assert.equal(
    (await read('incidents', 'get', row.incidentId)).status,
    'resolved',
    'archived as resolved'
  )
  return { resolved: 1, queued: 0 }
})

// The UI and automation clients both need a usable, non-retryable refusal.
lifecycle.boardcap = scenario('oplimits', async ({ cli, sql, phase }) => {
  const count = async () =>
    Number((await sql`select count(*) from boards where deleted_at is null`)[0].count)
  const before = await count()
  assert.ok(before > 1, 'workspace already exceeds its allowance')
  phase('attempt to create a board over the current limit')
  const { error } = await cli(
    ['boards', 'create', '--name', 'Over capacity', '--slug', 'over-capacity', '--yes'],
    { exit: 1 }
  )
  assert.equal(error.code, 'tier_limit_exceeded')
  assert.equal(error.limit, 'maxBoards')
  assert.equal(error.current, before)
  assert.equal(error.max, 1)
  assert.equal(error.retryable, false)
  assert.match(error.message, /board limit of 1/)
  assert.match(error.hint, /quackback billing usage/)
  assert.match(error.hint, /billing administrator/)
  assert.equal(await count(), before, 'no board was created')
  phase('check the board count with a billing reader')
  const { data } = await cli(['billing', 'usage'], { key: 'readBilling' })
  const board = data.find((row) => row.key === 'maxBoards')
  assert.ok(board, 'billing usage includes the board limit')
  assert.equal(board.used, error.current, 'used boards match the refusal')
  assert.equal(board.limit, error.max, 'board allowance matches the refusal')
  return { existing: before, allowance: error.max, refused: 1 }
})

lifecycle.planlimits = scenario(
  'oplimits',
  async ({ cli, publicId, signedId, authorId, phase, r }) => {
    const show = async (area, key, resource) =>
      (await cli([area, 'limits'], { key })).data.choices.find((c) => c.key === resource)
    const billing = (resource) => show('billing', 'billing', resource)
    const workspace = (resource) => show('workspace', 'caps', resource)
    phase('seat manager changes seats')
    const seats = await workspace('seats')
    const picked = r.pick(seats.candidates.filter((row) => !seats.selectedIds.includes(row.id))).id
    await cli(
      ['workspace', 'keep-seats', '--members', picked, '--revision', seats.revision, '--yes'],
      { key: 'seats' }
    )
    for (const read of [billing, workspace]) {
      const next = await read('seats')
      assert.deepEqual(next.selectedIds, [authorId, picked], 'both views show reserved seats')
    }
    phase('administrator selects a board')
    const board = await billing('board')
    const choice = board.selectedIds.includes(publicId) ? signedId : publicId
    await cli(
      ['workspace', 'keep-board', '--board', choice, '--revision', board.revision, '--yes'],
      { key: 'caps' }
    )
    for (const read of [billing, workspace])
      assert.deepEqual((await read('board')).selectedIds, [choice], 'board selection agrees')
    return { limits: 2, views: 2 }
  }
)

lifecycle.page = scenario('siteexamplelocal', async ({ phase, read, write, file }) => {
  const url = 'https://docs.example.org/docs/synthetic'
  const article =
    '<h1>Install the tool</h1><p>Choose the local mode and select a folder for project files.</p><p>Start a new project, enter its name and save it. The folder now contains the configuration and initial documents.</p>'
  await file('saved-path.txt', '/docs/synthetic')
  await file(
    'saved-page.html',
    '<html lang="en"><head><title>Local guide</title></head><body><main><article>' +
      article +
      '</article></main></body></html>'
  )
  phase('add the single page from the offline site transport')
  const added = await write('websites', 'add', '--url', url, '--crawl', 'false')
  assert.ok(added.websiteId, 'website saved')
  const records = await read('websites', 'list')
  assert.ok(JSON.stringify(records).includes(added.websiteId), 'source discoverable')
  await write('websites', 'delete', added.websiteId)
  assert.ok(
    !JSON.stringify(await read('websites', 'list')).includes(added.websiteId),
    'source removed'
  )
  return { added: 1, removed: 1 }
})

lifecycle.maildomains = scenario('oplimits', async ({ phase, cli, sql }) => {
  const key = 'caps'
  const choices = async () => (await cli(['workspace', 'limits'], { key })).data.choices
  const domains = (await choices()).find((c) => c.key === 'sendingDomains')
  const id = domains.candidates.find((c) => !domains.selectedIds.includes(c.id)).id
  const before = await sql.unsafe('SELECT domain FROM email_sending_domains WHERE id=$1::uuid', [
    uuid(id),
  ])
  assert.match(before[0].domain, /\.example\.test$/)
  phase('read the most recent domain result inside the verification cooldown')
  // The domain is already verified. This exercises the cached-result path only.
  await sql.unsafe(
    "UPDATE email_sending_domains SET last_checked_at=now(),auto_check_until=now()+interval '1 day' WHERE id=$1::uuid",
    [uuid(id)]
  )
  const current = await cli(['email', 'verify-domain', id, '--yes'], { key })
  assert.ok(JSON.stringify(current.data).includes(id), 'verified domain returned')
  phase('remove unused sending domain')
  await cli(['email', 'remove-domain', id, '--yes'], { key })
  const [{ n }] = await sql.unsafe(
    'SELECT count(*)::int AS n FROM email_sending_domains WHERE id=$1::uuid',
    [uuid(id)]
  )
  assert.equal(n, 0, 'removed from the tenant configuration')
  return { recentVerifications: 1, removed: 1 }
})

const simulated = (fixture, run) => ({ ...scenario(fixture, run), withModel: true })

lifecycle.attributes = simulated('opfields', async ({ model, cli, phase }) => {
  const request = async (action, data) =>
    (
      await cli(['conversation-attributes', action, '--data', '-', '--yes'], {
        input: JSON.stringify(data),
      })
    ).data
  const label = 'Topic'
  const optionLabels = ['Bug', 'Billing']
  const answer = {
    attributeDescription: 'The type of request',
    options: optionLabels.map((name, i) => ({ label: name, description: 'Class ' + i })),
  }
  phase('describe draft attribute')
  model.expect('Billing', { ...answer, options: answer.options.toReversed() })
  const suggested = await request('draft', { label, optionLabels })
  model.verify(1)
  assert.deepEqual(suggested, answer, 'options returned in requested order')
  phase('preview a classification')
  const sampleMessage = 'The button is missing'
  const definition = { key: 'topic', label, options: answer.options }
  const result = { key: 'topic', optionId: 'preview_opt_0', reasoning: 'Missing control' }
  model.expect(sampleMessage, { results: [result] })
  const response = await request('preview', { definition, sampleMessage })
  model.verify(2)
  assert.equal(response.optionLabel, 'Bug', 'label associated with preview option')
  assert.equal(response.reasoning, result.reasoning, 'reasoning shown')
  phase('unknown class returns no suggestion')
  model.expect(sampleMessage, { results: [] })
  const empty = await request('preview', { definition, sampleMessage })
  model.verify(3)
  assert.equal(empty.optionLabel, null, 'no invented classification')
  return { modelCalls: 3, validSuggestions: 1, noSuggestion: 1 }
})

lifecycle.greetings = simulated('oppublish', async ({ model, cli, phase }) => {
  const drafts = [
    ['help', 'homepageTitle', 'Getting started', 'Bien démarrer'],
    ['messenger', 'welcomeMessage', 'Hi {{first_name}}', 'Bonjour {{first_name}}'],
  ]
  let calls = 0
  for (const [area, key, original, translation] of drafts) {
    phase('translate ' + area + ' settings')
    const draft = (exit = 0) =>
      cli(
        [
          'languages',
          'draft-' + area,
          '--language',
          'fr',
          '--texts',
          JSON.stringify({ [key]: original }),
          '--yes',
        ],
        { exit }
      )
    model.expect(original, { [key]: translation })
    const { data: result } = await draft()
    model.verify(++calls)
    assert.deepEqual(
      result,
      { kind: 'draft', texts: { [key]: translation } },
      'translated ' + area + ' settings'
    )
    if (area === 'messenger') {
      phase('missing placeholder')
      model.expect(original, { [key]: 'Bonjour' })
      const incomplete = await draft(11)
      model.verify(++calls)
      assert.equal(incomplete.error.code, 'translation_unavailable', 'reject missing placeholder')
    }
  }
  return { modelCalls: calls, drafts: 2, missingPlaceholders: 1 }
})

lifecycle.articleai = simulated(
  'oppublish',
  async ({ model, write, read, phase, authorId, categoryId, sql }) => {
    const article = await write(
      'articles',
      'create',
      '--title',
      'Help page',
      '--author',
      authorId,
      '--category',
      categoryId,
      '--content',
      'Simple steps.'
    )
    await write('articles', 'publish', article.id)
    const draft = () => write('articles', 'draft-translation', article.id, 'fr')
    const translation = () =>
      sql.unsafe(
        "SELECT title,status,pending_title FROM kb_article_translations WHERE article_id=$1::uuid AND locale='fr'",
        [uuid(article.id)]
      )
    phase('generate reviewable translation')
    const answer = {
      title: 'Étapes',
      description: 'Pour commencer.',
      content: 'Installez le logiciel.',
    }
    model.expect('Simple steps', answer)
    const first = await draft()
    model.verify(1)
    assert.equal(first.kind, 'draft', 'created translation')
    const [row] = await translation()
    assert.equal(row.status, 'draft', 'never auto-publish')
    assert.equal(row.title, answer.title, 'saved translation')
    assert.equal(row.pending_title, null, 'no pending edits yet')
    const versions = await read('articles', 'translations', article.id)
    assert.equal(
      versions.find((t) => t.locale === 'fr')?.title,
      answer.title,
      'translation in list'
    )
    return { modelCalls: 1, drafts: 1 }
  }
)

lifecycle.releaseai = simulated('oppublish', async ({ model, read, write, phase }) => {
  const { id } = await write(
    'changelog',
    'create',
    '--title',
    'New feature',
    '--content',
    'Faster loading.'
  )
  const answer = { title: 'Plus rapide', content: 'Chargement accéléré.' }
  phase('create a private draft for a release')
  const draft = () => write('changelog', 'draft-translation', id, 'fr')
  model.expect('Faster loading', answer)
  const first = await draft()
  model.verify(1)
  assert.equal(first.kind, 'draft', 'created translation')
  assert.equal(first.translation.title, answer.title, 'created title')
  assert.equal(first.translation.status, 'draft', 'never auto-publish')
  phase('keep existing translation')
  assert.equal((await draft()).kind, 'exists', 'idempotent draft')
  model.verify(1)
  const translation = await read('changelog', 'translation', id, 'fr')
  assert.equal(translation.title, answer.title, 'saved translation')
  assert.equal(translation.status, 'draft', 'remains private')
  assert.ok(translation.content.includes(answer.content), 'saved translation text')
  return { modelCalls: 1, drafts: 1, repeat: 1 }
})

lifecycle.provider = scenario('opverified', async ({ cli, sql, phase, boardId }) => {
  const invoke = async (...args) => (await cli(args, { key: 'fullManager' })).data
  const rows = await invoke('integrations', 'list')
  const github = rows.find((i) => i.provider === 'github').id
  const discord = rows.find((i) => i.provider === 'discord').id
  phase('verify the external reference without a write')
  const [item] = await sql.unsafe(
    "SELECT id FROM integration_sync_operations WHERE state='uncertain'"
  )
  const status = () => invoke('integration-sync', 'inspect', item.id)
  const original = await status()
  const issue = await invoke(
    'integration-sync',
    'verify',
    item.id,
    '--reference',
    'org/repo#23',
    '--yes'
  )
  assert.equal(issue.title, 'Example issue', 'provider item')
  assert.equal(issue.externalDisplayId, 'org/repo#23', 'matching issue')
  assert.ok(!Object.hasOwn(issue, 'externalUrl'), 'third party links omitted')
  assert.deepEqual(await status(), original, 'verification leaves sync state unchanged')
  phase('switch repository')
  const get = (id) => invoke('integrations', 'get', id)
  const repo = await get(github)
  const changed = await invoke(
    'integrations',
    'set-destination',
    github,
    '--revision',
    repo.revision,
    '--kind',
    'repo',
    '--destination',
    'org/support',
    '--yes'
  )
  assert.notEqual(changed.revision, repo.revision, 'new repository revision')
  const [config] = await sql.unsafe(
    "SELECT config->>'channelId' AS destination FROM integrations WHERE integration_type='github'"
  )
  assert.equal(config.destination, 'org/support', 'saved repository')
  phase('select only a writable channel')
  const available = await invoke('integrations', 'destinations', discord, '--kind', 'channel')
  assert.deepEqual(
    available.map((c) => c.id),
    ['2020'],
    'writable text channels'
  )
  const chat = await get(discord)
  const events = JSON.stringify([{ eventType: 'post.created', enabled: true }])
  const saved = await invoke(
    'integrations',
    'set-channel',
    discord,
    '--channel',
    '2020',
    '--boards',
    JSON.stringify([boardId]),
    '--events',
    events,
    '--revision',
    chat.revision,
    '--yes'
  )
  assert.notEqual(saved.revision, chat.revision, 'new chat revision')
  assert.ok(
    (await get(discord)).mappings.some(
      (m) => m.channelId === '2020' && m.eventType === 'post.created' && m.enabled
    ),
    'saved mapping'
  )
  await invoke(
    'integrations',
    'remove-channel',
    discord,
    '--revision',
    saved.revision,
    '--channel',
    '2020',
    '--yes'
  )
  assert.equal((await get(discord)).mappings.length, 0, 'mapping removed')
  return { verifiedReferences: 1, changedDestinations: 1, savedChannels: 1, removedChannels: 1 }
})

const serviceScenario = (fixture, run) => ({ ...scenario(fixture, run), withServices: true })
lifecycle.section = serviceScenario('opdomains', async ({ cli, sql, phase }) => {
  const run = async (...args) => (await cli(['domains', ...args], { key: 'hostManager' })).data
  const change = (...args) => run(...args, '--yes')
  const parent = 'preview.example.com',
    hostname = 'help.' + parent
  await change('add', '--name', parent)
  await sql.unsafe("UPDATE domains SET verified_at=now(),status='verified' WHERE name=$1", [parent])
  await change('add', '--name', hostname)
  await change('set-section', '--section', 'help', '--hostname', hostname)
  phase('verify help section with synthetic DNS and health replies')
  const proof = await change('verify-section', '--section', 'help')
  assert.equal(proof.verified, true, 'valid hostname verified')
  assert.equal(proof.status.dnsResolved, true, 'address resolved')
  assert.equal(proof.status.instanceReachable, true, 'answered health check')
  const {
    sectionDomains: { help },
  } = await run('sections')
  assert.equal(help.hostname, hostname, 'assigned to section')
  assert.ok(help.verifiedAt, 'saved verification')
  await change('set-section', '--section', 'help', '--hostname', 'null')
  await change('remove', '--name', hostname)
  await change('remove', '--name', parent)
  assert.deepEqual(await run('list'), [], 'removed domains')
  return { verified: 1, removed: 2 }
})

lifecycle.catalog = serviceScenario('opconnectors', async ({ cli, phase }) => {
  const invoke = (args, input = '') =>
    cli(['connectors', ...args, '--yes'], { key: 'authorized', input })
  const create = (name, authMode) =>
    invoke(
      ['create', '--data', '-'],
      JSON.stringify({
        name,
        url: 'https://manual.example.test/mcp',
        authMode,
        assignments: { agent: true, copilot: false },
      })
    )
  phase('connect and read initial tool list')
  const first = await create('Guide tools', 'none')
  assert.equal(first.data.status, 'connected', 'initial connection')
  assert.deepEqual(
    first.data.tools.map((t) => t.name),
    ['lookup'],
    'initial tools'
  )
  phase('refresh after remote changes')
  const changed = await invoke(['refresh', first.data.id])
  assert.equal(changed.data.status, 'connected', 'connector health')
  assert.deepEqual(
    changed.data.tools.map((t) => t.name).sort(),
    ['lookup', 'topics'],
    'expanded tools'
  )
  await invoke(['delete', first.data.id])
  return { initialTools: 1, refreshedTools: 2 }
})

lifecycle.consent = serviceScenario('opconnectors', async ({ cli, phase }) => {
  const invoke = (args, input = '') =>
    cli(['connectors', ...args, '--yes'], { key: 'authorized', input })
  phase('create pending connector')
  const input = {
    name: 'A guide',
    url: 'https://manual.example.test/mcp',
    authMode: 'oauth',
    assignments: { agent: true, copilot: false },
  }
  const pending = await invoke(['create', '--data', '-'], JSON.stringify(input))
  assert.equal(pending.meta.complete, false, 'pending consent')
  assert.equal(pending.data.authorizationRequired, true, 'requires browser handoff')
  assert.ok(pending.meta.next.includes(pending.data.id), 'resumable')
  phase('prepare handoff without opening it')
  const result = await invoke(['authorize', pending.data.id])
  assert.equal(result.data.id, pending.data.id, 'connector assigned')
  assert.equal(result.data.expiresInSeconds, 600, 'handoff lifetime')
  assert.doesNotMatch(
    JSON.stringify(result),
    /manual\.example\.test\/consent|code_challenge/,
    'private URL omitted'
  )
  await invoke(['delete', pending.data.id])
  return { created: 1, handoffs: 1 }
})
