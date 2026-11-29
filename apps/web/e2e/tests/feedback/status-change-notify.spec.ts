/**
 * Change status with a comment and a notify switch, as the server function,
 * the REST API and the MCP tool take it (the dialog comes in a later change).
 *
 * Every follower is a fresh customer on a board only the test uses, so every
 * email and bell found by their address or principal belongs to this test.
 * Absences are asserted only after every event about the post was handled.
 *
 * Journeys: EML-STATUS-1 EML-STATUS-2 EML-STATUS-3 EML-STATUS-4 EML-STATUS-5
 * EML-STATUS-6 EML-STATUS-7
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { callServerFn } from '../../support/server-fns'
import { bellsFor } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import { portalContext } from '../../support/widget-portal'
import { apiFor, createKey, expectJson, mcpCall, mcpOAuthToken } from '../../support/api-client'
import { statusIdBySlug } from '../../product/feedback-admin'
import {
  allEventsHandled,
  fn,
  followedPost,
  waitForMails,
  type FollowedPost,
} from '../../product/feedback-admin-notify'

/** Subjects of the status email to the post's author and to everyone else who follows it. */
const AUTHOR_SUBJECT = 'Your feedback is now'
const FOLLOWER_SUBJECT = 'A post you follow is now'

/** email_log rows of one type to an address. */
async function logged(address: string, type: string) {
  return (await emailLogFor(address)).filter((r) => r.email_type === type)
}

/** The followers of a followed post with the subject their status email has. */
function followersOf(fp: FollowedPost) {
  return [
    { who: fp.author, subject: AUTHOR_SUBJECT },
    { who: fp.voter, subject: FOLLOWER_SUBJECT },
  ] as const
}

/** The post as the admin post detail loads it, with the status email's follower count. */
async function postDetail(api: APIRequestContext, postId: string) {
  return fn<{
    statusId: string | null
    comments: Array<{ content: string; statusChangeTo?: { name: string } | null }>
    panels?: { statusEmailFollowers?: number }
  }>(
    api,
    'fetchPostWithDetails',
    { id: postId, panels: ['statusEmailFollowers'] },
    {
      method: 'GET',
    }
  )
}

/** Exactly one status email per follower, each carrying the new status and the comment. */
async function expectOneStatusEmailWithComment(
  fp: FollowedPost,
  status: string,
  authorName: string | null,
  comment: string
) {
  for (const { who, subject } of followersOf(fp)) {
    const mails = await waitForMails(who.email, subject)
    expect(mails).toHaveLength(1)
    const [mail] = mails
    expect(mail.Subject).toContain(status)
    expect(mail.Text).toContain(`→ ${status}`)
    expect(mail.Text).toContain(comment)
    if (authorName) expect(mail.Text).toContain(`${authorName} wrote:`)
  }
  await allEventsHandled(fp.postId)
  for (const { who } of followersOf(fp)) {
    expect(await logged(who.email, 'StatusChangeEmail')).toHaveLength(1)
    expect(await logged(who.email, 'NewCommentEmail')).toEqual([])
  }
}

test(
  'EML-STATUS-1 a status change with a comment sends each follower one email and one bell carrying both',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(90_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Tess ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    try {
      const comment = `Shipping this in March ${marker}.`
      await fn(api, 'changePostStatusFn', {
        id: fp.postId,
        statusId: await statusIdBySlug('planned'),
        comment,
        notifySubscribers: true,
      })

      await expectOneStatusEmailWithComment(fp, 'Planned', actor.name, comment)

      for (const { who } of followersOf(fp)) {
        const bells = await bellsFor(who.principalId, fp.postId)
        expect(bells.map((b) => b.type)).toEqual(['post_status_changed'])
        expect(bells[0]).toMatchObject({
          title: 'Status changed to Planned',
          body: `${actor.name}: ${comment}`,
        })
      }
      // The teammate who made the change hears nothing of it.
      expect(await logged(actor.email, 'StatusChangeEmail')).toEqual([])
      expect(await bellsFor(actor.principalId, fp.postId)).toEqual([])
    } finally {
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-2 with notify off nobody gets an email or a bell, but the status and comment are on the post',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(90_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Quiet ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    try {
      const planned = await statusIdBySlug('planned')
      const comment = `Moved without a fuss ${marker}`
      await fn(api, 'changePostStatusFn', {
        id: fp.postId,
        statusId: planned,
        comment,
        notifySubscribers: false,
      })
      await allEventsHandled(fp.postId)

      for (const { who } of followersOf(fp)) {
        expect(await logged(who.email, 'StatusChangeEmail')).toEqual([])
        expect(await logged(who.email, 'NewCommentEmail')).toEqual([])
        expect(await bellsFor(who.principalId, fp.postId)).toEqual([])
      }

      const post = await postDetail(api, fp.postId)
      expect(post.statusId).toBe(planned)
      expect(post.comments.map((c) => c.content)).toContain(comment)

      // The post's author sees the new status and the comment on the portal.
      const context = await portalContext(browser, fp.author)
      try {
        const page = await context.newPage()
        await page.goto(`/b/${fp.board.slug}/posts/${fp.postId}`)
        await expect(page.getByText(comment)).toBeVisible()
        await expect(page.getByText('Planned').first()).toBeVisible()
      } finally {
        await context.close()
      }
    } finally {
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-3 a status change without the new fields still emails and notifies as before, with no comment',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    const actor = await newTeammate({ roleKey: 'admin', name: `Plain ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    try {
      await fn(api, 'changePostStatusFn', {
        id: fp.postId,
        statusId: await statusIdBySlug('planned'),
      })
      for (const { who, subject } of followersOf(fp)) {
        const mails = await waitForMails(who.email, subject)
        expect(mails).toHaveLength(1)
        expect(mails[0].Text).toContain('Open → Planned')
        expect(mails[0].Text).not.toContain('wrote:')
      }
      await allEventsHandled(fp.postId)
      for (const { who } of followersOf(fp)) {
        const bells = await bellsFor(who.principalId, fp.postId)
        expect(bells).toHaveLength(1)
        expect(bells[0]).toMatchObject({ body: `"${fp.title}" moved from Open to Planned` })
      }
    } finally {
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-4 "Notify N followers" counts exactly the emails a status change delivers',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(90_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Count ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    try {
      // The teammate follows too (a commenter) and is never counted; the voter
      // pauses all email and is not counted either.
      await fn(api, 'createCommentFn', { postId: fp.postId, content: 'Looking' })
      await fn(fp.voter.api, 'updateNotificationPreferencesFn', { emailMuted: true })
      await allEventsHandled(fp.postId)

      const before = await postDetail(api, fp.postId)
      expect(before.panels?.statusEmailFollowers).toBe(1)

      await fn(api, 'changePostStatusFn', {
        id: fp.postId,
        statusId: await statusIdBySlug('planned'),
        comment: `Counted ${marker}`,
      })
      await waitForMails(fp.author.email, AUTHOR_SUBJECT)
      await allEventsHandled(fp.postId)

      const delivered = [
        ...(await logged(fp.author.email, 'StatusChangeEmail')),
        ...(await logged(fp.voter.email, 'StatusChangeEmail')),
        ...(await logged(actor.email, 'StatusChangeEmail')),
      ]
      expect(delivered).toHaveLength(before.panels!.statusEmailFollowers!)
    } finally {
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-5 the REST post update takes a comment: one email per follower, carrying it',
  { tag: '@nightly' },
  async ({ playwright, baseURL, browser, marker, newTeammate }) => {
    test.setTimeout(90_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Rest ${marker}` })
    const session = await actor.api(playwright)
    const fp = await followedPost(session, browser, marker)
    const { key } = createKey({ creatorEmail: actor.email, kind: 'personal' })
    const rest = await apiFor(playwright, baseURL, key)
    try {
      const comment = `From the API ${marker}`
      const statusId = await statusIdBySlug('planned')
      const body = await expectJson(
        await rest.patch(`/api/v1/posts/${fp.postId}`, { data: { statusId, comment } }),
        200
      )
      expect(body.data.statusId).toBe(statusId)
      await expectOneStatusEmailWithComment(fp, 'Planned', null, comment)

      // A comment needs a status change to ride on.
      await expectJson(
        await rest.patch(`/api/v1/posts/${fp.postId}`, { data: { title: 'x', comment } }),
        400
      )
    } finally {
      await fp.close()
      await session.dispose()
      await rest.dispose()
    }
  }
)

test(
  'EML-STATUS-6 the MCP triage tool with notifySubscribers false moves the status and tells nobody',
  { tag: '@nightly' },
  async ({ playwright, baseURL, browser, marker, newTeammate }) => {
    test.setTimeout(90_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Mcp ${marker}` })
    const session = await actor.api(playwright)
    const fp = await followedPost(session, browser, marker)
    const mcp = await apiFor(
      playwright,
      baseURL,
      mcpOAuthToken(actor.email, ['read:feedback', 'write:feedback'])
    )
    try {
      const planned = await statusIdBySlug('planned')
      const comment = `Quiet from MCP ${marker}`
      const res = await mcpCall(mcp, 'triage_post', {
        postId: fp.postId,
        statusId: planned,
        comment,
        notifySubscribers: false,
      })
      expect(res.isError, res.text).toBe(false)
      expect(res.json.statusId).toBe(planned)
      await allEventsHandled(fp.postId)

      for (const { who } of followersOf(fp)) {
        expect(await logged(who.email, 'StatusChangeEmail')).toEqual([])
        expect(await logged(who.email, 'NewCommentEmail')).toEqual([])
        expect(await bellsFor(who.principalId, fp.postId)).toEqual([])
      }
      const post = await postDetail(session, fp.postId)
      expect(post.statusId).toBe(planned)
      expect(post.comments.map((c) => c.content)).toContain(comment)
    } finally {
      await fp.close()
      await session.dispose()
      await mcp.dispose()
    }
  }
)

test(
  'EML-STATUS-7 a teammate who cannot set a status cannot post a status comment either',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    const admin = await newTeammate({ roleKey: 'admin', name: `Owner ${marker}` })
    const adminApi = await admin.api(playwright)
    const scoped = await newTeammate({ roleKey: 'e2e_scoped_agent', name: `Scoped ${marker}` })
    const scopedApi = await scoped.api(playwright)
    const fp = await followedPost(adminApi, browser, marker)
    try {
      const res = await callServerFn(scopedApi, 'changePostStatusFn', {
        id: fp.postId,
        statusId: await statusIdBySlug('planned'),
        comment: `Not allowed ${marker}`,
      })
      expect(res.ok).toBe(false)
      await allEventsHandled(fp.postId)

      const post = await postDetail(adminApi, fp.postId)
      expect(post.statusId).toBe(await statusIdBySlug('open'))
      expect(post.comments.map((c) => c.content)).not.toContain(`Not allowed ${marker}`)
      expect(await logged(fp.author.email, 'StatusChangeEmail')).toEqual([])
    } finally {
      await fp.close()
      await adminApi.dispose()
      await scopedApi.dispose()
    }
  }
)
