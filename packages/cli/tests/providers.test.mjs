import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { sandbox } from './helpers.mjs'

const inspect = (from) => ['import', 'inspect', 'export', '--from', from]
test('Intercom exports count each locale once and keep publication separate from audience', async (t) => {
  const { file, cli } = await sandbox(t)
  const article = {
    id: '331',
    title: 'Secret title',
    default_locale: 'en',
    state: 'published',
    body: 'Hidden text',
    help_center_audience: 'everyone',
    translated_content: {
      type: 'article_translated_content',
      en: { title: 'Secret title', body: 'Hidden text', state: 'published' },
      fr: { title: 'Version FR', body: 'Bonjour', state: 'draft', help_center_audience: 'users' },
    },
  }
  await file(
    'export/articles.json',
    JSON.stringify({ data: [article], pages: { page: 1, total_pages: 1 } })
  )
  const result = await cli(inspect('intercom'))
  const inventory = result.data.inventory
  assert.equal(inventory.articles, 1)
  assert.equal(inventory.versions, 2)
  assert.equal(inventory.restrictedVersions, 1)
  assert.equal(inventory.drafts, 1)
  assert.equal(inventory.published, 1)
  assert.equal(result.meta.planning.status, 'inventory_only')
  assert.doesNotMatch(JSON.stringify(result), /Secret title|Hidden text|Bonjour/)
  await cli([...inspect('intercom'), '--write-map', 'blocked.json'], { code: 2 })
  await file(
    'export/articles.json',
    JSON.stringify({ data: [article], pages: { page: 1, total_pages: 2 } })
  )
  assert.equal((await cli(inspect('intercom'), { code: 11 })).data.issueCounts.missing_pages, 1)
})
test('Zendesk joins the source locale, checks translations and treats audience and editor IDs separately', async (t) => {
  const { file, cli } = await sandbox(t)
  const parent = {
    id: 123,
    title: 'Title',
    section_id: 14,
    body: 'Content',
    locale: 'en',
    draft: false,
    user_segment_ids: [],
    permission_group_id: 123,
  }
  await file('export/articles.json', JSON.stringify({ articles: [parent] }))
  await file(
    'export/translations.json',
    JSON.stringify({
      translations: [
        {
          id: 3,
          source_id: 123,
          source_type: 'Article',
          title: 'Title',
          body: 'Content',
          locale: 'en',
          draft: false,
        },
        {
          id: 5,
          source_id: 123,
          source_type: 'Article',
          title: 'Titel',
          body: 'Text',
          locale: 'de',
          draft: true,
          outdated: true,
        },
      ],
    })
  )
  const result = await cli(inspect('zendesk'))
  assert.equal(result.data.inventory.versions, 2)
  assert.equal(result.data.inventory.articles, 1)
  assert.equal(result.data.inventory.drafts, 1)
  assert.equal(result.data.inventory.outdatedVersions, 1)
  assert.equal(result.data.inventory.restrictedVersions, undefined)
  assert.equal(result.data.inventory.joinedReferences, 1)
})
test('Help Scout list references alone cannot pass as actual content', async (t) => {
  const { file, cli } = await sandbox(t)
  const ref = { id: '0001', name: 'Example', collectionId: 'abc', status: 'published' }
  await file(
    'export/list.json',
    JSON.stringify({ articles: { page: 1, pages: 1, count: 1, items: [ref] } })
  )
  const incomplete = await cli(inspect('helpscout'), { code: 11 })
  assert.equal(incomplete.data.issueCounts.missing_body, 1)
  assert.equal(incomplete.meta.complete, false)
  await file('export/article.json', JSON.stringify({ article: { ...ref, text: 'Actual body' } }))
  const result = await cli(inspect('helpscout'))
  assert.equal(result.data.inventory.versions, 1)
  assert.equal(result.data.inventory.joinedReferences, 1)
  assert.equal(result.data.issueCounts.missing_body, undefined)
})
test('Crisp keeps paths, language and previous IDs distinct', async (t) => {
  const { file, cli } = await sandbox(t)
  const page = {
    locale: 'en',
    legacy_id: 'abc',
    content: '# Body',
    metadata: { title: 'Article', state: { published: true } },
  }
  await file(
    'export/rows.jsonl',
    [
      { ...page, path: 'orders/guide.md' },
      { ...page, path: 'delivery/guide.md' },
    ]
      .map((v) => JSON.stringify(v))
      .join('\n')
  )
  const result = await cli(inspect('crisp'))
  assert.equal(result.data.inventory.articles, 2)
  assert.equal(result.data.inventory.legacyIds, 1)
  assert.equal(result.data.issueCounts.moved_article, 1)
  assert.doesNotMatch(JSON.stringify(result), /orders\/guide|delivery\/guide|# Body/)
})
test('directory inputs check account links without treating an email as permission to merge', async (t) => {
  const { file, cli } = await sandbox(t)
  await file(
    'export/people.csv',
    'id,email,role\n01,person@example.com,admin\n02,PERSON@example.com,user\n'
  )
  await file('export/companies.csv', 'id,name\nX,Company\n')
  await file('export/memberships.csv', 'user_id,company_id\n01,X\n02,X\n01,X\n')
  const result = await cli(['import', 'inspect', 'export'])
  assert.equal(result.data.source.type, 'people')
  assert.equal(result.data.coverage.uniqueMemberships, 2)
  assert.equal(result.data.inventory.ignoredAccessFields, 2)
  assert.equal(result.data.issueCounts.duplicate_membership, 1)
  assert.equal(result.data.issueCounts.duplicate_email, 1)
  assert.doesNotMatch(JSON.stringify(result), /person@example|admin/i)
  await file('export/memberships.csv', 'user_id,company_id\n01,Y\n')
  assert.equal((await cli(inspect('people'), { code: 1 })).data.issueCounts.orphan_membership, 1)
})
