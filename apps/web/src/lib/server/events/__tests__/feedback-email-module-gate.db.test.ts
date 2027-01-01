/**
 * Feedback emails follow the Feedback product: with it off, a status change,
 * a new comment, a post or comment mention and a moderation decision send no
 * email, while the in-app bell for each is unchanged. With it on, each email
 * target is there.
 *
 * Real target builders over a real database (rolled back per test); only the
 * product flags are scripted.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PostId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

const flags = vi.hoisted(() => ({ feedback: true }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()
  const { DEFAULT_FEATURE_FLAGS } = await import('@/lib/shared/types/settings')
  return {
    ...actual,
    getFeatureFlags: async () => ({ ...DEFAULT_FEATURE_FLAGS, ...flags }),
  }
})

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, postSubscriptions, posts, principal, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import {
  getMentionTargets,
  getModerationDecisionTargets,
  getSubscriberTargets,
} from '@/lib/server/events/targets'
import { statusChangeCommentText } from '@/lib/server/domains/comments/comment.announce'
import type { EventData } from '@/lib/server/events/types'

const fixture = await createDbTestFixture()

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const CONTEXT = { workspaceName: 'Acme', portalBaseUrl: 'http://localhost:3100', logoUrl: null }

async function seedPerson(role: 'admin' | 'user', name: string) {
  const userId = createId('user') as UserId
  const id = createId('principal') as PrincipalId
  const email = `${name.toLowerCase()}-${suffix()}@example.com`
  await testDb.insert(user).values({ id: userId, name, email })
  await testDb
    .insert(principal)
    .values({ id, userId, role, type: 'user', displayName: name, createdAt: new Date() })
  return { id, email }
}

async function seed() {
  const ann = await seedPerson('user', 'Ann')
  const team = await seedPerson('admin', 'Tess')
  const [board] = await testDb
    .insert(boards)
    .values({ slug: `ideas-${suffix()}`, name: 'Ideas', access: DEFAULT_BOARD_ACCESS })
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({ boardId: board.id, title: 'Dark mode', content: 'Please', principalId: ann.id })
    .returning()
  await testDb
    .insert(postSubscriptions)
    .values({ postId: post.id, principalId: ann.id, reason: 'author' })
  const ref = { id: post.id as PostId, title: post.title, boardId: board.id, boardSlug: board.slug }
  return { ann, team, post, board, ref }
}

const types = (targets: Array<{ type: string }>) => targets.map((t) => t.type).sort()
const actorOf = (team: { id: PrincipalId }) =>
  ({ type: 'user', principalId: team.id, displayName: 'Tess' }) as const

describe.skipIf(!fixture.available)('feedback emails follow the Feedback product', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    flags.feedback = true
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('status change: the bell stays, the email goes when Feedback is off', async () => {
    const { ann, team, ref } = await seed()
    const event = {
      id: createId('event'),
      type: 'post.status_changed',
      timestamp: new Date().toISOString(),
      actor: actorOf(team),
      data: { post: ref, previousStatus: 'Open', newStatus: 'Planned' },
    } as EventData

    expect(types(await getSubscriberTargets(event, CONTEXT))).toEqual(['email', 'notification'])
    flags.feedback = false
    const off = await getSubscriberTargets(event, CONTEXT)
    expect(types(off)).toEqual(['notification'])
    expect(JSON.stringify(off)).toContain(ann.id)
  })

  it('keeps whole code points in status comments and both comment job payloads', async () => {
    const { team, ref } = await seed()
    const excerpt = 'a'.repeat(996) + '🦆'
    const text = await statusChangeCommentText(
      { principalId: team.id },
      { content: excerpt + ' more' }
    )
    expect.soft(text.excerpt).toBe(excerpt + '...')
    const prefix = 'a'.repeat(196) + '🦆'
    const event = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: actorOf(team),
      data: { post: ref, comment: { id: createId('post_comment'), content: prefix + ' more' } },
    } as EventData
    const targets = await getSubscriberTargets(event, CONTEXT)
    expect(targets.map((t) => t.config.commentPreview)).toEqual([prefix + '...', prefix + '...'])
  })

  it('new comment: the bell stays, the email goes when Feedback is off', async () => {
    const { team, ref } = await seed()
    const event = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: actorOf(team),
      data: { post: ref, comment: { id: createId('post_comment'), content: 'On it' } },
    } as EventData

    expect(types(await getSubscriberTargets(event, CONTEXT))).toEqual(['email', 'notification'])
    flags.feedback = false
    expect(types(await getSubscriberTargets(event, CONTEXT))).toEqual(['notification'])
  })

  it.each(['post.mentioned', 'comment.mentioned'] as const)(
    '%s: the bell stays, the email goes when Feedback is off',
    async (type) => {
      const { ann, team, ref } = await seed()
      const event = {
        id: createId('event'),
        type,
        timestamp: new Date().toISOString(),
        actor: actorOf(team),
        data: {
          postId: ref.id,
          postTitle: ref.title,
          postUrl: `http://localhost:3100/b/${ref.boardSlug}/posts/${ref.id}`,
          mentionedPrincipalId: ann.id,
          mentioningPrincipalId: team.id,
          excerpt: 'Hello',
          ...(type === 'comment.mentioned'
            ? { commentId: createId('post_comment'), isPrivate: false }
            : {}),
        },
      } as unknown as EventData

      expect(types(await getMentionTargets(event, CONTEXT))).toEqual(['email', 'notification'])
      flags.feedback = false
      expect(types(await getMentionTargets(event, CONTEXT))).toEqual(['notification'])
    }
  )

  it.each(['post.approved', 'comment.approved'] as const)(
    '%s: the bell stays, the email goes when Feedback is off',
    async (type) => {
      const { ann, team, ref, board } = await seed()
      const event = {
        id: createId('event'),
        type,
        timestamp: new Date().toISOString(),
        actor: actorOf(team),
        data: {
          postId: ref.id,
          postTitle: ref.title,
          boardId: board.id,
          boardSlug: board.slug,
          authorPrincipalId: ann.id,
          moderatorPrincipalId: team.id,
          submittedAt: new Date().toISOString(),
          ...(type === 'comment.approved' ? { commentId: createId('post_comment') } : {}),
        },
      } as unknown as EventData

      expect(types(await getModerationDecisionTargets(event, CONTEXT))).toEqual([
        'email',
        'notification',
      ])
      flags.feedback = false
      expect(types(await getModerationDecisionTargets(event, CONTEXT))).toEqual(['notification'])
    }
  )
})
