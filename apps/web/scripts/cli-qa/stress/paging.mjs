// Check every cursor collection against rows created independently in the
// disposable database. Test a full sweep and a deliberately stopped one.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { uuid } from '../common.mjs'

const manifest = JSON.parse(
  readFileSync(new URL('../../../../../packages/cli/src/api/manifest.json', import.meta.url))
)
const ticketMessages = '/tickets/{ticketId}/messages'

function collection(path, rows, options = {}) {
  return { path, rows, ...options }
}

function setup(ctx) {
  const { sql, catalogIds: ids, r, seed } = ctx
  const count = [37, 63, 102, 137][(seed - 1) % 4]
  // The timestamp is intentionally not unique, including at SQL precision.
  const instant =
    "timestamptz '2025-05-03 10:01:00+00' + ((i*17)%" +
    r.pick([1, 3, 11]) +
    ") * interval '1 microsecond'"
  const key = (name) => {
    const value = uuid(ids[name])
    assert.match(value, /^[0-9a-f]{32}$/)
    return "'" + value + "'::uuid"
  }
  // Table, column and expression strings below are fixed test SQL.
  async function insert(table, columns, values, n = count, returns = 'id') {
    ctx.phase('seed ' + table)
    const query =
      'INSERT INTO ' +
      table +
      ' (' +
      columns +
      ') SELECT ' +
      values +
      ' FROM generate_series(1,$1::int) i RETURNING ' +
      returns +
      ' AS row_id'
    const result = await sql.unsafe(query, [n])
    assert.equal(result.length, n, 'seed count ' + table)
    return result.map(({ row_id }) => row_id.replaceAll('-', ''))
  }
  const people = async () => {
    await insert(
      '"user"',
      'id,name,email,email_verified,created_at',
      "gen_random_uuid(),'Reader '||i,'collection'||i||'@example.test',true," + instant
    )
    return insert(
      'principal',
      'id,user_id,role,type,display_name,created_at',
      "gen_random_uuid(),(SELECT id FROM \"user\" WHERE email='collection'||i||'@example.test'),'user','user','Reader '||i," +
        instant
    )
  }
  const reader =
    "(SELECT p.id FROM principal p JOIN \"user\" u ON p.user_id=u.id WHERE u.email='collection'||i||'@example.test')"
  return { count, key, instant, insert, people, reader, ids, sql }
}

async function pagePeople({ insert, people, reader, key, instant }) {
  const users = await people()
  const members = await insert(
    'user_segments',
    'principal_id,segment_id,added_at',
    reader + ",(SELECT id FROM segments WHERE slug='sample')," + instant,
    undefined,
    'principal_id'
  )
  const companies = await insert(
    'companies',
    'id,name,created_at,updated_at',
    "gen_random_uuid(),'Example company '||i," + instant + ',' + instant
  )
  const voters = await insert(
    'post_votes',
    'id,post_id,principal_id,created_at',
    'gen_random_uuid(),' + key('postId') + ',' + reader + ',' + instant,
    undefined,
    'principal_id'
  )
  const guests = await insert(
    'invitation',
    'id,kind,email,role,status,expires_at,inviter_id,created_at',
    "gen_random_uuid(),'portal','guest'||i||'@example.test','user','pending',now()+interval '1 day',(SELECT user_id FROM principal WHERE id=" +
      key('principalId') +
      '),' +
      instant
  )
  return [
    collection('/users', users, { idField: 'principalId' }),
    collection('/companies', companies),
    collection('/segments/{slug}/members', members),
    collection('/posts/{postId}/voters', voters, { idField: 'principalId' }),
    collection('/portal/invitations', guests),
  ]
}

async function pageContent({ insert, key, instant }) {
  const owner = key('principalId')
  const posts = await insert(
    'posts',
    'id,board_id,status_id,title,content,principal_id,created_at,updated_at',
    "gen_random_uuid(),(SELECT board_id FROM posts LIMIT 1),(SELECT id FROM post_statuses WHERE slug='open'),'Collection post '||i,'Details'," +
      owner +
      ',' +
      instant +
      ',' +
      instant
  )
  const suggestions = await insert(
    'post_merge_suggestions',
    'id,source_post_id,target_post_id,status,vector_score,fts_score,hybrid_score,llm_confidence,created_at',
    "gen_random_uuid(),(SELECT id FROM posts WHERE title='Collection post '||i)," +
      key('postId') +
      ",'pending',0.7,0.5,0.6,0.9," +
      instant
  )
  const articles = await insert(
    'kb_articles',
    'id,category_id,slug,title,content,principal_id,url_id,created_at,updated_at',
    "gen_random_uuid(),(SELECT id FROM kb_categories LIMIT 1),'entry-'||i,'Entry '||i,'Draft'," +
      owner +
      ',50000+i,' +
      instant +
      ',' +
      instant
  )
  const releases = await insert(
    'changelog_entries',
    'id,principal_id,title,content,locale,published_at,created_at,updated_at',
    'gen_random_uuid(),' +
      owner +
      ",'Changes '||i,'Details','en'," +
      instant +
      ',' +
      instant +
      ',' +
      instant
  )
  const history = await insert(
    'import_runs',
    'id,source,file_name,initiated_by_principal_id,status,created_at,finished_at',
    "gen_random_uuid(),'csv','file-'||i||'.csv'," +
      owner +
      ",'completed'," +
      instant +
      ',' +
      instant
  )
  return [
    collection('/posts', posts),
    collection('/suggestions', suggestions),
    collection('/help-center/articles', articles, { query: { status: 'draft' } }),
    collection('/changelog', releases),
    collection('/imports/runs', history, { query: { view: 'workspace' } }),
  ]
}

async function pageSupport({ insert, key, instant, count }) {
  const person = key('customerId')
  const conversations = await insert(
    'conversations',
    'id,visitor_principal_id,subject,channel,last_message_at,created_at,updated_at',
    'gen_random_uuid(),' +
      person +
      ",'Subject '||i,'messenger'," +
      instant +
      ',' +
      instant +
      ',' +
      instant
  )
  const tickets = await insert(
    'tickets',
    'id,title,requester_principal_id,ticket_type_id,status_id,created_at,updated_at',
    "gen_random_uuid(),'Ticket '||i," +
      person +
      ',' +
      key('ticketTypeId') +
      ",(SELECT id FROM ticket_statuses WHERE slug='new')," +
      instant +
      ',' +
      instant
  )
  const messages = async (column, id, n) =>
    insert(
      'conversation_messages',
      'id,' + column + ',sender_type,principal_id,content,created_at',
      'gen_random_uuid(),' + key(id) + ",'agent'," + key('principalId') + ",'Reply '||i," + instant,
      n
    )
  const chat = await messages('conversation_id', 'conversationId', count)
  const thread = await messages('ticket_id', 'ticketId', count + 211)
  return [
    collection('/conversations', conversations),
    collection('/tickets', tickets),
    collection('/inbox', [...conversations, ...tickets]),
    collection('/conversations/{conversationId}/messages', chat, { backwards: true }),
    collection(ticketMessages, thread, { backwards: true, fixed: true }),
  ]
}

async function pageStatus({ insert, key, instant, people, reader }) {
  await people()
  const incidents = await insert(
    'status_incidents',
    'id,kind,title,status,started_at,created_at,updated_at',
    "gen_random_uuid(),'incident','Synthetic outage '||i,'investigating'," +
      instant +
      ',' +
      instant +
      ',' +
      instant
  )
  const downtime = await insert(
    'status_monitor_downtimes',
    'id,component_id,started_at,ended_at',
    'gen_random_uuid(),' +
      key('monitorId') +
      ',' +
      instant +
      "+i*interval '2 minute'," +
      instant +
      "+i*interval '2 minute'+interval '1 minute'"
  )
  const subscribers = await insert(
    'status_subscriptions',
    'id,principal_id,source,created_at',
    'gen_random_uuid(),' + reader + ",'self_serve'," + instant
  )
  const follows = await insert(
    'status_incident_subscriptions',
    'id,principal_id,incident_id,source,created_at',
    'gen_random_uuid(),' + reader + ',' + key('incidentId') + ",'self_serve'," + instant
  )
  const pending = await insert(
    'status_subscription_requests',
    'id,email,token_hash,scope,expires_at,created_at',
    "gen_random_uuid(),'subscriber'||i||'@example.test','fixture-'||i,'page',now()+interval '1 day'," +
      instant
  )
  return [
    collection('/status/incidents', incidents),
    collection('/status/monitors/{monitorId}/downtimes', downtime),
    collection('/status/subscribers', subscribers),
    collection('/status/subscribers/follows', follows),
    collection('/status/subscribers/pending', pending),
  ]
}

async function pageTools({ insert, key, instant }) {
  const documents = await insert(
    'assistant_documents',
    'id,title,file_name,mime_type,content,created_at,updated_at',
    "gen_random_uuid(),'Document '||i,'file-'||i||'.pdf','application/pdf','Terms'," +
      instant +
      ',' +
      instant
  )
  const snippets = await insert(
    'assistant_snippets',
    'id,title,content,created_at,updated_at',
    "gen_random_uuid(),'Snippet '||i,'Text'," + instant + ',' + instant
  )
  const pages = await insert(
    'assistant_web_sources',
    'id,url,title,content,fetched_at,created_at,updated_at',
    "gen_random_uuid(),'https://guide.example.test/'||i,'Page '||i,'Text'," +
      instant +
      ',' +
      instant +
      ',' +
      instant
  )
  const audit = await insert(
    'audit_log',
    'id,occurred_at,event_type,event_outcome',
    'gen_random_uuid(),' + instant + ",'api.write','success'"
  )
  const alerts = await insert(
    'in_app_notifications',
    'id,principal_id,type,title,post_id,created_at',
    'gen_random_uuid(),' +
      key('principalId') +
      ",'post_status_changed','Update '||i," +
      key('postId') +
      ',' +
      instant
  )
  return [
    collection('/ai/documents', documents),
    collection('/ai/snippets', snippets),
    collection('/ai/pages', pages),
    collection('/audit', audit),
    collection('/notifications', alerts),
  ]
}

async function pageSync({ insert, instant, count }) {
  const sync = await insert(
    'integration_sync_operations',
    'operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state,created_at,updated_at',
    "'fixture-'||i,(SELECT integration_id FROM integration_sync_operations LIMIT 1),(SELECT installation FROM integration_sync_operations LIMIT 1),'github','outbound','create','ticket',(SELECT source_id FROM integration_sync_operations LIMIT 1),'{}','repo-'||i,'failed'," +
      instant +
      ',' +
      instant,
    count + 29
  )
  return [collection('/integration-sync', sync, { query: { provider: 'github' }, fixed: true })]
}

export const pagingSuites = {
  pagepeople: pagePeople,
  pagecontent: pageContent,
  pagesupport: pageSupport,
  pagestatus: pageStatus,
  pagetools: pageTools,
  pagesync: pageSync,
}

async function checkPage(ctx, item, reserve) {
  const { path, rows, query = {}, fixed, backwards } = item
  const { cli, catalogIds, phase } = ctx
  const name = manifest['GET ' + path]
  assert.equal(name.pagination, 'cursor')
  const url = path.replace(/\{(\w+)\}/g, (_, k) => catalogIds[k])
  const resume = path === ticketMessages ? 'before' : 'cursor'
  const limit = Math.max(7, Math.ceil(Math.min(137, rows.length) / ctx.r.pick([4, 5, 6])))
  // Count the full, resumed and named sweeps before starting a collection.
  // Allow for the existing catalog entries and the fixed message/history sizes.
  const pageSize = fixed ? (path === ticketMessages ? 30 : 25) : limit
  const pages = Math.ceil((rows.length + 5) / pageSize)
  await reserve(pages * 3)
  const params = fixed ? query : { ...query, limit: String(limit) }
  const read = (extra, flags, exit = 0) =>
    cli(
      ['api', 'get', url, '--query', JSON.stringify({ ...params, ...extra }), '--all', ...flags],
      { key: 'every', exit }
    )
  const tag = name.via ?? name.command
  phase('sweep ' + tag)
  const full = await read({}, [])
  assert.equal(full.meta.complete, true, tag + ' complete sweep')
  assert.ok(full.meta.pages > 1, tag + ' requires multiple pages')
  const ids = full.data.map((row) => row[item.idField ?? 'id'])
  assert.ok(
    ids.every((value) => typeof value === 'string'),
    tag + ' record ids'
  )
  const seen = new Set(
    ids.map((value) => (/^[0-9a-f-]{36}$/.test(value) ? value.replaceAll('-', '') : uuid(value)))
  )
  assert.equal(new Set(rows).size, rows.length, tag + ' fixture uniqueness')
  assert.equal(seen.size, ids.length, tag + ' duplicate row')
  assert.ok(
    rows.every((id) => seen.has(id)),
    tag + ' missing synthetic rows'
  )
  phase('stop and resume ' + tag)
  const first = await read({}, ['--max-pages', '1'], 11)
  assert.equal(first.meta.complete, false, tag + ' stopped')
  assert.equal(first.error.code, 'incomplete_results', tag + ' early termination')
  const cursor = first.meta.pagination.cursor
  assert.ok(cursor, tag + ' resume cursor')
  const rest = await read({ [resume]: cursor }, [])
  assert.equal(rest.meta.complete, true, tag + ' resumed')
  assert.equal(rest.meta.pages + 1, full.meta.pages, tag + ' identical page count')
  const replay = backwards ? [...rest.data, ...first.data] : [...first.data, ...rest.data]
  assert.deepEqual(
    replay.map((row) => row[item.idField ?? 'id']),
    ids,
    tag + ' resumed order'
  )
  // Exercise the named command with different page boundaries. Dedicated
  // commands (posts, tickets, articles, changelog) use a second pager.
  phase('named ' + tag)
  const args = [...path.matchAll(/\{(\w+)\}/g)].map((m) => catalogIds[m[1]])
  const namedParams = fixed ? query : { ...query, limit: String(Math.min(100, limit * 2 + 1)) }
  const flags = Object.entries(namedParams).flatMap(([k, v]) => ['--' + k, v])
  const named = await cli([...tag.split(' '), ...args, ...flags, '--all'], { key: 'every' })
  assert.deepEqual(
    named.data.map((row) => row[item.idField ?? 'id']),
    ids,
    tag + ' named command order'
  )
  const namedPages = named.meta.pages ?? named.meta.pagination?.pages
  assert.ok(namedPages >= 1, tag + ' named page count')
  return { path, generated: rows.length, returned: ids.length, pages: full.meta.pages, namedPages }
}

export const paging = Object.fromEntries(
  Object.entries(pagingSuites).map(([name, seed]) => [
    name,
    {
      fixture: 'gatereadpaging',
      optIn: true,
      async run(ctx) {
        const items = await seed(setup(ctx))
        const checks = []
        let reserved = 2
        let waits = 0
        const reserve = async (requests) => {
          if (reserved + requests > 96) {
            ctx.phase('waiting for the next request window')
            await delay(61000, undefined, { signal: ctx.signal })
            waits++
            reserved = 0
          }
          reserved += requests
        }
        for (const item of items) checks.push(await checkPage(ctx, item, reserve))
        return { collections: checks, waits }
      },
    },
  ])
)

// Optional PostgreSQL instrumentation. Restrict stats to the generated test
// database, keep SQL text out of the report, and never reset cluster counters.
async function measureQueryCost(ctx, seed) {
  const { sql, phase, get, catalogIds, r } = ctx
  const [info] = await sql`SELECT current_database() AS db,
    current_setting('shared_preload_libraries') AS libs`
  assert.match(info.db, /^qb_cli_test_[0-9a-f]{12}_gatereadpaging$/)
  assert.ok(
    info.libs.split(',').some((s) => s.trim() === 'pg_stat_statements'),
    'Preload pg_stat_statements in the disposable server'
  )
  await sql`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`
  const totals = async () => {
    const [row] = await sql`SELECT coalesce(sum(calls),0)::int AS calls
      FROM pg_stat_statements
      WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND query !~ 'pg_stat_statements' AND query ~* '^(select|with)'`
    return row.calls
  }
  const items = await seed(setup({ ...ctx, seed: 4 }))
  const reads = []
  for (const item of items) {
    const { path, query = {}, fixed, backwards } = item
    const resolved = path.slice(1).replace(/\{(\w+)\}/g, (_, k) => catalogIds[k])
    const bySize = []
    for (const limit of r.shuffle(fixed ? [null] : [1, 20, 100])) {
      phase('query count ' + path + ' ' + (limit ?? 'fixed'))
      const params = new URLSearchParams(fixed ? query : { ...query, limit: String(limit) })
      const call = () =>
        get(resolved + '?' + params, {
          key: 'every',
          metric: 'page/' + path + '/' + (limit ?? 'fixed'),
        })
      const identities = (data) => data.map((row) => row[item.idField ?? 'id'])
      const ids = identities(await call())
      assert.ok(ids.length > 0 && ids.every((id) => typeof id === 'string'), 'page identifiers')
      assert.equal(new Set(ids).size, ids.length, 'page has unique identifiers')
      if (!fixed) assert.equal(ids.length, limit, 'requested page size')
      const counts = []
      for (let i = 0; i < 3; i++) {
        const before = await totals()
        const rows = await call()
        const n = (await totals()) - before
        assert.ok(n > 0, 'expected isolated database counters')
        counts.push(n)
        assert.deepEqual(identities(rows), ids, 'repeatable page')
      }
      bySize.push({ limit, ids, counts })
    }
    bySize.sort((a, b) => a.ids.length - b.ids.length)
    const largest = bySize.at(-1).ids
    for (const { ids } of bySize) {
      assert.deepEqual(
        ids,
        backwards ? largest.slice(-ids.length) : largest.slice(0, ids.length),
        'same order at every size'
      )
    }
    // The installed service has a small fixed cost for each API call.
    // Compare medians so an unrelated housekeeping read cannot hide a
    // proportional cost. Do not relax a paged query to one read per row.
    const median = ({ counts }) => [...counts].sort((a, b) => a - b)[1]
    if (fixed) {
      assert.ok(median(bySize[0]) <= 14, 'fixed page read budget')
    } else {
      const first = median(bySize[0])
      for (const size of bySize) assert.ok(median(size) <= first + 4, 'page read growth')
    }
    reads.push({
      path,
      sizes: bySize.map(({ limit, ids, counts }) => ({ limit, returned: ids.length, counts })),
    })
  }
  return { reads }
}
export const queryCost = Object.fromEntries(
  Object.entries(pagingSuites).map(([name, seed]) => [
    name.replace(/^page/, 'cost'),
    { fixture: 'gatereadpaging', optIn: true, run: (ctx) => measureQueryCost(ctx, seed) },
  ])
)

// Compare the usual 25-entry sync page to 25 different tickets. Include
// additional pages and verify the source/title pairing in the installed CLI.
queryCost.costdistinct = {
  fixture: 'gatereadpaging',
  optIn: true,
  async run(ctx) {
    const expected = new Map()
    const checked = await measureQueryCost(ctx, async ({ insert, key }) => {
      const n = 60
      const sourceIds = Array.from(
        { length: n },
        (_, offset) => 'ticket_0000000000e008' + String(offset + 1).padStart(12, '0')
      )
      const input = sourceIds
        .map((id, i) => {
          expected.set(id, 'Example ' + (i + 1))
          return "('" + uuid(id) + "'::uuid," + (i + 1) + ')'
        })
        .join(',')
      await ctx.sql.unsafe(
        "INSERT INTO tickets(id,title,requester_principal_id,ticket_type_id,status_id) SELECT id,'Example '||i," +
          key('customerId') +
          ',' +
          key('ticketTypeId') +
          ",(SELECT id FROM ticket_statuses WHERE slug='new') FROM (VALUES " +
          input +
          ') t(id,i)'
      )
      const operations = await insert(
        'integration_sync_operations',
        'operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state,created_at,updated_at',
        "'distinct-'||i,(SELECT integration_id FROM integration_sync_operations LIMIT 1),(SELECT installation FROM integration_sync_operations LIMIT 1),'github','outbound','create','ticket','ticket_0000000000e008'||lpad(i::text,12,'0'),'{}','distinct-'||i,'failed',now()+i*interval '1 second',now()",
        n
      )
      return [
        collection('/integration-sync', operations, { query: { provider: 'github' }, fixed: true }),
      ]
    })
    ctx.phase('distinct source titles')
    const { data, meta } = await ctx.cli(
      [
        'api',
        'get',
        '/integration-sync',
        '--query',
        JSON.stringify({ provider: 'github' }),
        '--all',
      ],
      { key: 'every' }
    )
    assert.equal(meta.complete, true)
    assert.equal(data.length, expected.size + 1, 'generated and existing operations')
    for (const operation of data.slice(0, -1)) {
      assert.ok(expected.has(operation.sourceId), 'distinct source id')
      assert.equal(operation.sourceTitle, expected.get(operation.sourceId), 'corresponding ticket')
      expected.delete(operation.sourceId)
    }
    assert.equal(expected.size, 0, 'all source titles checked')
    return checked
  },
}

// Operations for several destinations can reference the same ticket or
// post. A history page mixes parent records with their replies and comments.
queryCost.costmixed = {
  fixture: 'gatereadpaging',
  optIn: true,
  async run(ctx) {
    const { catalogIds, sql } = ctx
    const kinds = ['ticket', 'post', 'conversation', 'message', 'comment']
    const expected = {}
    for (const kind of ['ticket', 'post', 'conversation']) {
      const field = kind === 'conversation' ? 'subject' : 'title'
      const [record] = await sql.unsafe(
        'SELECT ' + field + ' AS title FROM ' + kind + 's WHERE id=$1',
        [uuid(catalogIds[kind + 'Id'])]
      )
      expected[kind] = record.title || 'Support conversation'
    }
    expected.message = expected.conversation
    expected.comment = expected.post
    const checked = await measureQueryCost(ctx, async ({ insert }) => {
      const n = 25
      const byKind = kinds.map((kind) => catalogIds[kind + 'Id'])
      assert.ok(byKind.every((id) => /^[a-z0-9_]+$/.test(id)))
      const pick = (values) => "(array['" + values.join("','") + "'])[(i-1)%5+1]"
      const operations = await insert(
        'integration_sync_operations',
        'operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state,created_at,updated_at',
        "'mixed-'||i,(SELECT integration_id FROM integration_sync_operations LIMIT 1),(SELECT installation FROM integration_sync_operations LIMIT 1),'github','outbound','create'," +
          pick(kinds) +
          ',' +
          pick(byKind) +
          ",'{}','mixed-'||i,'failed',now()+i*interval '1 second',now()",
        n
      )
      return [
        collection('/integration-sync', operations, { query: { provider: 'github' }, fixed: true }),
      ]
    })
    ctx.phase('mixed source titles')
    const { data, meta } = await ctx.cli(
      [
        'api',
        'get',
        '/integration-sync',
        '--query',
        JSON.stringify({ provider: 'github' }),
        '--all',
      ],
      { key: 'every' }
    )
    assert.equal(meta.complete, true)
    assert.equal(data.length, 26, 'mixed source count')
    for (const [index, item] of data.slice(0, -1).entries()) {
      const kind = kinds[(24 - index) % 5]
      assert.equal(item.sourceType, kind, 'mixed source order')
      assert.equal(item.sourceTitle, expected[kind], 'mixed title')
      assert.equal(
        item.sourceId,
        ['post', 'ticket'].includes(kind) ? catalogIds[kind + 'Id'] : null,
        'source link'
      )
    }
    return checked
  },
}
