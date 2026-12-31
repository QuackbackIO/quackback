import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers.mjs'

const inspect = (type) => ['import', 'inspect', 'source', '--from', type]

test('Productboard notes use the note UUID and the customer, even when integration IDs and staff repeat', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'source/notes.csv',
    [
      'id,uuid,source_id,note_title,note_text,creator_name,creator_email,user_name,user_email',
      '1,a,15,One,Details,Agent,agent@example.test,A,one@example.test',
      '2,b,15,Two,Details,Agent,agent@example.test,B,two@example.test',
    ].join('\n')
  )
  const { data } = await cli(inspect('productboard'))
  assert.equal(data.inventory.posts, 2)
  assert.deepEqual(data.mappings, {
    id: 'ignore',
    uuid: 'source_id',
    source_id: 'ignore',
    note_title: 'title',
    note_text: 'content',
    creator_name: 'ignore',
    creator_email: 'ignore',
    user_name: 'author_name',
    user_email: 'author_email',
  })
  await file(
    'map.json',
    JSON.stringify({
      version: 1,
      source: 'productboard:demo',
      columns: { id: 'source_id', creator_name: 'author_name' },
    })
  )
  const custom = await cli([...inspect('productboard'), '--map', 'map.json'])
  assert.equal(custom.data.mappings.id, 'source_id')
  assert.equal(custom.data.mappings.uuid, 'ignore')
  assert.equal(custom.data.mappings.creator_name, 'author_name')
  await file('source/notes.csv', 'id,source_id,note_title,creator_name\n1,54,One,Employee')
  const missing = await cli(inspect('productboard'), { code: 1 })
  assert.equal(missing.data.mappings.id, 'source_id')
  assert.equal(missing.data.issueCounts.missing_author, 1)
})

test('Featurebase requesters stay distinct from votes and conflicting body fields require a choice', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'source/posts.csv',
    "Post Title,Post Content,Author's Email,Post URL,Upvote Count,Board Name\nTitle,Example,person@example.test,https://example.org/one,31,Feedback"
  )
  const { data } = await cli(inspect('featurebase'))
  assert.equal(data.mappings['Post Content'], 'content')
  assert.equal(data.mappings["Author's Email"], 'author_email')
  assert.equal(data.inventory.requesters, 31)
  assert.equal(data.inventory.historicalVotes, undefined)
  assert.equal(data.mappings['Upvote Count'], 'ignore')
  await file(
    'source/posts.csv',
    'Post Title,Post Content,Description,Author Name,Post URL\nTitle,One,Two,Alex,https://example.org/one'
  )
  assert.equal(
    (await cli(inspect('featurebase'), { code: 1 })).data.issueCounts.ambiguous_column,
    1
  )
})

test('UserVoice combines duplicated supporters only for identical ideas and never counts voter totals as votes', async (t) => {
  const { cli, file } = await sandbox(t)
  const header =
    'Idea ID,Idea Title,Idea Creator Name,User ID,Account ID,Created Timestamp,Moderation State,Public Status Name,Internal Status Name,Voters Count,Visibility,Audience'
  const row = '1,Test,Creator,4,3,2024-02-29,Approved,Open,Internal,12,public,public'
  async function scan(next, code = 0) {
    await file('source/ideas.csv', [header, row, next].join('\n'))
    return (await cli(inspect('uservoice'), { code })).data
  }
  const same = await scan(row.replace(',4,3,', ',4,2,'))
  assert.equal(same.inventory.posts, 1)
  assert.equal(same.inventory.repeatedAccountRows, 1)
  assert.equal(same.inventory.historicalVotes, undefined)
  assert.equal(same.issueCounts.restricted_record, undefined)
  assert.equal(same.mappings['Public Status Name'], 'status')
  assert.equal(same.mappings['Internal Status Name'], 'ignore')
  for (const [before, after] of [
    ['public,public', 'public,internal'],
    ['Approved', 'Pending'],
    ['Open', 'Closed'],
    ['2024-02-29', '2024-01-01'],
    ['Creator', 'Other'],
  ]) {
    assert.equal((await scan(row.replace(before, after), 1)).issueCounts.conflicting_idea, 1)
  }
})

test('Conflicting visibility and moderation fields always require review', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'source/posts.csv',
    [
      'id,title,author_name,visibility,audience,moderation,moderation_state',
      '1,First,A,public,staff,,',
      '2,Second,A,private,public,published,',
      '3,Third,A,public,public,published,pending',
      '4,Fourth,A,public,public,,approved',
      '5,Fifth,A,,,published,published',
    ].join('\n')
  )
  const result = await cli(inspect('csv'))
  assert.equal(result.data.issueCounts.restricted_record, 4)
})

test('A complete last page does not prove all Intercom and Help Scout records were downloaded', async (t) => {
  const { cli, file } = await sandbox(t)
  const page = { page: 1, total_pages: 1 }
  for (const [from, value] of [
    [
      'intercom',
      {
        pages: page,
        total_count: 2,
        data: [{ id: '1', title: 'Title', body: 'Content', default_locale: 'en' }],
      },
    ],
    [
      'helpscout',
      {
        articles: {
          page: 1,
          pages: 1,
          count: 2,
          items: [{ id: '1', name: 'Title', text: 'Content' }],
        },
      },
    ],
  ]) {
    await file('source/list.json', JSON.stringify(value))
    const result = await cli(inspect(from), { code: 11 })
    assert.equal(result.data.issueCounts.missing_articles, 1)
    assert.equal(result.meta.complete, false)
  }
})

test('Crisp hidden articles remain distinct from audience rules and conflicting tree paths are rejected', async (t) => {
  const { cli, file } = await sandbox(t)
  const row = {
    tree_path: 'docs/guide.md',
    locale: 'en',
    metadata: { format: 'articles', title: 'Guide', state: { hidden: true, published: true } },
    content: 'Guide body',
  }
  await file('source/page.json', JSON.stringify(row))
  const result = await cli(inspect('crisp'))
  assert.equal(result.data.inventory.hiddenVersions, 1)
  assert.equal(result.data.inventory.unknownAudience, 1)
  assert.equal(result.data.inventory.published, 1)
  await file('source/page.json', JSON.stringify({ ...row, path: 'moved/guide.md' }))
  assert.equal((await cli(inspect('crisp'), { code: 1 })).data.issueCounts.conflicting_path, 1)
})

test('Markdown reports deep headings once per page while leaving examples and ordinary headings alone', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'source/first.md',
    [
      '---',
      'title: Sample',
      '---',
      '# Title',
      '',
      '[Read](#more)',
      '',
      '#### More',
      '',
      '> ##### Part',
      '',
      '- ###### Last',
      '',
      '```md',
      '#### Fenced',
      '```',
      '',
      '    ###### Indented',
      '',
    ].join('\r\n')
  )
  await file(
    'source/second.md',
    '# Another\n\n## Subsection\n\n### Summary\n\n```\n###### Fenced\n```'
  )
  const result = await cli(inspect('markdown'))
  assert.equal(result.data.inventory.loweredHeadings, 3)
  assert.equal(result.data.issueCounts.heading_depth, 1)
  assert.equal(result.data.issues.find((i) => i.code === 'heading_depth').line, 8)
  assert.equal(result.data.issueCounts.missing_anchor, undefined)
  assert.equal(result.data.inventory.codeBlocks, 3)
})

test('A stock Canny Ideas CSV cannot silently turn the owner into the author or insight counts into votes', async (t) => {
  const { cli, file } = await sandbox(t)
  await file(
    'source/ideas.csv',
    [
      'Idea Title,Idea Description,Status,Group,Sub-group,Insight Count,User Count,Company Count,Owner,Created Date',
      'Export overview,Add totals,Open,Reports,Weekly,10,7,5,Staff,2024-05-23',
    ].join('\n')
  )
  const { data, meta } = await cli(inspect('canny-ideas'), { code: 1 })
  assert.equal(data.issueCounts.missing_author, 1)
  assert.equal(data.issueCounts.missing_source_ids, 1)
  assert.equal(data.inventory.insights, 10)
  assert.equal(data.inventory.historicalVotes, undefined)
  assert.equal(meta.planning.status, 'blocked')
})

test('positive and negative visibility flags survive generated ignore mappings', async (t) => {
  const { cli, file } = await sandbox(t)
  const flags = [
    { isPublic: false },
    { published: '0' },
    { visible: 'no' },
    { archived: true },
    { isDraft: 1 },
    { isPublished: false },
    { public: null },
    { boardVisibility: 'members' },
    { isPubliclyVisible: 'unknown' },
    { isVisible: true, internalOnly: true },
    { isPrivate: false, staffOnly: true },
    { moderationStatus: 'pending' },
  ]
  const records = [
    ...flags,
    { isPublic: true, published: 1, visible: 'Yes', isArchived: false },
  ].map((values, i) => ({
    id: String(i),
    title: 'Example ' + i,
    authorName: 'Owner',
    visibility: 'public',
    ...values,
  }))
  await file('source/items.json', JSON.stringify(records))
  const original = await cli([...inspect('json'), '--write-map', 'initial.json'])
  assert.equal(original.meta.planning.status, 'needs_review')
  assert.equal(original.data.issueCounts.restricted_record, flags.length)
  assert.equal(original.data.issues.find((i) => i.code === 'restricted_record').field, 'is_public')
  const map = {
    version: 1,
    source: 'json:sample',
    targetBoardId: 'board_01h455vb4pex5vsknk084sn02q',
    columns: original.data.mappings,
    visibility: 'public',
  }
  assert.equal(map.columns.isPublic, 'ignore')
  await file('review.json', JSON.stringify(map))
  const checked = await cli([...inspect('json'), '--map', 'review.json'])
  assert.equal(checked.meta.planning.status, 'needs_review')
  assert.equal(checked.meta.planning.code, 'unsupported_selection')
  assert.equal(checked.data.issueCounts.restricted_record, flags.length)
  assert.equal(checked.data.readiness.ready, 1)
  assert.equal(checked.data.readiness.review, flags.length)
  assert.match(checked.meta.planning.message, /unrestricted posts/)
})

test('ambiguously repeated JSON fields and overflowing numbers cannot silently change an export', async (t) => {
  const { cli, file } = await sandbox(t)
  const sample = 'source/items.json'
  for (const conflicting of [
    '"isPublic":false,"isPublic":true',
    '"isPublic":false,"is\\u0050ublic":true',
    '"details":{"name":"First","name":"Second"}',
    '"id":1e309',
  ]) {
    await file(sample, '[{"author_name":"Name","title":"Private input",' + conflicting + '}]')
    const result = await cli(inspect('json'), { code: 1 })
    assert.equal(result.error.code, 'invalid_json')
    assert.doesNotMatch(JSON.stringify(result), /Private input|First|Second/)
  }
  const title = 'Text "field": {"extra":true}, ' + '\\'.repeat(10000)
  await file(
    sample,
    JSON.stringify(
      [1, 2].map((id) => ({ id, title: 'A:' + id, author_name: 'A', body: title.slice(0, 9000) }))
    )
  )
  const valid = await cli(inspect('json'))
  assert.equal(valid.data.readiness.ready, 2)
  await file(
    'lines.ndjson',
    '{"id":"1","title":"A","author_name":"A"}\n{"id":1,"id":2,"title":"B","author_name":"B"}'
  )
  const lines = await cli(['import', 'inspect', 'lines.ndjson'], { code: 1 })
  assert.equal(lines.error.code, 'invalid_json')
  assert.match(lines.error.message, /Duplicate JSON/)
})
