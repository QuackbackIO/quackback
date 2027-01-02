import test from 'node:test'
import { strict as assert } from 'node:assert'
import { readFile, stat, symlink, access } from 'node:fs/promises'
import { join } from 'node:path'
import { zip } from './zip.mjs'
import { sandbox } from './helpers.mjs'

test('offline assistance, flags, discovery and usage errors', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('.env', 'QUACKBACK_URL=http://127.0.0.1\nQUACKBACK_API_KEY=bad')
  const search = await cli(['commands', '--search', 'move my docs'])
  assert.ok(search.data.some((x) => x.path.join(' ') === 'import inspect'))
  const schema = await cli(['commands', 'import', 'inspect', '--json'])
  assert.equal(schema.data.effect, 'offline')
  assert.ok(schema.data.flags.some((f) => f.flag === '--write-map <file>'))
  assert.match((await cli(['import', 'inspect', '--help'])).stdout, /--from/)
  assert.match((await cli(['--version'])).stdout, /^\d+\.\d+\.\d+/)
  assert.match((await cli(['import', 'inspect', '--help', '--json'])).data.help, /--from/)
  assert.match((await cli(['--json', '--version'])).data.version, /^\d+\.\d+\.\d+/)
  const error = await cli(['--token', 'SECRET_TEXT'], { code: 2 })
  assert.equal(error.error.code, 'invalid_usage')
  assert.doesNotMatch(JSON.stringify(error), /SECRET_TEXT/)
  const bad = await cli(['commands', '--json', '--human'], { code: 2, raw: true })
  assert.equal(JSON.parse(bad.stdout).error.code, 'invalid_usage')
})

test('root help groups every command once and introduces daily tasks before the directory', async (t) => {
  const { cli } = await sandbox(t)
  const { help } = (await cli(['--help', '--json'])).data
  assert.equal((await cli(['help'], { raw: true })).stdout.trimEnd(), help)
  assert.doesNotMatch(help, /Other commands/)
  const start = help.slice(0, help.indexOf('Options:'))
  for (const example of [
    'quackback auth login --store file',
    'quackback auth login --url "$WORKSPACE_URL"',
    'quackback posts list --sort votes --limit 5',
    'quackback inbox list --limit 5',
    'quackback import inspect ./export --human',
  ])
    assert.ok(start.includes(example), example)
  const groups = new Set((await cli(['commands'])).data.map((c) => c.path[0]))
  const directory = help.slice(help.indexOf('Find commands and connect'))
  const names = [...directory.matchAll(/^  ([a-z-]+)(?:\s|$)/gm)].map((match) => match[1])
  assert.deepEqual(names.sort(), [...groups].sort())
  assert.match(directory, /Feedback and roadmaps\n(?: [^\n]*\n)*  posts /)
  assert.match(directory, /Support\n(?: [^\n]*\n)*  tickets /)
  assert.match(directory, /Service status\n(?: [^\n]*\n)*  status /)
})

test('everyday write examples preview the documented requests without a connection', async (t) => {
  const { cli } = await sandbox(t)
  const readme = await readFile(new URL('../docs/reference.md', import.meta.url), 'utf8')
  const section = readme.split('## Everyday tasks\n')[1].split('## Find and read records\n')[0]
  assert.match(section, /UTC timestamp ending in `Z`/)
  const suffix = '_01h455vb4pex5vsknk084sn02q'
  const vars = {
    $BOARD_ID: 'board' + suffix,
    $TICKET_ID: 'ticket' + suffix,
    $TICKET_IDS: 'ticket' + suffix,
    $TICKET_TYPE_ID: 'ticket_type' + suffix,
    $ARTICLE_ID: 'article' + suffix,
    $ENTRY_ID: 'changelog' + suffix,
    $PUBLISH_AT: '2030-01-15T08:00:00Z',
  }
  assert.ok(section.includes(vars.$PUBLISH_AT))
  const requests = []
  for (const [, example] of section.matchAll(/^quackback (.+ --dry-run)$/gm)) {
    const args = example.match(/'[^']*'|"[^"]*"|\S+/g).map((token) => {
      const value = token.replace(/^(['"])(.*)\1$/, '$2')
      return vars[value] ?? value
    })
    const { data, meta } = await cli(args)
    assert.equal(meta.sent, false)
    assert.equal(meta.offline, true)
    if (args.includes(vars.$PUBLISH_AT)) {
      const offset = args.map((v) => (v === vars.$PUBLISH_AT ? '2030-01-15T09:00:00+01:00' : v))
      assert.equal((await cli(offset, { code: 2 })).error.code, 'invalid_usage')
    }
    requests.push([data.method, data.path, data.bodyFields])
  }
  assert.deepEqual(requests, [
    ['POST', '/api/v1/posts', ['boardId', 'content', 'title']],
    ['POST', '/api/v1/tickets/' + vars.$TICKET_ID + '/reply', ['content']],
    ['POST', '/api/v1/tickets/' + vars.$TICKET_ID + '/note', ['content']],
    ['POST', '/api/v1/tickets', ['fieldValues', 'ticketTypeId', 'title']],
    ['PATCH', '/api/v1/tickets/' + vars.$TICKET_ID + '/attributes', ['key', 'kind', 'value']],
    ['POST', '/api/v1/tickets/bulk', ['action', 'ticketIds']],
    ['PATCH', '/api/v1/help-center/articles/' + vars.$ARTICLE_ID, ['publishedAt']],
    ['PATCH', '/api/v1/changelog/' + vars.$ENTRY_ID, ['notify', 'publishedAt']],
  ])
})

test('usage errors name missing inputs without quoting unknown values or credentials', async (t) => {
  const { cli } = await sandbox(t)
  const missing = await cli(
    ['import', 'status', 'qb_private_input', '--wait', '--no-input', '--json'],
    { code: 2 }
  )
  assert.match(missing.error.message, /--wait <seconds>/)
  assert.match(missing.error.hint, /quackback import status --help/)
  assert.doesNotMatch(JSON.stringify(missing), /qb_private_input/)
  const target = await cli(['import', 'inspect'], { code: 2 })
  assert.match(target.error.message, /<source>/)
  const unknown = await cli(['posts', 'list', '--qb_secret=another_secret'], { code: 2 })
  assert.doesNotMatch(JSON.stringify(unknown), /qb_secret|another_secret/)
  assert.match(unknown.error.hint, /quackback posts list --help/)
})

test('nested help and typo corrections only print registered names', async (t) => {
  const { cli } = await sandbox(t)
  const direct = await cli(['import', 'plan', '--help', '--json'])
  assert.deepEqual((await cli(['help', 'import', 'plan', '--json'])).data, direct.data)
  assert.match((await cli(['help', '--json'])).data.help, /Start offline/)
  const group = (await cli(['commands', 'posts'])).data
  const all = (await cli(['commands'])).data
  assert.deepEqual(
    group.map(({ path, description, effect, stability }) => ({
      path,
      description,
      effect,
      stability,
    })),
    all.filter((c) => c.path[0] === 'posts')
  )
  for (const verb of [
    'list',
    'get',
    'create',
    'update',
    'delete',
    'vote',
    'vote-for',
    'unvote-for',
    'voters',
    'activity',
    'merge',
    'bulk-status',
    'restore',
    'move',
    'unmerge',
    'eta',
    'comments-lock',
    'conversations',
  ]) {
    assert.ok(
      group.some((c) => c.path[1] === verb),
      verb
    )
  }
  const wrongGroup = await cli(['post', 'list'], { code: 2 })
  assert.match(wrongGroup.error.hint, /Did you mean posts\?/)
  const wrongFlag = await cli(['posts', 'list', '--limt', 'private-value'], { code: 2 })
  assert.match(wrongFlag.error.hint, /Did you mean --limit\?/)
  assert.doesNotMatch(JSON.stringify(wrongFlag), /private-value|--limt/)
  const badHelp = await cli(['help', 'import', 'qb_private_value', '--json'], { code: 2 })
  assert.doesNotMatch(JSON.stringify(badHelp), /qb_private_value/)
})

test('the full source catalogue separates local readers from guidance', async (t) => {
  const { cli } = await sandbox(t)
  const catalog = await cli(['import', 'sources'])
  assert.equal(catalog.data.length, 89)
  assert.equal(new Set(catalog.data.map((c) => c.id)).size, catalog.data.length)
  const supported = catalog.data.filter((c) => c.support === 'inspect')
  assert.equal(supported.length, 24)
  assert.deepEqual(
    ['posts', 'draft_articles', 'inventory_only'].map(
      (mode) => supported.filter((c) => c.transfer === mode).length
    ),
    [8, 9, 7]
  )
  assert.equal(catalog.data.filter((c) => c.support === 'guide' && c.transfer === null).length, 63)
  const contacts = await cli(['guide', 'import', 'contacts', '--human'])
  assert.match(contacts.stdout, /quackback guide import people/)
  assert.match(contacts.stdout, /Keep the original export. Use a copy/)
  const table = (await cli(['import', 'sources', '--human'])).stdout
  assert.match(table, /canny\s+inspect\s+posts\s/)
  assert.match(table, /mintlify\s+inspect\s+draft articles\s/)
  assert.match(table, /quackback\s+inspect\s+inventory only\s/)
  assert.match(table, /canny-api\s+guide\s+—/)
  const draft = await cli(['import', 'sources', '--search', 'inspect draft articles'])
  assert.equal(draft.data.length, 9)
  assert.ok(draft.data.every((c) => c.transfer === 'draft_articles' && c.support === 'inspect'))
  assert.match(
    (await cli(['guide', 'import', 'canny', '--human'])).stdout,
    /--write-map mapping.json/
  )
  assert.doesNotMatch(
    (await cli(['guide', 'import', 'quackback', '--human'])).stdout,
    /import plan|--write-map/
  )
  assert.equal((await cli(['guide', 'import', 'mintlify'])).data.support, 'inspect')
  assert.equal((await cli(['guide', 'import', 'zip'])).data.support, 'container')
  assert.equal((await cli(['guide', 'import', 'zendesk-support'])).data.support, 'guide')
  assert.match((await cli(['guide', 'import', 'mintlify', '--human'])).stdout, /docs.json/)
  assert.equal(
    (await cli(['import', 'inspect', 'https://example.org/docs'], { code: 2 })).error.code,
    'invalid_usage'
  )
  assert.equal(
    (await cli(['import', 'inspect', '.', '--from', 'zendesk-support'], { code: 2 })).error.code,
    'invalid_usage'
  )
})

const inspect = ['import', 'inspect']

test('a blocked export explains the missing columns without inferring author or vote data', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file(
    'ideas.csv',
    'Idea Title,Insight Count,Owner,External ID,Submitted By\nSearch,12,Agent,c001,Private Name\n'
  )
  const args = [...inspect, 'ideas.csv', '--from', 'canny-ideas']
  const blocked = await cli(args, { code: 1 })
  const hint = blocked.meta.planning.message
  assert.match(hint, /--write-map mapping.json/)
  assert.match(hint, /External ID.*source_id/)
  assert.match(hint, /Submitted By.*author_name.*author_email/)
  assert.doesNotMatch(hint, /Private Name|c001|vote_count/)
  const initial = await cli([...args, '--write-map', 'map.json'], { code: 1 })
  assert.doesNotMatch(initial.meta.planning.message, /--write-map/)
  const map = JSON.parse(await readFile(join(cwd, 'map.json'), 'utf8'))
  assert.equal(map.columns.Owner, 'ignore')
  map.source = 'canny-ideas:sample'
  map.columns['Submitted By'] = 'author_name'
  await file('partial.json', JSON.stringify(map))
  const partial = await cli([...args, '--map', 'partial.json'])
  assert.equal(partial.meta.planning.status, 'needs_review')
  assert.match(partial.meta.planning.message, /External ID.*source_id/)
  assert.doesNotMatch(partial.meta.planning.message, /Submitted By/)
  assert.equal(partial.data.readiness.review, 1)
  map.columns['External ID'] = 'source_id'
  await file('checked.json', JSON.stringify(map))
  const reviewed = await cli([...args, '--map', 'checked.json'])
  assert.equal(reviewed.data.readiness.ready, 1)
  assert.equal(reviewed.meta.planning.status, 'needs_review')
  assert.match(reviewed.meta.planning.message, /quackback boards list.*targetBoardId/)
  assert.equal(reviewed.meta.offline, true)
})

test('mapping guidance names the actual documentation source and both lookup commands', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file('docs/hello.md', '# Hello\n\nWelcome')
  const input = [...inspect, 'docs', '--from', 'markdown']
  const initial = await cli([...input, '--write-map', 'map.json'])
  assert.match(initial.meta.planning.message, /quackback categories list.*quackback members list/)
  assert.match(
    initial.meta.planning.message,
    /In the mapping file, set source to a name such as markdown:acme/
  )
  const map = JSON.parse(await readFile(join(cwd, 'map.json'), 'utf8'))
  const check = async (expected) => {
    await file('current.json', JSON.stringify(map))
    const { meta } = await cli([...input, '--map', 'current.json'])
    assert.match(meta.planning.message, expected)
    assert.equal(meta.offline, true)
  }
  await check(/markdown:acme/)
  map.source = 'markdown:sample'
  await check(/quackback categories list.*targetCategoryId/)
  map.targetCategoryId = 'kb_category_01h455vb4pex5vsknk084sn02q'
  await check(/quackback members list.*authorId/)
  map.authorId = 'principal_01h455vb4pex5vsknk084sn02q'
  await check(/import plan/)
})
const good = 'id,title,body,author_email\n001,Better filters,"one,\ntwo",person@example.org\n'

test('detected columns still need a mapping file and repeat checks need unused output paths', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('sample.csv', good)
  const args = [...inspect, 'sample.csv']
  const first = await cli([...args, '--report', 'report.json'])
  assert.equal(first.meta.planning.status, 'needs_mapping')
  assert.match(first.meta.planning.message, /detected column mappings but did not save them/)
  assert.match(
    first.meta.planning.message,
    /In the mapping file, set source to a name such as intermediate:acme.*different name for each source account.*same source name for repeat imports from that account/
  )
  assert.match(
    first.meta.planning.message,
    /quackback boards list for targetBoardId.*private visibility.*audience\.kind set to team/
  )
  assert.match(
    first.meta.planning.message,
    /needs a mapping file.*--write-map mapping.json.*must not already exist/
  )
  assert.match(first.meta.planning.message, /Omit --report/)
  const saved = await cli([...args, '--write-map', 'mapping.json'])
  assert.equal(saved.meta.mapWritten, true)
  assert.match(saved.meta.planning.message, /intermediate:acme/)
  await file('mapped.csv', 'source_id,title,author_name\none,First post,Jo\n')
  const mapped = await cli([...inspect, 'mapped.csv'])
  assert.match(mapped.meta.planning.message, /csv:acme/)
  assert.doesNotMatch(saved.meta.planning.message, /--write-map|--report|did not save/)
  await file('broken.csv', 'source_id,title,author_name\na,,Author\n')
  const blocked = await cli(
    [...inspect, 'broken.csv', '--report', 'issues.json', '--write-map', 'template.json'],
    { code: 1 }
  )
  assert.equal(blocked.error.issueCode, 'missing_title')
  assert.match(blocked.meta.planning.message, /same source.*--map.*new file name.*Omit --report/)
  assert.doesNotMatch(blocked.meta.planning.message, /--write-map/)
  await file('broken.csv', 'source_id,title,author_name\na,Ready,Author\n')
  const checked = await cli([...inspect, 'broken.csv', '--map', 'template.json'])
  assert.equal(checked.data.readiness.ready, 1)
  assert.equal(checked.meta.uploaded, false)
  assert.equal(checked.meta.planning.status, 'needs_review')
})

test('detect Canny classic and save private reusable templates without event data', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file(
    'export/posts.csv',
    '\ufeffPost ID,Post Title,Post Detail,Post Author,Post Status,Score (Total Votes),Date Created,Custom\n00042,Secret text,"two,\nlines",James,Open,23,2026-12-10,personal\n'
  )
  const r = await cli([...inspect, 'export', '--write-map', 'map.json', '--report', 'report.json'])
  assert.equal(r.data.source.type, 'canny')
  assert.equal(r.data.inventory.historicalVotes, 23)
  assert.equal(r.data.readiness.ready, 1)
  assert.equal(r.data.coverage.votes, 'counts only')
  assert.equal(r.data.mappings['Post Detail'], 'content')
  assert.equal(r.data.issueCounts.unmapped_columns, 1)
  assert.equal(r.meta.uploaded, false)
  const template = JSON.parse(await readFile(join(cwd, 'map.json')))
  assert.equal(template.votes, 'counts_only')
  assert.equal(template.columns.Custom, 'ignore')
  for (const name of ['map.json', 'report.json']) {
    const path = join(cwd, name)
    assert.doesNotMatch(await readFile(path, 'utf8'), /Secret text|James|00042|personal/)
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  }
  const next = await cli([...inspect, 'export', '--map', 'map.json'])
  assert.equal(next.data.source.sha256, r.data.source.sha256)
  assert.deepEqual(next.data.issueCounts, {})
  assert.equal(
    (await cli([...inspect, 'export', '--write-map', 'map.json'], { code: 1 })).error.code,
    'file_exists'
  )
  const { stdout } = await cli([...inspect, 'export', '--human'])
  assert.match(stdout, /Canny · Classic · detected/)
  assert.match(stdout, /Planning\s+Mapping required/)
  assert.match(stdout, /Historical votes\s+23/)
  assert.match(stdout, /1 passed local checks/)
  assert.match(stdout, /Post Detail\s+→ content/)
  assert.match(stdout, /Offline check/)
  assert.doesNotMatch(stdout, /Secret text|James|00042|personal/)
})

test('invalid records yield redacted actionable locations and per-record totals', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'person@example.com.csv',
    'id,title,body,author_email,created_at,votes\n1,,secret-text,not-an-email,2026-02-29,-1\n1,Name,text,person@example.com,2026-02-28,3\n'
  )
  const r = await cli([...inspect, 'person@example.com.csv'], { code: 1 })
  assert.equal(r.error.code, 'validation_failed')
  assert.equal(r.meta.complete, true)
  assert.equal(r.data.readiness.blocked, 2)
  for (const code of [
    'duplicate_source_id',
    'missing_title',
    'invalid_email',
    'invalid_date',
    'invalid_votes',
  ])
    assert.equal(r.data.issueCounts[code], 1)
  assert.equal(r.data.issues.find((x) => x.code === 'missing_title').row, 2)
  assert.doesNotMatch(JSON.stringify(r), /secret-text|not-an-email|person@example/)
})

test('read related tables, preserve parent checks and separate named voters', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('export/posts.csv', good)
  await file('export/comments.csv', 'id,post_id,parent_id,body\n2,001,1,Reply\n1,001,,First\n')
  await file('export/votes.csv', 'post_id,voter_id\n001,x\n001,x\n')
  await file('export/users.csv', 'id,email\n1,hello@example.org\n2,Hello@example.org\n')
  const r = await cli([...inspect, 'export'])
  assert.equal(r.data.inventory.replies, 1)
  assert.equal(r.data.inventory.comments, 2)
  assert.equal(r.data.coverage.namedVotes, 1)
  assert.equal(r.data.issueCounts.duplicate_vote, 1)
  assert.equal(r.data.issueCounts.duplicate_email, 1)
  await file(
    'export/comments.csv',
    'id,post_id,parent_id,body\n2,001,1,Reply\n1,001,2,Cycle\n3,002,4,Bad\n'
  )
  const invalid = await cli([...inspect, 'export'], { code: 1 })
  assert.equal(invalid.data.issueCounts.reply_cycle, 1)
  assert.equal(invalid.data.issueCounts.orphan_reply, 1)
  assert.equal(invalid.data.issueCounts.orphan_comment, 1)
})

test('Canny Ideas, Featurebase and UserVoice metrics keep their original units', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'ideas.csv',
    'Idea ID,Idea Title,Idea Creator Name,Insight Count,Company Count\n42,Offline,Name,32,4'
  )
  const ideas = await cli([...inspect, 'ideas.csv', '--from', 'canny'])
  assert.equal(ideas.data.source.type, 'canny-ideas')
  assert.equal(ideas.data.inventory.insights, 32)
  assert.equal(ideas.data.inventory.historicalVotes, undefined)
  await file(
    'features.csv',
    'id,title,author_name,board_name,upvote_count\n1,Filters,Terry,Features,10'
  )
  const features = await cli([...inspect, 'features.csv'])
  assert.equal(features.data.source.type, 'featurebase')
  assert.equal(features.data.inventory.requesters, 10)
  assert.equal(features.data.inventory.historicalVotes, undefined)
  await file(
    'ideas.csv',
    'idea_id,idea_title,author_name,user_id,account_id\n1,Tags,A,2,3\n1,Tags,A,2,4\n1,Tags,A,3,4'
  )
  const uservoice = await cli([...inspect, 'ideas.csv'])
  assert.equal(uservoice.data.source.type, 'uservoice')
  assert.equal(uservoice.data.inventory.posts, 1)
  assert.equal(uservoice.data.coverage.uniqueIdeaUserPairs, 2)
  assert.equal(uservoice.data.inventory.repeatedAccountRows, 1)
})

test('mapped CSV, flat JSON and JSON Lines reject ambiguous or malformed fields', async (t) => {
  const { cli, file } = await sandbox(t)
  await file('raw.tsv', 'Key\tSubject\tName\n10\tTopic\tPerson\n')
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      source: 'old:board-1',
      columns: { Key: 'source_id', Subject: 'title', Name: 'author_name' },
    })
  )
  const mapped = await cli([...inspect, 'raw.tsv', '--map', 'map.json'])
  assert.equal(mapped.data.coverage.sourceIds, 1)
  await file('dup.csv', 'id,ID,title\n1,2,Duplicate')
  assert.equal((await cli([...inspect, 'dup.csv'], { code: 1 })).error.code, 'invalid_columns')
  await file('array.json', '[{"id":"0001","title":"X","authorName":"Name"}]')
  assert.equal((await cli([...inspect, 'array.json'])).data.inventory.posts, 1)
  await file(
    'rows.ndjson',
    '{"title":"X","authorEmail":"a@example.org"}\n{"title":"Y","authorEmail":"b@example.org"}\n'
  )
  assert.equal((await cli([...inspect, 'rows.ndjson'])).data.inventory.posts, 2)
  await file('rows.ndjson', '{"title":"X","authorName":"Name","comments":[{}]}')
  assert.equal(
    (await cli([...inspect, 'rows.ndjson'], { code: 1 })).data.issueCounts.malformed_row,
    1
  )
})

test('static inspection never executes scripts and reports local link, image and MDX issues', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  await file('docs/docusaurus.config.js', 'require("node:fs").writeFileSync("ran","yes")')
  await file(
    'docs/docs/start.mdx',
    '---\ntitle: Getting started\n---\n# Intro\n[Works](second.md#settings) [Broken](absent.md)\n![asset](missing.png)\n<Playground />\n```mdx\n<Playground />\n[noop](absent.md)\n```\n'
  )
  await file('docs/docs/second.md', '# Settings\n[Back](start.mdx)\n')
  const report = await cli([...inspect, 'docs'], { code: 1 })
  assert.equal(report.data.source.type, 'docusaurus')
  assert.equal(report.data.inventory.articles, 2)
  assert.deepEqual(report.data.issueCounts, {
    broken_link: 1,
    missing_image: 1,
    unsupported_component: 1,
  })
  await assert.rejects(access(join(cwd, 'ran')))
  await file(
    'site.html',
    '<title>Example</title><article><h1>Guide</h1><script>throw 1</script><img src="https://cdn.invalid/1.png"></article>'
  )
  const html = await cli([...inspect, 'site.html'])
  assert.equal(html.data.inventory.remoteAssets, 1)
  assert.equal(html.data.issueCounts.html_conversion, 1)
})

test('367 local docs keep a deterministic digest and report an isolated change', async (t) => {
  const { cli, file } = await sandbox(t)
  for (let i = 0; i < 367; i++)
    await file('content/pages/' + i + '.md', '# Page ' + i + '\n[Next](' + ((i + 1) % 367) + '.md)')
  const a = await cli([...inspect, 'content'])
  const b = await cli([...inspect, 'content'])
  assert.deepEqual(a, b)
  assert.equal(a.data.inventory.articles, 367)
  assert.equal(a.data.inventory.internalLinks, 367)
  await file('content/pages/121.md', '# Updated\n[Next](missing.md)')
  const changed = await cli([...inspect, 'content'], { code: 1 })
  assert.notEqual(a.data.source.sha256, changed.data.source.sha256)
  assert.equal(changed.data.issueCounts.broken_link, 1)
  assert.equal(changed.data.readiness.blocked, 1)
})

test('offline scans skip environment files and fail closed for links and invalid text', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  const src = await file('export/posts.csv', good)
  await file('export/.env', 'SECRET=forbidden')
  const report = await cli([...inspect, 'export'])
  assert.equal(report.data.inventory.files, 1)
  assert.equal(report.data.coverage.ignoredPaths, 1)
  await file('malformed.csv', Buffer.from([0xff, 0xff]))
  assert.equal(
    (await cli([...inspect, 'malformed.csv'], { code: 1 })).error.code,
    'invalid_encoding'
  )
  if (process.platform !== 'win32') {
    await symlink(src, join(cwd, 'export', 'linked.csv'))
    assert.equal((await cli([...inspect, 'export'], { code: 11 })).error.code, 'incomplete_scan')
  }
})

test('streamed workspace manifests are inventory-only and identify lost records', async (t) => {
  const { cli, file } = await sandbox(t)
  const names = [
    'boards',
    'statuses',
    'tags',
    'posts',
    'post_comments',
    'post_votes',
    'users',
    'companies',
    'changelog',
    'changelog_translations',
    'kb_articles',
  ]
  const files = Object.fromEntries(names.map((n) => [n + '.csv', 'id,name\n1,Example\n']))
  files['conversations.jsonl'] = '{"messages":[]}\n'
  const entities = Object.fromEntries(
    names.map((n) => [
      n.replace(/^changelog(_translations)?$/, (_, x) =>
        x ? 'changelog_entry_translations' : 'changelog_entries'
      ),
      1,
    ])
  )
  entities.conversations = 1
  const manifest = { generator: 'quackback', format_version: 1, entities }
  async function save() {
    files['manifest.json'] = JSON.stringify(manifest)
    await file('backup.zip', zip(files))
  }
  await save()
  const result = await cli([...inspect, 'backup.zip'])
  assert.equal(result.data.source.type, 'quackback')
  assert.equal(result.data.coverage.restore, 'inventory only')
  assert.equal(result.data.inventory.files, 13)
  assert.equal(result.data.readiness.ready, 12)
  assert.equal(result.data.coverage.userRows, undefined)
  await file('combined.zip', zip({ ...files, 'second/manifest.json': files['manifest.json'] }))
  const combined = await cli([...inspect, 'combined.zip'], { code: 2 })
  assert.match(combined.error.message, /single workspace/)
  files['users.csv'] = 'name,lifecycle\n"Person, one",user\nSecond,lead\nThird,unknown\n'
  manifest.entities.users = 3
  await save()
  const split = await cli([...inspect, 'backup.zip'])
  assert.equal(split.data.inventory.users, 3)
  assert.equal(split.data.coverage.userRows, 1)
  assert.equal(split.data.coverage.leadRows, 1)
  assert.equal(split.data.coverage.unclassifiedPeople, 1)
  assert.equal(split.data.coverage.peopleCheck, undefined)
  files['users.csv'] =
    'name,lifecycle\n' +
    Array.from(
      { length: 5000 },
      (_, i) => 'Synthetic person ' + i + ',' + (i < 7 ? 'user' : 'lead') + '\n'
    ).join('')
  manifest.entities.users = 5000
  await save()
  const mixed = (await cli([...inspect, 'backup.zip', '--human'])).stdout
  assert.match(mixed, /People \(users.csv\) +5,000/)
  assert.match(mixed, /User rows +7/)
  assert.match(mixed, /Lead rows +4,993/)
  assert.match(mixed, /Check both totals at source/)
  assert.match(mixed, /Regenerate the ZIP/)
  assert.ok(mixed.split('\n').every((line) => line.length <= 80))
  assert.doesNotMatch(mixed, /Synthetic person|ZIP \(ZIP\)/)
  manifest.entities.users = 2
  delete files['boards.csv']
  await save()
  const lost = await cli([...inspect, 'backup.zip'], { code: 11 })
  assert.equal(lost.data.issueCounts.missing_file, 1)
  assert.equal(lost.data.issueCounts.count_mismatch, 1)
  assert.equal(lost.meta.complete, false)
  manifest.format_version = 2
  await save()
  assert.equal(
    (await cli([...inspect, 'backup.zip'], { code: 1 })).error.code,
    'unsupported_version'
  )
})

test('bad ZIP paths, duplicate entries and corruption are rejected without extraction', async (t) => {
  const { cli, file, cwd } = await sandbox(t)
  const bad = zip({ 'posts.csv': good })
  bad[40] ^= 0xff
  for (const archive of [
    Buffer.from('bad zip'),
    zip({ '../outside.csv': good }),
    zip({ 'a.csv': good, 'A.csv': good }),
    bad,
  ]) {
    await file('archive.zip', archive)
    const r = await cli([...inspect, 'archive.zip'], { code: 1 })
    assert.equal(r.error.code, 'invalid_archive')
  }
  await file('archive.zip', zip({ 'export/posts.csv': good }))
  assert.equal((await cli([...inspect, 'archive.zip'])).data.inventory.posts, 1)
  await assert.rejects(access(join(cwd, 'export')))
})

test('inspection distinguishes missing identities, reviewed mappings, private posts and malformed JSON', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('rows.json', '[{"id":"1","authorName":"A","body":"Details","title":"Title"}]')
  const result = await cli([...inspect, 'rows.json', '--from', 'json'])
  assert.equal(result.data.source.type, 'json')
  assert.equal(result.meta.planning.status, 'needs_mapping')
  await file('rows.json', '{"records":[]}')
  assert.equal((await cli([...inspect, 'rows.json'], { code: 1 })).error.code, 'invalid_json')
  await file('export.csv', 'Post Title,Post Detail,Post Author,Post URL\nTitle,Detail,Author,\n')
  const missing = await cli([...inspect, 'export.csv'])
  assert.equal(missing.data.readiness.ready, 0)
  assert.equal(missing.data.readiness.review, 1)
  assert.equal(missing.data.issues.find((i) => i.code === 'missing_source_ids').row, 2)
  assert.match(missing.meta.planning.message, /Fill blank source IDs/)
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      source: 'canny:example',
      targetBoardId: 'board_01h455vb4pex5vsknk084sn02q',
      visibility: 'private',
      columns: {},
    })
  )
  await file(
    'export.csv',
    'Post Title,Post Detail,Post Author,Post URL\nTitle,Detail,Author,https://feedback.example.org/id\n'
  )
  const valid = await cli([...inspect, 'export.csv', '--map', 'map.json'])
  assert.equal(valid.data.mappings['Post URL'], 'source_id')
  assert.equal(valid.meta.planning.status, 'ready')
  assert.equal(valid.meta.uploaded, false)
  await file('private.csv', 'id,title,author_name,visibility\n1,Secret,Test,team\n')
  const restricted = await cli([...inspect, 'private.csv'])
  assert.equal(restricted.data.issueCounts.restricted_record, 1)
  assert.equal(restricted.data.readiness.review, 1)
})

test('cell and line budgets stop compact pathological tables', async (t) => {
  const { file, cli } = await sandbox(t)
  const header = Array.from({ length: 200 }, (_, i) => 'col' + i).join(',') + '\n'
  const row = ','.repeat(199) + '\n'
  await file('many/a.csv', header + row.repeat(4000))
  await file('many/b.csv', header + row.repeat(4000))
  const limited = await cli([...inspect, 'many'], { code: 11 })
  assert.equal(limited.error.code, 'incomplete_scan')
  assert.match(limited.error.message, /cells/)
  await file('line.csv', ','.repeat(1024 * 1024 + 1))
  assert.equal((await cli([...inspect, 'line.csv'], { code: 11 })).error.code, 'incomplete_scan')
})

test('task discovery and nested help point to usable flags and fields', async (t) => {
  const { cli } = await sandbox(t)
  for (const query of ['How do I import a CSV?', 'move my docs', 'import feedback']) {
    const results = await cli(['commands', '--search', query])
    assert.equal(results.data[0].path.join(' '), 'import inspect')
  }
  const help = await cli(['tickets', 'list', '--help', '--json'])
  for (const text of ['--all', '--max-pages', '--no-input', '--profile', '--json', 'read:chat'])
    assert.ok(help.data.help.includes(text), text)
  const detail = await cli(['commands', 'posts', 'list', '--human'])
  assert.match(detail.stdout, /Fields\s+id, title/)
  assert.match(detail.stdout, /--sort <order>/)
  const unknown = await cli(['auth', 'typo'], { code: 2 })
  assert.match(unknown.error.hint, /login, status/)
  const { stdout } = await cli(['commands', '--search', 'posts', '--human'])
  const many = await cli(['commands', '--search', 'posts'])
  assert.equal(many.data.length, 5)
  assert.ok(many.meta.matches > many.data.length)
  assert.ok(stdout.includes('Showing 5 of ' + many.meta.matches + ' matches.'))
  const exact = await cli(['commands', '--search', 'integrations connect', '--human'])
  assert.match(exact.stdout, /^integrations connect · write/)
  const none = await cli(['commands', '--search', 'no-such-task', '--human'])
  assert.match(none.stdout, /three closest/i)
})

test('Notion single-part wrappers match their inner ZIP, exclude the export index and reject missing parts', async (t) => {
  const { file, cli } = await sandbox(t)
  const root = 'Export-1780b216-1b47-479d-8f00-c86e390a0578'
  const part = root + '-Part-1.zip'
  const page = root + '/Guide 09ccadb282c74e9ab0d1b0911b638ad8.md'
  const inner = zip({
    [root + '/index.html']: '<html><body><ul><li>Guide</li></ul></body></html>',
    [page]: '# Walkthrough\n\nStart here.',
  })
  await file('download.zip', zip({ [part]: inner }))
  await file(part, inner)
  const source = await cli(['import', 'inspect', 'download.zip'])
  const direct = await cli(['import', 'inspect', part])
  assert.equal(source.data.source.type, 'notion')
  assert.deepEqual(source.data.source, direct.data.source)
  assert.equal(source.data.inventory.articles, 1)
  assert.equal(source.data.inventory.indexPages, 1)
  assert.equal(source.meta.planning.status, 'needs_mapping')
  const second = root + '-Part-2.zip'
  for (const archive of [
    zip({ [part]: inner, [second]: inner }),
    zip({ [second]: inner }),
    zip({ [part]: zip({ [part]: inner }) }),
  ]) {
    await file('multi.zip', archive)
    const r = await cli(['import', 'inspect', 'multi.zip', '--from', 'notion'], { code: 11 })
    assert.equal(r.error.code, 'incomplete_scan')
    assert.match(r.error.message, /Notion.*part/i)
  }
  await file('corrupt.zip', zip({ [part]: 'incomplete' }))
  assert.equal(
    (await cli(['import', 'inspect', 'corrupt.zip'], { code: 1 })).error.code,
    'invalid_archive'
  )
  await file('unrelated.zip', zip({ 'other.zip': inner }))
  const ignored = await cli(['import', 'inspect', 'unrelated.zip', '--from', 'notion'], { code: 1 })
  assert.equal(ignored.data.issueCounts.no_articles, 1)
})
