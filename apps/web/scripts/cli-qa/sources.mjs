import { strict as assert } from 'node:assert'
import { mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'

// Small synthetic exports. An explicit reader is important for single
// Markdown files that do not identify their provider in the content.
const inputs = {
  intermediate: {
    'posts.csv':
      'id,title,body,author_email\n1,Intermediate,Better offline mode,person@example.test\n',
  },
  'canny-ideas': {
    'ideas.csv':
      'Idea ID,Idea Title,Idea Creator Name,Insight Count,Company Count\n42,Offline,Sam,32,4\n',
  },
  featurebase: {
    'features.csv': 'id,title,author_name,board_name,upvote_count\n1,Filters,Terry,Features,10\n',
  },
  uservoice: {
    'suggestions.csv': 'suggestion_id,suggestion_title,author_name\n01,Keyboard shortcuts,Anna\n',
  },
  productboard: { 'features.csv': 'feature_id,feature_name,author_name\n42,Saved searches,Ash\n' },
  json: {
    'ideas.jsonl': { id: '1', title: 'Search tags', author_name: 'Jean', content: 'Find a tag.' },
  },
}
const guides = {
  markdown: { 'first.md': '# Overview\n\nReview your settings.\n' },
  docusaurus: {
    'docusaurus.config.js': "export default { title:'Project' }",
    'docs/intro.md': '# Introduction\n\nFind the docs.\n',
    'sidebars.json': { main: ['intro'] },
  },
  gitbook: {
    'SUMMARY.md': '# Summary\n\n* [Start](start.md)\n',
    'start.md': '# Starting a workspace\n\nCreate a project.\n',
  },
  mkdocs: {
    'mkdocs.yml': 'site_name: Help\nnav:\n  - Home: index.md\n',
    'docs/index.md': '# Product guide\n\nChoose an integration.\n',
  },
  readme: { '_order.yaml': '- setup\n', 'setup.md': '# Setup\n\nUse a workspace.\n' },
  fern: {
    'docs.yml': 'title: Documentation\n',
    'guide.mdx': '# Integrations\n\nRead the API guide.\n',
  },
  notion: {
    'Article 0c2fbe8504574f60bb38538ed4e07fbd.md': '# Feedback guide\n\nAdd a description.\n',
  },
  confluence: { 'Manual.md': '# Team manual\n\nReview the status.\n' },
}

async function savedSource(w, type, files) {
  for (const [relative, content] of Object.entries(files)) {
    const path = join(type, relative)
    await mkdir(dirname(join(w.dir, path)), { recursive: true })
    await w.file(path, content)
  }
  return ['import', 'inspect', type, '--from', type]
}

async function exercise(w, items, kind) {
  const { cli, file, read, boardId, authorId, categoryId, check } = w
  const feedback = kind === 'post'
  const before = (await cli([feedback ? 'posts' : 'articles', 'list', '--all'])).data.length
  for (const [type, files] of Object.entries(items)) {
    await check(type + ' local inspection, server plan, apply and reconciliation', async () => {
      const inspect = await savedSource(w, type, files)
      const draft = type + '.template.json',
        map = type + '.mapping.json',
        out = type + '.review.json'
      const { data } = await cli([...inspect, '--write-map', draft], { key: null })
      assert.equal(data.source.type, type)
      assert.equal(data.inventory[feedback ? 'posts' : 'articles'], 1)
      const template = await read(draft)
      const target = feedback
        ? { targetBoardId: boardId, boards: { Features: boardId } }
        : { authorId, targetCategoryId: categoryId }
      await file(map, { ...template, ...target, source: type + ':team' })
      const mapped = await cli([...inspect, '--map', map], { key: null })
      assert.equal(mapped.meta.planning.status, 'ready', mapped.meta.planning.message)
      const review = await cli(['import', 'plan', type, '--from', type, '--map', map, '--out', out])
      assert.equal(review.data.totals.create, 1)
      assert.equal(review.data.kind, kind)
      if (feedback)
        assert.equal(review.data.historicalVotes, 0, 'Requester and insight counts are not votes')
      else assert.equal(review.data.destination.visibility, 'draft')
      const id = (await cli(['import', 'apply', out, '--yes'])).data.runId
      assert.equal((await cli(['import', 'verify', id])).meta.matched, 1)
    })
  }
  await check(
    'All source namespaces coexist without duplicates or cross-source collisions',
    async () => {
      const list = await cli([feedback ? 'posts' : 'articles', 'list', '--all'])
      assert.equal(list.data.length, before + Object.keys(items).length)
      if (!feedback) assert.ok(list.data.every((article) => article.publishedAt === null))
    }
  )
}

export const feedbacksources = (w) => exercise(w, inputs, 'post')
export const docsources = (w) => exercise(w, guides, 'article')

export async function inventories(w) {
  const { cli, check } = w
  const examples = {
    html: {
      'page.html':
        '<!doctype html><html><head><title>Guide</title></head><body><article><h1>Guide</h1><p>Try a shortcut.</p></article></body></html>',
    },
    people: { 'people.csv': 'id,email,role\n01,employee@example.test,admin\n' },
    intercom: {
      'articles.json': {
        data: [
          {
            id: '12',
            title: 'Hello',
            default_locale: 'en',
            state: 'published',
            body: 'Guide',
            help_center_audience: 'everyone',
          },
        ],
        pages: { page: 1, total_pages: 1 },
      },
    },
    zendesk: {
      'articles.json': {
        articles: [
          {
            id: 123,
            title: 'Guide',
            section_id: 14,
            body: 'Text',
            locale: 'en',
            draft: false,
            user_segment_ids: [],
            permission_group_id: 123,
          },
        ],
      },
    },
    helpscout: {
      'detail.json': {
        article: {
          id: '12',
          name: 'Guide',
          status: 'published',
          collectionId: 'abc',
          text: 'Guide body',
        },
      },
    },
    crisp: {
      'pages.jsonl': {
        locale: 'en',
        legacy_id: '12',
        content: '# Guide',
        metadata: { title: 'Guide', state: { published: true } },
        path: 'guide.md',
      },
    },
  }
  for (const [type, files] of Object.entries(examples)) {
    await check(type + ' inspection describes its transfer limit', async () => {
      const args = await savedSource(w, type, files)
      const { data, meta } = await cli(args, { key: null })
      assert.equal(data.source.type, type)
      assert.equal(meta.offline, true)
      assert.equal(meta.uploaded, false)
      assert.equal(meta.planning.status, 'inventory_only')
      await cli([...args, '--write-map', type + '.json'], { key: null, code: 2 })
    })
  }
  await check('Every local reader has an explicit exercise in the suite', async () => {
    const catalog = await cli(['import', 'sources'], { key: null })
    const expected = catalog.data
      .filter((c) => c.support === 'inspect')
      .map((c) => c.id)
      .sort()
    const covered = [
      ...Object.keys(inputs),
      ...Object.keys(guides),
      ...Object.keys(examples),
      'csv',
      'canny',
      'mintlify',
      'quackback',
    ]
    assert.deepEqual(covered.sort(), expected)
  })
}
