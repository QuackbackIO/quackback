/**
 * Feedback emails in the reader's language (area LANG-EMF): the status
 * change, new comment and moderation decision emails, captured in Mailpit,
 * each in the language the reader's own steps give (a choice, else the
 * detected language). Subject, a body sentence, the button and `<html lang>`
 * (right to left for Arabic) come from the catalogue; what people wrote (the
 * post title, the comment, the status names the workspace set) stays as
 * written.
 *
 * Languages plan, phase 2 (P2.2). The email order itself is covered in
 * tests/support/languages-emails.spec.ts (LANG-EM-5..7).
 */
import { test, expect } from '../../support/fixtures'
import { mailText } from '../../support/email-journeys'
import { personApi } from '../../support/server-fns'
import {
  emailWords,
  expectMailIn,
  setPersonLanguage,
  workspaceName,
} from '../../support/languages-people'
import {
  adminRest,
  createBoard,
  portalCustomer,
  restPost,
  seedPost,
  status,
} from '../../product/feedback-portal'
import { commentFn, mailFor, setStatus, subscribe } from '../../product/feedback-portal-notify'
import { heldPost, setBoardModeration } from '../../product/feedback-admin-merge'

test.describe.configure({ timeout: 60_000 })

test(
  'LANG-EMF-1 a status change emails its author in a chosen German and a follower in a chosen Arabic, right to left; the status name as written',
  { tag: '@core' },
  async ({ browser, playwright, marker }) => {
    const workspace = await workspaceName()
    const board = await createBoard(marker)
    const author = await portalCustomer(browser, marker, { suffix: 'author' })
    const follower = await portalCustomer(browser, marker, { suffix: 'follower' })
    try {
      await setPersonLanguage(author.userUuid, { chosen: 'de' })
      await setPersonLanguage(follower.userUuid, { chosen: 'ar' })
      const post = await seedPost(board, {
        title: `${marker} faster exports`,
        authorPrincipalUuid: author.principalUuid,
      })
      await subscribe(post.uuid, author.principalUuid)
      await subscribe(post.uuid, follower.principalUuid)
      const api = await adminRest(playwright, marker)
      try {
        await setStatus(api, post, 'in_progress')
      } finally {
        await api.dispose()
      }
      const name = (await status('in_progress')).name

      const toAuthor = await mailFor(
        author.email,
        emailWords('de', 'email.statusChange.headlineAuthor', { status: name })
      )
      const authorText = mailText(toAuthor)
      expect(authorText).toContain(emailWords('de', 'email.statusChange.bodyAuthor', { workspace }))
      expect(authorText).toContain(emailWords('de', 'email.statusChange.cta'))
      expect(authorText).toContain(post.title)
      expect(authorText).not.toContain(emailWords('en', 'email.statusChange.cta'))
      expectMailIn(toAuthor, 'de')

      const toFollower = await mailFor(
        follower.email,
        emailWords('ar', 'email.statusChange.headlineFollower', { status: name })
      )
      const followerText = mailText(toFollower)
      expect(followerText).toContain(
        emailWords('ar', 'email.statusChange.bodyFollower', { workspace })
      )
      expect(followerText).toContain(emailWords('ar', 'email.layout.reasonFollower'))
      expect(followerText).toContain(post.title)
      expectMailIn(toFollower, 'ar')
    } finally {
      await author.context.close()
      await follower.context.close()
    }
  }
)

test(
  'LANG-EMF-2 a new comment emails a follower in their detected Ukrainian; the comment and post title as written',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const workspace = await workspaceName()
    const board = await createBoard(marker)
    const post = await seedPost(board, { title: `${marker} dark mode` })
    const follower = await portalCustomer(browser, marker, { suffix: 'follower' })
    const commenter = await portalCustomer(browser, marker, {
      suffix: 'commenter',
      name: 'Dana Commenter',
    })
    try {
      await setPersonLanguage(follower.userUuid, { chosen: null, detected: 'uk' })
      await subscribe(post.uuid, follower.principalUuid)
      const words = `${marker} me too please`
      await commentFn(commenter.request, post, words)

      const mail = await mailFor(
        follower.email,
        emailWords('uk', 'email.newComment.subject', { post: post.title })
      )
      const text = mailText(mail)
      expect(text).toContain(
        emailWords('uk', 'email.newComment.bodyFollower', { name: 'Dana Commenter', workspace })
      )
      expect(text).toContain(emailWords('uk', 'email.newComment.cta'))
      expect(text).toContain(words)
      expect(text).not.toContain(emailWords('en', 'email.newComment.cta'))
      expectMailIn(mail, 'uk')
    } finally {
      await follower.context.close()
      await commenter.context.close()
    }
  }
)

test(
  'LANG-EMF-3 moderation decisions: an approved post in a chosen Brazilian Portuguese, a rejected comment in a chosen Thai',
  { tag: '@nightly' },
  async ({ browser, playwright, marker }) => {
    const workspace = await workspaceName()
    const admin = await personApi(playwright, 'admin')
    const rest = await adminRest(playwright, marker)
    const board = await createBoard(marker)
    const poster = await portalCustomer(browser, marker, { suffix: 'poster' })
    const commenter = await portalCustomer(browser, marker, { suffix: 'commenter' })
    try {
      await setPersonLanguage(poster.userUuid, { chosen: 'pt-br' })
      await setPersonLanguage(commenter.userUuid, { chosen: 'th' })

      const title = `${marker} held idea`
      const postId = await heldPost(admin, { api: poster.request }, board.id, title)
      await restPost(rest, `/moderation/posts/${postId}/approve`)
      const approved = await mailFor(
        poster.email,
        emailWords('pt-br', 'email.moderation.postApproved')
      )
      const approvedText = mailText(approved)
      expect(approvedText).toContain(
        emailWords('pt-br', 'email.moderation.postApprovedBody', { workspace })
      )
      expect(approvedText).toContain(emailWords('pt-br', 'email.moderation.viewPost'))
      expect(approvedText).toContain(title)
      expectMailIn(approved, 'pt-br')

      await setBoardModeration(admin, board.id, { comments: 'on' })
      const words = `${marker} a held comment`
      const res = await commentFn(commenter.request, { id: postId }, words)
      const commentId = res.value?.comment.id as string
      expect(res.value?.comment.moderationState).toBe('pending')
      await restPost(rest, `/moderation/comments/${commentId}/reject`, {})
      const rejected = await mailFor(
        commenter.email,
        emailWords('th', 'email.moderation.commentRejected')
      )
      const rejectedText = mailText(rejected)
      expect(rejectedText).toContain(
        emailWords('th', 'email.moderation.commentRejectedBody', { workspace })
      )
      expect(rejectedText).toContain(
        emailWords('th', 'email.moderation.commentReason', { workspace })
      )
      expectMailIn(rejected, 'th')
    } finally {
      await poster.context.close()
      await commenter.context.close()
      await admin.dispose()
      await rest.dispose()
    }
  }
)
