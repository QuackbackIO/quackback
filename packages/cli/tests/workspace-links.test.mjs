import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox } from './helpers.mjs'
import { zip } from './zip.mjs'

// These exports have accurate manifest counts. Identifiers refer to other
// rows within this archive, never to records in a connected workspace.
function nativeArchive(changes = {}, counts = {}) {
  const csv = {
    boards: 'id,slug\nB,board\n',
    statuses: 'id,name\n',
    tags: 'id,name\n',
    posts: 'id,title\nP,First\n',
    post_comments: 'id,post_id,parent_id,content\nC2,P,C1,Reply\nC1,P,,Parent\n',
    post_votes: 'id,post_id\nV,P\n',
    users: 'email,lifecycle\n',
    companies: 'name,domain\n',
    changelog: 'id,title\nL,First\n',
    changelog_translations: 'id,changelog_entry_id,locale\nT,L,es\n',
    kb_articles: 'id,title\n',
    ...changes,
  }
  const files = { 'snapshot/conversations.jsonl': '' }
  const entities = { conversations: 0 }
  for (const [key, text] of Object.entries(csv)) {
    const name = key.replace(/^changelog(_translations)?$/, (_, suffix) =>
      suffix ? 'changelog_entry_translations' : 'changelog_entries'
    )
    entities[name] = text.trimEnd().split('\n').length - 1
    files['snapshot/' + key + '.csv'] = text
  }
  Object.assign(entities, counts)
  files['snapshot/manifest.json'] = JSON.stringify({
    generator: 'quackback',
    format_version: 1,
    entities,
  })
  return zip(files)
}
async function probe(t, changes, counts) {
  const { cli, file } = await sandbox(t)
  await file('generated.zip', nativeArchive(changes, counts))
  return (flags = [], code = 0) =>
    cli(['import', 'inspect', 'generated.zip', '--from', 'quackback', ...flags], { code })
}

test('native inventory resolves comments in either order and keeps empty tables valid', async (t) => {
  const read = await probe(t)
  const r = await read()
  assert.deepEqual(r.data.issues, [])
  assert.equal(r.data.inventory.post_comments, 2)
  assert.equal(r.data.readiness.ready, 12)
  assert.equal(r.data.coverage.restore, 'inventory only')
  assert.equal(r.meta.uploaded, false)
})

test('counts can match while deleted parents leave feedback and release links unresolved', async (t) => {
  const read = await probe(t, {
    post_comments:
      'id,post_id,parent_id,content\nC1,private-post-id,,First\nC2,P,private-comment-id,Child\n',
    post_votes: 'id,post_id\nV,private-post-id\n',
    changelog_translations: 'id,changelog_entry_id,locale\nT,private-release-id,es\n',
  })
  const r = await read()
  assert.deepEqual(r.data.issueCounts, {
    missing_post_reference: 2,
    missing_comment_reference: 1,
    missing_changelog_reference: 1,
  })
  assert.deepEqual(
    r.data.issues.map(({ file, row, field }) => [file, row, field]),
    [
      ['snapshot/post_comments.csv', 2, 'post_id'],
      ['snapshot/post_comments.csv', 3, 'parent_id'],
      ['snapshot/post_votes.csv', 2, 'post_id'],
      ['snapshot/changelog_translations.csv', 2, 'changelog_entry_id'],
    ]
  )
  assert.equal(
    r.data.issues.every((i) => i.severity === 'warning'),
    true
  )
  assert.equal(r.data.readiness.review, 3)
  assert.equal(r.data.readiness.blocked, 0)
  assert.equal(r.data.inventory.post_votes, 1)
  assert.equal(r.meta.offline, true)
  assert.equal(r.meta.complete, true)
  const text = (await read(['--human'])).stdout
  assert.match(text, /referenced post.+posts\.csv/)
  assert.match(text, /parent comment.+post_comments\.csv/)
  assert.doesNotMatch(JSON.stringify(r) + text, /private-(post|comment|release)-id/)
})

test('an empty parent dataset differs from an older export without a link column', async (t) => {
  const old = await probe(t, {
    posts: 'title,content\nFirst,Body\n',
    post_comments: 'post_id,content\nP,Body\n',
  })
  assert.deepEqual((await old()).data.issues, [])
  const empty = await probe(t, { posts: 'id,title\n' })
  assert.deepEqual((await empty()).data.issueCounts, { missing_post_reference: 3 })
})

test('missing parents retain exact totals above the issue sample cap', async (t) => {
  const read = await probe(t, {
    post_votes:
      'id,post_id\n' +
      Array.from({ length: 507 }, (_, i) => 'V' + i + ',lost-' + i + '\n').join(''),
  })
  const r = await read()
  assert.equal(r.data.issueCounts.missing_post_reference, 507)
  assert.equal(r.data.issues.length, 100)
  assert.equal(r.data.issuesTruncated, true)
  assert.equal(r.data.readiness.review, 1)
})

test('a link warning cannot override a wrong manifest count', async (t) => {
  const read = await probe(t, { post_votes: 'id,post_id\nV,Missing\n' }, { post_votes: 2 })
  const r = await read([], 11)
  assert.equal(r.error.code, 'incomplete_scan')
  assert.equal(r.data.issueCounts.count_mismatch, 1)
  assert.equal(r.data.issueCounts.missing_post_reference, 1)
  assert.equal(r.data.readiness.blocked, 1)
})
