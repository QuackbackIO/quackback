/**
 * A comment posted with a status change tells followers only what the status
 * email and bell do not reach. A follower whose status email the workspace
 * turned off (the email switch, or the Feedback product) still gets the
 * comment email, exactly once; the Change status dialog does not count them.
 *
 * Real target builders over a real database (rolled back per test); only the
 * product flags and the email switch read are scripted.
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

const switches = vi.hoisted(() => ({ off: new Set<string>() }))
vi.mock('@/lib/server/domains/settings/settings.email-switches', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/settings/settings.email-switches')
  >()),
  isEmailPurposeOn: async (purpose: string) => !switches.off.has(purpose),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, postSubscriptions, posts, principal, user } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { getSubscriberTargets, statusEmailFollowerSummary } from '@/lib/server/events/targets'
import { dropSwitchedOffEmail } from '@/lib/server/events/email-switch-filter'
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

async function seedCommentWithStatusChange() {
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
  const event = {
    id: createId('event'),
    type: 'comment.created',
    timestamp: new Date().toISOString(),
    actor: { type: 'user', principalId: team.id, displayName: 'Tess' },
    data: {
      post: ref,
      comment: { id: createId('post_comment'), content: 'Planned for May' },
      postedWithStatusChange: true,
    },
  } as EventData
  return { ann, team, ref, event }
}

const emailTargets = (targets: Array<{ type: string }>) => targets.filter((t) => t.type === 'email')

describe.skipIf(!fixture.available)('comment posted with a status change, email switches', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    flags.feedback = true
    switches.off.clear()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('status email on: the status email carries it, the comment email is not duplicated', async () => {
    const { event } = await seedCommentWithStatusChange()
    expect(emailTargets(await getSubscriberTargets(event, CONTEXT))).toHaveLength(0)
  })

  it('status email switched off: the follower still gets the comment email once', async () => {
    const { ann, event } = await seedCommentWithStatusChange()
    switches.off.add('feedback.status_update')
    const emails = emailTargets(await getSubscriberTargets(event, CONTEXT))
    expect(emails).toHaveLength(1)
    expect(JSON.stringify(emails)).toContain(ann.email)
  })

  it('Feedback product off: no email is built; the status bell still carries the comment', async () => {
    const { event } = await seedCommentWithStatusChange()
    flags.feedback = false
    const targets = await getSubscriberTargets(event, CONTEXT)
    expect(emailTargets(targets)).toHaveLength(0)
    expect(targets).toHaveLength(0)
  })

  it('both status and comment emails switched off: no email is sent', async () => {
    const { event } = await seedCommentWithStatusChange()
    switches.off.add('feedback.status_update')
    switches.off.add('feedback.new_comment')
    const targets = await getSubscriberTargets(event, CONTEXT)
    expect(emailTargets(await dropSwitchedOffEmail(event.type, targets))).toHaveLength(0)
  })

  it('the dialog does not count followers when the status email switch is off', async () => {
    const { ref, team } = await seedCommentWithStatusChange()
    expect(await statusEmailFollowerSummary([ref.id], team.id)).toEqual({ people: 1, emails: 1 })
    switches.off.add('feedback.status_update')
    expect(await statusEmailFollowerSummary([ref.id], team.id)).toEqual({ people: 0, emails: 0 })
  })
})
