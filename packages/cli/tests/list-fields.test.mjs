import assert from 'node:assert/strict'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const lists = {
  boards: ['board', 'id,name,slug,audience,postCount'],
  statuses: ['post_status', 'id,name,slug,isDefault'],
  tags: ['post_tag', 'id,name,isPublic'],
  members: ['principal', 'id,name,role'],
  posts: ['post', 'id,title,voteCount,commentCount,boardName'],
  tickets: ['ticket', 'id,reference,title,stage,priority'],
  articles: ['article', 'id,title,slug,publishedAt'],
  categories: ['kb_category', 'id,name,parentId,articleCount'],
  changelog: ['changelog', 'id,title,publishedAt'],
}
const page = (row) => ({
  data: [row],
  meta: { pagination: { hasMore: false, cursor: null, searchMode: 'keyword' } },
})

test('all nine list schemas and offline help describe the fields returned by default', async (t) => {
  const { cli } = await sandbox(t)
  const catalogue = []
  for (const group of Object.keys(lists)) catalogue.push(...(await cli(['commands', group])).data)
  const declared = catalogue.filter((spec) => spec.output.defaultFields)
  assert.deepEqual(
    declared.map((spec) => spec.path.join(' ')).sort(),
    Object.keys(lists)
      .map((noun) => noun + ' list')
      .sort()
  )
  let row
  const { env, calls } = await mock(t, (_, send) => send(page(row)))
  for (const { path, output } of declared) {
    const [prefix, selection] = lists[path[0]]
    const expected = selection.split(',')
    assert.deepEqual(output.defaultFields, expected)
    assert.ok(expected.every((name) => output.fields.includes(name)))
    assert.ok(output.fields.length > expected.length)
    const help = await cli([...path, '--help', '--json'])
    assert.ok(
      help.data.help
        .replace(/\s+/g, ' ')
        .includes('default fields are ' + expected.join(', ') + '.'),
      path[0]
    )
    row = Object.fromEntries(output.fields.map((name) => [name, null]))
    row.id = prefix + '_' + suffix
    const result = await cli(path, { env })
    assert.deepEqual(result.meta.fields, expected)
    assert.deepEqual(Object.keys(result.data[0]), expected)
  }
  assert.equal(calls.length, 9)
})

test('localized changelog defaults and explicit fields agree with command discovery', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) =>
    send(
      page({
        id: 'changelog_' + suffix,
        title: 'Update',
        publishedAt: null,
        language: 'fr',
        fellBack: false,
        content: 'Details',
      })
    )
  )
  const args = ['changelog', 'list']
  const { output } = (await cli(['commands', ...args])).data
  assert.deepEqual(output.defaultFieldsWithLocale, [
    ...output.defaultFields,
    'language',
    'fellBack',
  ])
  const translated = await cli([...args, '--locale', 'fr'], { env })
  assert.deepEqual(translated.meta.fields, output.defaultFieldsWithLocale)
  assert.deepEqual(Object.keys(translated.data[0]), output.defaultFieldsWithLocale)
  const selected = await cli([...args, '--locale', 'fr', '--fields', 'title,language'], { env })
  assert.deepEqual(selected.data, [{ title: 'Update', language: 'fr' }])
  assert.deepEqual(selected.meta.fields, ['title', 'language'])
  const help = await cli(['commands', ...args, '--human'])
  assert.match(
    help.stdout.replace(/\s+/g, ' '),
    /--locale, the defaults also include language and fellBack/
  )
})

test('compact post headings fit common terminal widths and preserve explicit fields and JSON', async (t) => {
  const { cli, file } = await sandbox(t)
  const post = {
    id: 'post_' + suffix,
    title: 'Support multiple teams for review and approval of feedback',
    boardName: 'Customer feedback and feature requests',
    voteCount: 12345,
    commentCount: 50,
  }
  const { env } = await mock(t, (_, send) => send(page(post)))
  const list = ['posts', 'list']
  for (const width of [40, 80, 100, 140]) {
    const setup = await file(
      'width.cjs',
      `Object.defineProperty(process.stdout, 'columns', {value: ${width}})`
    )
    const { stdout } = await cli([...list, '--human'], {
      env: { ...env, NODE_OPTIONS: '--require "' + setup + '"' },
    })
    const lines = stdout.trimEnd().split('\n')
    assert.ok(
      lines.every((line) => line.length <= width),
      stdout
    )
    assert.ok(stdout.includes(post.id))
    assert.match(stdout, /12345/)
    if (width >= 80) {
      assert.equal(lines.length, 2, stdout)
      assert.match(lines[0], /^id +title +votes +comments +board$/)
      assert.match(lines[1], /Support multiple/)
    }
  }
  const explicit = await cli([...list, '--fields', 'id,voteCount,commentCount', '--human'], { env })
  assert.match(explicit.stdout, /id +voteCount +commentCount/)
  const json = await cli(list, { env })
  assert.deepEqual(json.data, [post])
  assert.deepEqual(json.meta.fields, lists.posts[1].split(','))
})

test('wide characters and missing board names keep one row per post', async (t) => {
  const { cli } = await sandbox(t)
  const first = {
    id: 'post_' + suffix,
    title: 'Review the feature request before release',
    voteCount: 9,
    commentCount: 11,
  }
  const second = {
    ...first,
    id: 'post_' + suffix.slice(0, -1) + 'r',
    boardName: '製品改善の提案と質問',
  }
  const { env } = await mock(t, (_, send) => send({ ...page(null), data: [first, second] }))
  const { stdout } = await cli(['posts', 'list', '--human'], { env })
  const lines = stdout.trimEnd().split('\n')
  assert.equal(lines.length, 3)
  assert.ok(lines[1].includes(first.id))
  assert.ok(lines[2].includes(second.id))
  assert.equal(lines[0].indexOf('board'), lines[2].indexOf('製'))
  assert.ok(lines[2].replace(/[製品改善の提案と質問]/g, 'xx').length <= 80)
  assert.ok(lines[2].endsWith('…'))
  const json = await cli(['posts', 'list'], { env })
  assert.deepEqual(json.data, [first, second])
})
