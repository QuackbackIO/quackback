/**
 * Emails about posts and comments list their files: each one's name, size and
 * stable link, absolute on the feedback section's address (the same address
 * the email's own post link uses). A stable link is checked on every request,
 * so a recipient without access gets a 404; no storage link or read token is
 * ever put in an email.
 *
 * A new comment's files come from its event (which only fires once the comment
 * is published). The comment posted with a status change and the post or
 * comment someone is mentioned in are read from the database, and named only
 * while that post or comment is published, as its body is.
 *
 * Real database (rolled back per test): targets resolved by the real builders,
 * then sent through the email hook. The email package is the double: each
 * sender records what it was asked to send.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import {
  createId,
  type PostCommentId,
  type PostId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))

const sent = vi.hoisted(() => [] as Array<{ kind: string; to: string; opts: unknown }>)
vi.mock('@quackback/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@quackback/email')>()
  const record = (kind: string) => async (opts: { to: string }) => {
    sent.push({ kind, to: opts.to, opts })
    return { sent: true }
  }
  return {
    ...actual,
    sendStatusChangeEmail: record('status'),
    sendNewCommentEmail: record('comment'),
    sendPostMentionEmail: record('mention'),
  }
})

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  boards,
  eq,
  postComments,
  postSubscriptions,
  posts,
  principal,
  user,
} from '@/lib/server/db'
import type { ConversationAttachment } from '@/lib/server/db'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { getMentionTargets, getSubscriberTargets } from '@/lib/server/events/targets'
import { commentFileLinksForEmail } from '@/lib/server/events/email-file-links'
import { allOnPrimary } from '@/lib/shared/section-links'
import { emailHook } from '@/lib/server/events/handlers/email'
import type {
  CommentCreatedEvent,
  CommentMentionedEvent,
  EventAttachment,
  PostMentionedEvent,
  PostStatusChangedEvent,
} from '@/lib/server/events/types'
import type { HookTarget } from '@/lib/server/events/hook-types'
import type { EmailFileLink } from '@quackback/email'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ a: posts.attachments, b: postComments.attachments })
      .from(postComments)
      .innerJoin(posts, eq(posts.id, postComments.postId))
      .limit(0)
  },
})

// Outside the skip below: in CI a database that is missing, or lacks the
// attachment columns, fails here instead of quietly skipping every test.
it.skipIf(!process.env.CI && !fixture.available)(
  'runs against a database that has the attachment columns',
  () => {
    expect(fixture.available).toBe(true)
  }
)

const PORTAL = 'http://localhost:3100'
const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const CONTEXT = { workspaceName: 'Acme', portalBaseUrl: PORTAL, logoUrl: null }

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

/** A stored attachment snapshot as a post or comment keeps it. */
function stored(name: string, size = 2048): ConversationAttachment & { fileId: string } {
  const fileId = createId('file')
  return {
    fileId,
    name,
    contentType: 'text/plain',
    size,
    family: 'text',
    // What the row once held: a storage link with a read token. Never emailed.
    url: `https://bucket.example/attachments/${fileId}.txt?read=secret-token`,
  }
}

async function seedPost(attachments: ConversationAttachment[] = []) {
  const ann = await seedPerson('user', 'Ann')
  const vic = await seedPerson('user', 'Vic')
  const tess = await seedPerson('admin', 'Tess')
  const [board] = await testDb
    .insert(boards)
    .values({ slug: `ideas-${suffix()}`, name: 'Ideas', access: DEFAULT_BOARD_ACCESS })
    .returning()
  const [post] = await testDb
    .insert(posts)
    .values({
      boardId: board.id,
      title: 'Dark mode',
      content: 'Please',
      principalId: ann.id,
      attachments,
    })
    .returning()
  await testDb.insert(postSubscriptions).values([
    { postId: post.id, principalId: ann.id, reason: 'author' },
    { postId: post.id, principalId: vic.id, reason: 'vote' },
  ])
  const ref = { id: post.id as PostId, title: post.title, boardId: board.id, boardSlug: board.slug }
  return { ann, vic, tess, ref }
}

async function seedComment(
  postId: PostId,
  principalId: PrincipalId,
  attachments: ConversationAttachment[],
  moderationState: 'published' | 'pending' = 'published',
  extra: { isPrivate?: boolean; deletedAt?: Date } = {}
) {
  const [row] = await testDb
    .insert(postComments)
    .values({
      postId,
      principalId,
      content: 'See attached',
      attachments,
      moderationState,
      ...extra,
    })
    .returning()
  return row
}

async function send(event: Parameters<typeof emailHook.run>[0], targets: HookTarget[]) {
  for (const t of targets.filter((x) => x.type === 'email')) {
    await emailHook.run(event, t.target, t.config)
  }
  return sent
}

/** The files each email was asked to list, by recipient. */
function filesByRecipient<T>(kind: string, pick: (opts: never) => T): Record<string, T> {
  return Object.fromEntries(
    sent.filter((s) => s.kind === kind).map((s) => [s.to, pick(s.opts as never)])
  )
}

function expectNoToken(targets: HookTarget[]) {
  const all = JSON.stringify({ targets, sent })
  expect(all).not.toContain('read=')
  expect(all).not.toContain('bucket.example')
}

describe.skipIf(!fixture.available)('post and comment emails list their files', () => {
  beforeEach(fixture.begin)
  beforeEach(() => {
    sent.length = 0
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('a new comment email names each file with its stable absolute link', async () => {
    const { ann, vic, tess, ref } = await seedPost()
    const commentId = createId('post_comment')
    const files: EventAttachment[] = [
      {
        fileId: 'file_a',
        name: 'logs.txt',
        contentType: 'text/plain',
        size: 2048,
        family: 'text',
        url: `/api/files/comment/${commentId}/file_a`,
      },
      {
        fileId: 'file_b',
        name: 'trace.zip',
        contentType: 'application/zip',
        size: 3 * 1024 * 1024,
        family: 'archive',
        url: `/api/files/comment/${commentId}/file_b`,
      },
    ]
    const event: CommentCreatedEvent = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: { post: ref, comment: { id: commentId, content: 'On it', attachments: files } },
    }

    const targets = await getSubscriberTargets(event, CONTEXT)
    await send(event, targets)

    const expected: EmailFileLink[] = [
      {
        name: 'logs.txt',
        sizeLabel: '2 KB',
        url: `${PORTAL}/api/files/comment/${commentId}/file_a`,
      },
      {
        name: 'trace.zip',
        sizeLabel: '3 MB',
        url: `${PORTAL}/api/files/comment/${commentId}/file_b`,
      },
    ]
    expect(filesByRecipient('comment', (o: { attachments?: unknown }) => o.attachments)).toEqual({
      [ann.email]: expected,
      [vic.email]: expected,
    })
    expectNoToken(targets)
  })

  it('a link in the event that is not a stable link is never emailed', async () => {
    const { ann, tess, ref } = await seedPost()
    const commentId = createId('post_comment')
    const event: CommentCreatedEvent = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        comment: {
          id: commentId,
          content: 'On it',
          attachments: [
            {
              fileId: 'file_a',
              name: 'logs.txt',
              contentType: 'text/plain',
              size: 10,
              family: 'text',
              url: 'https://bucket.example/files/x.txt?read=secret-token',
            },
          ],
        },
      },
    }
    const targets = await getSubscriberTargets(event, CONTEXT)
    await send(event, targets)
    expect(
      filesByRecipient('comment', (o: { attachments?: unknown }) => o.attachments)[ann.email]
    ).toBeUndefined()
    expectNoToken(targets)
  })

  it(`lists at most 10 of a comment's files`, async () => {
    const { ann, tess, ref } = await seedPost()
    const commentId = createId('post_comment')
    const files: EventAttachment[] = Array.from({ length: 12 }, (_, i) => ({
      fileId: `file_${i}`,
      name: `f${i}.txt`,
      contentType: 'text/plain',
      size: 1,
      family: 'text',
      url: `/api/files/comment/${commentId}/file_${i}`,
    }))
    const event: CommentCreatedEvent = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: { post: ref, comment: { id: commentId, content: 'Lots', attachments: files } },
    }
    await send(event, await getSubscriberTargets(event, CONTEXT))
    const listed = filesByRecipient('comment', (o: { attachments?: EmailFileLink[] }) =>
      o.attachments?.map((a) => a.name)
    )[ann.email]
    expect(listed).toEqual(files.slice(0, 10).map((f) => f.name))
  })

  it('lists the files of the comment posted with a status change, read from the comment', async () => {
    const { ann, tess, ref } = await seedPost()
    const file = stored('plan.pdf', 1024)
    const comment = await seedComment(ref.id, tess.id, [file])
    const event: PostStatusChangedEvent = {
      id: createId('event'),
      type: 'post.status_changed',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        previousStatus: 'Open',
        newStatus: 'Planned',
        comment: { id: comment.id, authorName: 'Tess', excerpt: 'See attached' },
      },
    }

    const targets = await getSubscriberTargets(event, CONTEXT)
    await send(event, targets)

    expect(
      filesByRecipient('status', (o: { comment?: { attachments?: unknown } }) => o.comment)[
        ann.email
      ]
    ).toEqual({
      authorName: 'Tess',
      text: 'See attached',
      attachments: [
        {
          name: 'plan.pdf',
          sizeLabel: '1 KB',
          url: `${PORTAL}/api/files/comment/${comment.id}/${file.fileId}`,
        },
      ],
    })
    expectNoToken(targets)
  })

  it('a status comment with files and no text still lists its files', async () => {
    const { ann, tess, ref } = await seedPost()
    const file = stored('photo-only.png', 1024)
    const comment = await seedComment(ref.id, tess.id, [file])
    const event: PostStatusChangedEvent = {
      id: createId('event'),
      type: 'post.status_changed',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        previousStatus: 'Open',
        newStatus: 'Planned',
        comment: { id: comment.id, authorName: 'Tess', excerpt: '' },
      },
    }

    await send(event, await getSubscriberTargets(event, CONTEXT))

    expect(
      filesByRecipient(
        'status',
        (o: { comment?: { attachments?: EmailFileLink[] } }) => o.comment?.attachments
      )[ann.email]?.map((a) => a.name)
    ).toEqual(['photo-only.png'])
  })

  it("a pending comment's files are not emailed to followers", async () => {
    const { ann, vic, tess, ref } = await seedPost()
    const comment = await seedComment(ref.id, tess.id, [stored('held.txt')], 'pending')
    const event: PostStatusChangedEvent = {
      id: createId('event'),
      type: 'post.status_changed',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        previousStatus: 'Open',
        newStatus: 'Planned',
        comment: { id: comment.id, authorName: 'Tess', excerpt: 'See attached' },
      },
    }

    const targets = await getSubscriberTargets(event, CONTEXT)
    await send(event, targets)

    const listed = filesByRecipient(
      'status',
      (o: { comment?: { attachments?: unknown } }) => o.comment?.attachments
    )
    expect(Object.keys(listed).sort()).toEqual([ann.email, vic.email].sort())
    expect(Object.values(listed)).toEqual([undefined, undefined])
    expect(JSON.stringify(sent)).not.toContain('held.txt')
  })

  it('a post mention email lists the post files', async () => {
    const file = stored('spec.txt', 512)
    const { ann, tess, ref } = await seedPost([file])
    const event: PostMentionedEvent = {
      id: createId('event'),
      type: 'post.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        postId: ref.id,
        postTitle: ref.title,
        postUrl: `${PORTAL}/b/${ref.boardSlug}/posts/${ref.id}`,
        mentionedPrincipalId: ann.id,
        mentioningPrincipalId: tess.id,
        excerpt: '@Ann have a look',
      },
    }

    const targets = await getMentionTargets(event, CONTEXT)
    await send(event, targets)

    expect(
      filesByRecipient('mention', (o: { attachments?: unknown }) => o.attachments)[ann.email]
    ).toEqual([
      {
        name: 'spec.txt',
        sizeLabel: '512 B',
        url: `${PORTAL}/api/files/post/${ref.id}/${file.fileId}`,
      },
    ])
    expectNoToken(targets)
  })

  it("a comment mention email lists the comment's files, and none while the comment is pending", async () => {
    const { ann, tess, ref } = await seedPost()
    const shown = await seedComment(ref.id, tess.id, [stored('shown.txt')])
    const held = await seedComment(ref.id, tess.id, [stored('held.txt')], 'pending')
    const mention = (commentId: string): CommentMentionedEvent => ({
      id: createId('event'),
      type: 'comment.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        postId: ref.id,
        postTitle: ref.title,
        postUrl: `${PORTAL}/b/${ref.boardSlug}/posts/${ref.id}`,
        mentionedPrincipalId: ann.id,
        mentioningPrincipalId: tess.id,
        excerpt: '@Ann',
        commentId,
        isPrivate: false,
      },
    })

    const first = mention(shown.id)
    await send(first, await getMentionTargets(first, CONTEXT))
    expect(
      filesByRecipient('mention', (o: { attachments?: EmailFileLink[] }) =>
        o.attachments?.map((a) => a.name)
      )[ann.email]
    ).toEqual(['shown.txt'])

    sent.length = 0
    const second = mention(held.id)
    await send(second, await getMentionTargets(second, CONTEXT))
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(sent)).not.toContain('held.txt')
  })

  it('drops a link with the stable path on another host', async () => {
    const { ann, tess, ref } = await seedPost()
    const commentId = createId('post_comment')
    const event: CommentCreatedEvent = {
      id: createId('event'),
      type: 'comment.created',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        comment: {
          id: commentId,
          content: 'On it',
          attachments: [
            {
              fileId: 'file_a',
              name: 'logs.txt',
              contentType: 'text/plain',
              size: 10,
              family: 'text',
              url: `https://evil.example/api/files/comment/${commentId}/file_a`,
            },
          ],
        },
      },
    }
    const targets = await getSubscriberTargets(event, CONTEXT)
    await send(event, targets)
    expect(sent.map((s) => s.to)).toContain(ann.email)
    expect(JSON.stringify({ targets, sent })).not.toContain('evil.example')
  })

  it("lists a private comment's files only when asked to, for a teammate", async () => {
    const { tess, ref } = await seedPost()
    const comment = await seedComment(ref.id, tess.id, [stored('internal.txt')], 'published', {
      isPrivate: true,
    })
    const origins = allOnPrimary(PORTAL)
    expect(await commentFileLinksForEmail(comment.id as PostCommentId, origins)).toEqual([])
    expect(
      (
        await commentFileLinksForEmail(comment.id as PostCommentId, origins, {
          includePrivate: true,
        })
      ).map((f) => f.name)
    ).toEqual(['internal.txt'])
  })

  it("a private comment's mention lists its files to a teammate and reaches no one else", async () => {
    const { ann, tess, ref } = await seedPost()
    const max = await seedPerson('admin', 'Max')
    const comment = await seedComment(ref.id, tess.id, [stored('internal.txt')], 'published', {
      isPrivate: true,
    })
    const mention = (who: PrincipalId): CommentMentionedEvent => ({
      id: createId('event'),
      type: 'comment.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        postId: ref.id,
        postTitle: ref.title,
        postUrl: `${PORTAL}/b/${ref.boardSlug}/posts/${ref.id}`,
        mentionedPrincipalId: who,
        mentioningPrincipalId: tess.id,
        excerpt: '@someone',
        commentId: comment.id,
        isPrivate: true,
      },
    })

    const toTeammate = mention(max.id)
    await send(toTeammate, await getMentionTargets(toTeammate, CONTEXT))
    expect(
      filesByRecipient('mention', (o: { attachments?: EmailFileLink[] }) =>
        o.attachments?.map((a) => a.name)
      )[max.email]
    ).toEqual(['internal.txt'])

    sent.length = 0
    const toCustomer = mention(ann.id)
    await send(toCustomer, await getMentionTargets(toCustomer, CONTEXT))
    expect(sent).toEqual([])
  })

  it("a deleted comment's files are not listed with the status change", async () => {
    const { ann, tess, ref } = await seedPost()
    const comment = await seedComment(ref.id, tess.id, [stored('gone.txt')], 'published', {
      deletedAt: new Date(),
    })
    const event: PostStatusChangedEvent = {
      id: createId('event'),
      type: 'post.status_changed',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        post: ref,
        previousStatus: 'Open',
        newStatus: 'Planned',
        comment: { id: comment.id, authorName: 'Tess', excerpt: 'See attached' },
      },
    }
    await send(event, await getSubscriberTargets(event, CONTEXT))
    expect(sent.map((s) => s.to)).toContain(ann.email)
    expect(JSON.stringify(sent)).not.toContain('gone.txt')
  })

  it('a mention in a held post names none of its files', async () => {
    const { ann, tess, ref } = await seedPost([stored('draft.txt')])
    await testDb.update(posts).set({ moderationState: 'pending' }).where(eq(posts.id, ref.id))
    // Ann wrote the held post, so she can still see it and is still emailed.
    const event: PostMentionedEvent = {
      id: createId('event'),
      type: 'post.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: tess.id, displayName: 'Tess' },
      data: {
        postId: ref.id,
        postTitle: ref.title,
        postUrl: `${PORTAL}/b/${ref.boardSlug}/posts/${ref.id}`,
        mentionedPrincipalId: ann.id,
        mentioningPrincipalId: tess.id,
        excerpt: '@Ann',
      },
    }
    await send(event, await getMentionTargets(event, CONTEXT))
    expect(sent.map((s) => s.to)).toEqual([ann.email])
    expect(JSON.stringify(sent)).not.toContain('draft.txt')
  })
})
