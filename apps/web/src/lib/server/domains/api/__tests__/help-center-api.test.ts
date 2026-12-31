/**
 * @vitest-environment node
 *
 * Help Center API Integration Tests
 *
 * Run with: API_KEY=qb_xxx bun run test help-center-api
 * Member-access tests need a non-admin MEMBER_API_KEY with help_center.manage.
 * To skip: SKIP_INTEGRATION=true bun run test
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  SKIP_INTEGRATION,
  MEMBER_API_KEY,
  api,
  apiWith,
  requireLiveApi,
  cleanupCreatedResources,
} from './api-integration.helpers'

interface HCTestState {
  testCategoryId: string | null
  testArticleId: string | null
  testPrincipalId: string | null
  createdIds: { articles: string[]; categories: string[] }
}

function createHCTestState(): HCTestState {
  return {
    testCategoryId: null,
    testArticleId: null,
    testPrincipalId: null,
    createdIds: { articles: [], categories: [] },
  }
}

const state = createHCTestState()

describe.skipIf(SKIP_INTEGRATION)('Help Center Articles API', () => {
  beforeAll(async () => {
    requireLiveApi()

    // Create a test category — requires admin role; fail loudly if key lacks it
    const { status: catStatus, data: catData } = await api('POST', '/help-center/categories', {
      name: `Test Category ${Date.now()}`,
      slug: `test-cat-${Date.now()}`,
    })
    if (catStatus !== 201) {
      throw new Error(
        `Help Center test setup failed: POST /help-center/categories returned ${catStatus}. ` +
          `API_KEY must have admin role to run these tests.`
      )
    }
    state.testCategoryId = (catData as { data: { id: string } }).data.id
    state.createdIds.categories.push(state.testCategoryId)

    // Get a team member principal for authorId tests — use the first result from
    // GET /principals (always a human admin/member, never a service principal)
    const { data: principalsData } = await api('GET', '/principals')
    const members = (principalsData as { data: Array<{ id: string }> })?.data ?? []
    state.testPrincipalId = members[0]?.id ?? null
    if (!state.testPrincipalId)
      throw new Error('Help Center API tests need a teammate to author articles')

    // Create a test article used by PATCH tests (created as admin to ensure it exists)
    const { status: artStatus, data: artData } = await api('POST', '/help-center/articles', {
      categoryId: state.testCategoryId,
      title: `Test Article ${Date.now()}`,
      // A workspace key acts as a service and must name a human author.
      authorId: state.testPrincipalId,
      content: 'Setup article for PATCH tests',
    })
    expect(artStatus, 'Help Center API test article setup').toBe(201)
    state.testArticleId = (artData as { data: { id: string } }).data.id
    state.createdIds.articles.push(state.testArticleId)
  })

  afterAll(async () => {
    await cleanupCreatedResources({
      'help-center/articles': state.createdIds.articles,
      'help-center/categories': state.createdIds.categories,
    })
  })

  describe('POST /help-center/articles', () => {
    it.skipIf(!MEMBER_API_KEY)('is accessible by team members (not admin-only)', async () => {
      const { status, data } = await apiWith(
        'POST',
        '/help-center/articles',
        {
          categoryId: state.testCategoryId,
          title: `Team Member Article ${Date.now()}`,
          authorId: state.testPrincipalId,
          content: 'Created by team member',
        },
        MEMBER_API_KEY
      )
      expect(status).toBe(201)
      const id = (data as { data: { id: string } }).data.id
      state.createdIds.articles.push(id)
    })

    it('creates article attributed to authorId when provided', async () => {
      const { status, data } = await api('POST', '/help-center/articles', {
        categoryId: state.testCategoryId,
        title: `Authored Article ${Date.now()}`,
        content: 'Article with explicit author',
        authorId: state.testPrincipalId,
      })
      expect(status).toBe(201)
      const article = (data as { data: { id: string; author: { id: string } | null } }).data
      state.createdIds.articles.push(article.id)
      expect(article.author?.id).toBe(state.testPrincipalId)
    })

    it('returns 400 for invalid authorId format', async () => {
      const { status } = await api('POST', '/help-center/articles', {
        categoryId: state.testCategoryId,
        title: 'Bad Author Article',
        content: 'Content',
        authorId: 'not_a_valid_typeid',
      })
      expect(status).toBe(400)
    })

    it('returns 400 for non-existent authorId', async () => {
      const { status } = await api('POST', '/help-center/articles', {
        categoryId: state.testCategoryId,
        title: 'Ghost Author Article',
        content: 'Content',
        // Valid TypeID format but doesn't exist in DB
        authorId: 'principal_01h455vb4pex5vsknk084sn02q',
      })
      expect(status).toBe(400)
    })
  })

  describe('PATCH /help-center/articles/:articleId', () => {
    it.skipIf(!MEMBER_API_KEY)('is accessible by team members (not admin-only)', async () => {
      const { status } = await apiWith(
        'PATCH',
        `/help-center/articles/${state.testArticleId}`,
        {
          title: 'Updated by Team Member',
        },
        MEMBER_API_KEY
      )
      expect(status).toBe(200)
    })

    it('reassigns author when authorId is provided', async () => {
      const { status, data } = await api('PATCH', `/help-center/articles/${state.testArticleId}`, {
        authorId: state.testPrincipalId,
      })
      expect(status).toBe(200)
      const article = (data as { data: { author: { id: string } | null } }).data
      expect(article.author?.id).toBe(state.testPrincipalId)
    })

    it('returns 400 for invalid authorId format', async () => {
      const { status } = await api('PATCH', `/help-center/articles/${state.testArticleId}`, {
        authorId: 'not_a_valid_typeid',
      })
      expect(status).toBe(400)
    })

    it('returns 400 for non-existent authorId', async () => {
      const { status } = await api('PATCH', `/help-center/articles/${state.testArticleId}`, {
        authorId: 'principal_01h455vb4pex5vsknk084sn02q',
      })
      expect(status).toBe(400)
    })
  })
})
