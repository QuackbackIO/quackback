import assert from 'node:assert/strict'
import { unique } from './common.mjs'

export async function roles({ cli, check, workspaceId }) {
  for (const [key, capability, noun] of [
    ['reader', 'articleRead', 'articles'],
    ['feedback', 'feedbackRead', 'posts'],
    ['chat', 'ticketRead', 'tickets'],
  ])
    await check(key + ' can read its own area', async () => {
      const { identity } = (await cli(['auth', 'status'], { key })).data
      assert.equal(identity.workspaceId, workspaceId)
      assert.equal(identity.capabilities[capability], true)
      assert.ok((await cli([noun, 'list'], { key })).data.length)
    })
  for (const [key, noun, scope] of [
    ['feedback', 'tickets', 'read:chat'],
    ...['posts', 'boards', 'members', 'statuses', 'tags', 'changelog'].map((name) => [
      'chat',
      name,
      'read:feedback',
    ]),
    ['reader', 'settings', 'read:settings'],
    ['settings', 'articles', 'read:article'],
    ['settings', 'categories', 'read:article'],
  ])
    await check(key + ' gets a clear scope error on ' + noun, async () => {
      const { error } = await cli([noun, 'list'], { key, code: 1 })
      assert.equal(error.code, 'missing_scope')
      assert.match(error.hint ?? error.message, new RegExp(scope))
    })
  for (const [noun, key, scope] of [
    ['posts', 'chat', 'read:feedback'],
    ['tickets', 'feedback', 'read:chat'],
    ['articles', 'feedback', 'read:article'],
    ['changelog', 'reader', 'read:feedback'],
    ['settings', 'feedback', 'read:settings'],
    ['api', 'reader', 'read:feedback'],
  ]) {
    await check('Scope guidance on ' + noun + ' get', async () => {
      const id =
        noun === 'settings'
          ? 'messenger'
          : noun === 'api'
            ? '/roadmaps'
            : (await cli([noun, 'list'])).data[0].id
      const { error } = await cli([noun, 'get', id], { key, code: 1 })
      assert.equal(error.code, 'missing_scope')
      assert.match(error.hint ?? error.message, new RegExp(scope))
    })
  }
  await check('Service identity and actual access agree', async () => {
    const key = 'automation'
    const { identity } = (await cli(['auth', 'status'], { key })).data
    assert.equal(identity.keyKind, 'workspace')
    assert.ok(identity.principalId)
    for (const capability of [
      'ticketRead',
      'importPosts',
      'importDrafts',
      'messengerChange',
      'changelogPublish',
    ])
      assert.equal(identity.capabilities[capability], true, capability)
    assert.equal((await cli(['tickets', 'list'], { key })).data.length, 2)
  })
  await check('Contributor role limits a scoped workspace key', async () => {
    const key = 'contributor'
    const { identity } = (await cli(['auth', 'status'], { key })).data
    assert.equal(identity.capabilities.ticketRead, false)
    assert.equal(identity.capabilities.feedbackRead, true)
    assert.equal((await cli(['posts', 'list'], { key })).data.length, 3)
    assert.equal((await cli(['tickets', 'list'], { key, code: 1 })).error.code, 'forbidden')
    assert.equal((await cli(['articles', 'list'], { key })).data.length, 1)
  })
  await check('Rejected token can be replaced without changing config', async () => {
    const env = { QUACKBACK_API_KEY: 'qb_' + 'f'.repeat(64) }
    await cli(['auth', 'status'], { env, code: 4 })
    assert.equal((await cli(['auth', 'status'])).data.status, 'verified')
  })
}

export async function publicdocs({ cli, check, articleId, categoryId }) {
  const key = 'reader'
  await check('Reader sees only public material and category counts', async () => {
    const publicArticles = (await cli(['articles', 'list'], { key })).data
    assert.deepEqual(
      publicArticles.map((r) => r.id),
      [articleId]
    )
    const categories = (await cli(['categories', 'list'], { key })).data
    assert.deepEqual(
      categories.map((r) => [r.id, r.articleCount]),
      [[categoryId, 1]]
    )
  })
  await check('Editor can select a draft or a private article', async () => {
    const draft = (await cli(['articles', 'list', '--status', 'draft'])).data
    assert.equal(draft.length, 1)
    const published = (await cli(['articles', 'list', '--status', 'published'])).data
    assert.equal(published.length, 2)
    for (const article of [...draft, ...published.filter((r) => r.id !== articleId)])
      assert.equal(
        (await cli(['articles', 'get', article.id], { key, code: 1 })).error.code,
        'forbidden'
      )
  })
  for (const search of [[], ['--search', 'absent']])
    await check(
      'Draft access is explicit ' +
        (search.length ? 'with no matches' : 'when public articles exist'),
      async () => {
        const result = await cli(['articles', 'list', '--status', 'draft', ...search], {
          key,
          code: 1,
        })
        assert.ok(
          ['draft_access_required', 'forbidden', 'missing_scope'].includes(result.error.code)
        )
      }
    )
}

export async function disabled({ cli, check }) {
  for (const key of ['admin', 'reader'])
    await check('Disabled Help Center is unavailable to ' + key, async () => {
      for (const noun of ['articles', 'categories'])
        assert.equal((await cli([noun, 'list'], { key, code: 1 })).error.code, 'not_found')
    })
  await check('Independent features remain available', async () => {
    assert.equal((await cli(['changelog', 'list'])).data.length, 3)
  })
}

export async function german({ cli, check, articleId, entryId }) {
  await check('Non-English default article', async () => {
    const list = await cli(['articles', 'list', '--fields', 'id,locale,category'])
    const article = list.data.find((row) => row.id === articleId)
    assert.equal(article.locale, 'de')
    assert.equal(typeof article.category.urlId, 'number')
    const { data } = await cli(['articles', 'get', articleId])
    assert.equal(data.locale, 'de')
  })
  await check('Non-English default release', async () => {
    const { data } = await cli(['changelog', 'get', entryId])
    assert.equal(data.language, 'de')
  })
}

export async function languages({ cli, check, articleId, entryId }) {
  for (const [requested, title, lang, fallback] of [
    ['fr', 'Premier guide', 'fr', false],
    ['es', 'First guide', 'en', true],
  ])
    await check('Article content for ' + requested, async () => {
      const { data } = await cli([
        'articles',
        'get',
        articleId,
        '--locale',
        requested,
        '--fields',
        'title,locale,requestedLocale,fallback',
      ])
      assert.deepEqual(data, { title, locale: lang, requestedLocale: requested, fallback })
    })
  for (const [requested, title, lang, fellBack] of [
    ['fr', 'Nouveautés', 'fr', false],
    ['es', 'Changes 0', 'en', true],
  ])
    await check('Release list and detail agree for ' + requested, async () => {
      const listing = await cli(['changelog', 'list', '--published', 'true', '--locale', requested])
      assert.equal(listing.data.length, 1)
      const detail = await cli(['changelog', 'get', entryId, '--locale', requested])
      for (const row of [listing.data[0], detail.data]) {
        assert.equal(row.title, title)
        assert.equal(row.language, lang)
        assert.equal(row.fellBack, fellBack)
      }
    })
  await check('Draft filtering distinguishes scheduled releases', async () => {
    const draft = await cli(['changelog', 'list', '--published', 'false'])
    assert.deepEqual(
      draft.data.map((r) => r.title),
      ['Changes 2']
    )
  })
}

export async function library({ cli, check }) {
  for (const [key, n] of [
    ['admin', 127],
    ['reader', 125],
  ]) {
    await check('Article search exhausts every visible match for ' + key, async () => {
      const args = ['articles', 'list', '--all', '--limit', '19']
      const unfiltered = await cli(args, { key })
      assert.equal(unfiltered.data.length, n)
      const result = await cli([...args, '--search', 'guide'], { key })
      assert.equal(result.meta.complete, true)
      assert.equal(result.meta.pagination.mode, 'cursor')
      assert.equal(result.meta.pagination.hasMore, false)
      assert.equal(result.data.length, n)
      assert.equal(unique(result.data), n)
      assert.deepEqual(result.data.map((r) => r.id).sort(), unfiltered.data.map((r) => r.id).sort())
    })
  }
}
