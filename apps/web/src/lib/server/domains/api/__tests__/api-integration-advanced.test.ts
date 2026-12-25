/**
 * @vitest-environment node
 *
 * Advanced API Integration Tests (boundary conditions and proxy voting)
 *
 * These tests run against a live server and require:
 * 1. Dev server running: `bun run dev`
 * 2. Valid API key in database
 *
 * Run with: (cd apps/web && API_KEY=qb_xxx bun x vitest run src/lib/server/domains/api/__tests__/api-integration-advanced.test.ts)
 *
 * To skip these tests (CI without server): SKIP_INTEGRATION=true bun run test
 */

import { randomUUID } from 'node:crypto'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import {
  SKIP_INTEGRATION,
  api,
  createTestState,
  checkServerAndSetup,
  cleanupCreatedResources,
} from './api-integration.helpers'

const state = createTestState()

describe.skipIf(SKIP_INTEGRATION)('API Integration Tests - Advanced', () => {
  beforeAll(async () => {
    await checkServerAndSetup(state)
  })

  afterAll(async () => {
    await cleanupCreatedResources(state.createdIds)
  })

  describe('Boundary Conditions', () => {
    it('accepts max length title (200 chars)', async () => {
      const { status, data } = await api('POST', '/posts', {
        boardId: state.testBoardId,
        title: 'A'.repeat(200),
        content: 'Test content',
      })
      expect(status).toBe(201)
      state.createdIds.posts.push((data as { data: { id: string } }).data.id)
    })

    it('rejects title exceeding max length', async () => {
      const { status } = await api('POST', '/posts', {
        boardId: state.testBoardId,
        title: 'A'.repeat(201),
        content: 'Test content',
      })
      expect(status).toBe(400)
    })

    it('handles unicode in post title', async () => {
      const { status, data } = await api('POST', '/posts', {
        boardId: state.testBoardId,
        title: '🎉 Unicode Test 日本語 Ñoño',
        content: 'Testing unicode support',
      })
      expect(status).toBe(201)
      state.createdIds.posts.push((data as { data: { id: string } }).data.id)
    })
  })

  describe('Proxy Voting', () => {
    let voterPrincipalId: string
    beforeAll(async () => {
      const nonce = randomUUID()
      const externalId = 'proxy-vote-test-' + nonce
      const email = 'proxy-test-' + nonce + '@example.invalid'
      const { status, data } = await api('POST', '/users/identify', {
        externalId,
        name: 'Proxy Vote Test User',
        email,
      })
      // Only exercise and clean up a fresh synthetic identity owned by this run.
      expect(status).toBe(201)
      const voter = (data as { data: { created: boolean; principalId: string } }).data
      // Register the new principal even if a later response-field check fails.
      if (voter?.created === true && /^principal_[a-z0-9]{26}$/.test(voter.principalId)) {
        voterPrincipalId = voter.principalId
      }
      expect(voter).toMatchObject({ created: true, externalId, email })
      expect(voterPrincipalId).toBeTruthy()
    })

    const vote = (method: 'POST' | 'DELETE') =>
      api(method, `/posts/${state.testPostId}/vote/proxy`, { voterPrincipalId })

    // Each case can run on its own or after a previous successful vote.
    afterAll(async () => {
      if (!voterPrincipalId) return
      try {
        expect((await vote('DELETE')).status).toBe(204)
      } finally {
        await cleanupCreatedResources({ users: [voterPrincipalId] })
      }
    })

    it('POST /posts/:postId/vote/proxy requires voterPrincipalId', async () => {
      const { status } = await api('POST', `/posts/${state.testPostId}/vote/proxy`, {})
      expect(status).toBe(400)
    })

    it('POST /posts/:postId/vote/proxy rejects invalid post ID', async () => {
      const { status } = await api('POST', '/posts/invalid_id/vote/proxy', {
        voterPrincipalId: 'principal_01h455vb4pex5vsknk084sn02q',
      })
      expect(status).toBe(400)
    })

    it('POST /posts/:postId/vote/proxy adds a proxy vote', async () => {
      expect((await vote('DELETE')).status).toBe(204)
      const { status, data } = await vote('POST')
      expect(status).toBe(200)
      const result = (data as { data: { voted: boolean; voteCount: number } }).data
      expect(result.voted).toBe(true)
      expect(result).toHaveProperty('voteCount')
      expect(typeof result.voteCount).toBe('number')
    })

    it('POST /posts/:postId/vote/proxy is idempotent', async () => {
      expect((await vote('POST')).status).toBe(200)
      const { status, data } = await vote('POST')
      expect(status).toBe(200)
      const result = (data as { data: { voted: boolean } }).data
      expect(result.voted).toBe(false) // Already voted, no-op
    })

    it('DELETE /posts/:postId/vote/proxy removes the proxy vote', async () => {
      expect((await vote('POST')).status).toBe(200)
      const { status } = await vote('DELETE')
      expect(status).toBe(204)

      // DELETE returns 204 even for a no-op. Only a fresh vote proves removal.
      const again = await vote('POST')
      expect(again.status).toBe(200)
      expect(again.data).toMatchObject({ data: { voted: true } })
    })

    it('DELETE /posts/:postId/vote/proxy is safe when no vote exists', async () => {
      expect((await vote('DELETE')).status).toBe(204)
      const { status } = await vote('DELETE')
      expect(status).toBe(204)
    })

    it('DELETE /posts/:postId/vote/proxy requires voterPrincipalId', async () => {
      const { status } = await api('DELETE', `/posts/${state.testPostId}/vote/proxy`, {})
      expect(status).toBe(400)
    })
  })
})
