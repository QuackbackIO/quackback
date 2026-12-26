/**
 * Widget BFF handlers: widget auth in, site requireAuth never consulted,
 * each endpoint delegates to the shared run helper.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    let schema: { parse: (v: unknown) => unknown } | null = null
    let handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data?: unknown }) => {
      if (!handler) throw new Error('handler not registered')
      return handler({ data: schema ? schema.parse(args?.data) : args?.data })
    }
    fn.validator = (s: { parse: (v: unknown) => unknown }) => {
      schema = s
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      handler = h
      return fn
    }
    return fn
  },
}))

const hoisted = vi.hoisted(() => {
  const requireWidgetAuth = vi.fn()
  const getOptionalWidgetAuth = vi.fn()
  const requireAuth = vi.fn()
  const getOptionalAuth = vi.fn()
  const run = {
    listPublicPosts: vi.fn(),
    createPublicPost: vi.fn(),
    toggleVote: vi.fn(),
    getVotedPosts: vi.fn(),
    fetchPublicPostDetail: vi.fn(),
    fetchBoardCapabilities: vi.fn(),
    createComment: vi.fn(),
    addReaction: vi.fn(),
    removeReaction: vi.fn(),
    sendConversationMessage: vi.fn(),
    getConversationPresence: vi.fn(),
    getWidgetTeamAvatars: vi.fn(),
    getMyConversation: vi.fn(),
    getMyConversations: vi.fn(),
    getMessengerUnread: vi.fn(),
    getReplyPreview: vi.fn(),
    listConversationMessages: vi.fn(),
    markConversationRead: vi.fn(),
    sendConversationTyping: vi.fn(),
    submitCsat: vi.fn(),
    mintConversationStreamToken: vi.fn(),
    getMyTickets: vi.fn(),
    getMyTicketStageLabels: vi.fn(),
    getMyTicketForm: vi.fn(),
    getMyTicketWatchStatus: vi.fn(),
    getConversationLinkedTicket: vi.fn(),
    createMyTicket: vi.fn(),
    watchMyTicket: vi.fn(),
    unwatchMyTicket: vi.fn(),
    getPublicChangelog: vi.fn(),
    listWidgetChangelogs: vi.fn(),
    listChangelogCategories: vi.fn(),
    getUserStats: vi.fn(),
    listPublicCategoriesWithFallback: vi.fn(),
    listPublicArticlesForCategoryWithFallback: vi.fn(),
    getPublicArticleBySlugForLocale: vi.fn(),
    getHelpCenterConfig: vi.fn(),
    recordArticleFeedback: vi.fn(),
    countPublicArticleView: vi.fn(),
    listPublicArticles: vi.fn(),
    localizeArticles: vi.fn(),
    resolveHelpPublicReader: vi.fn(),
    resolveHelpPublicViewer: vi.fn(),
    serializeCategory: vi.fn((c: unknown) => c),
    serializeArticle: vi.fn((a: unknown) => a),
  }
  return {
    requireWidgetAuth,
    getOptionalWidgetAuth,
    requireAuth,
    getOptionalAuth,
    run,
  }
})

vi.mock('@/lib/server/functions/widget-auth', () => ({
  requireWidgetAuth: hoisted.requireWidgetAuth,
  getOptionalWidgetAuth: hoisted.getOptionalWidgetAuth,
}))
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: hoisted.requireAuth,
  getOptionalAuth: hoisted.getOptionalAuth,
  policyActorFromAuth: vi.fn(),
  hasAuthCredentials: vi.fn(),
}))
vi.mock('@/lib/server/functions/public-posts', () => ({
  runListPublicPosts: hoisted.run.listPublicPosts,
  runCreatePublicPost: hoisted.run.createPublicPost,
  runToggleVote: hoisted.run.toggleVote,
  runGetVotedPosts: hoisted.run.getVotedPosts,
}))
vi.mock('@/lib/server/functions/portal', () => ({
  runFetchPublicPostDetail: hoisted.run.fetchPublicPostDetail,
  runFetchBoardCapabilities: hoisted.run.fetchBoardCapabilities,
}))
// An open portal: the private-portal refusals are covered against a real
// database in widget-posts-private-portal.db.test.ts.
vi.mock('@/lib/server/widget/portal-gate', () => ({
  isPortalOpenToRequest: async () => true,
  isPortalOpenToWidgetRequest: async () => true,
}))
vi.mock('@/lib/server/functions/comments', () => ({
  runCreateComment: hoisted.run.createComment,
  runAddReaction: hoisted.run.addReaction,
  runRemoveReaction: hoisted.run.removeReaction,
}))
vi.mock('@/lib/server/functions/conversation', () => ({
  runSendConversationMessage: hoisted.run.sendConversationMessage,
  runGetConversationPresence: hoisted.run.getConversationPresence,
  runGetWidgetTeamAvatars: hoisted.run.getWidgetTeamAvatars,
  runGetMyConversation: hoisted.run.getMyConversation,
  runGetMyConversations: hoisted.run.getMyConversations,
  runGetMessengerUnread: hoisted.run.getMessengerUnread,
  runGetReplyPreview: hoisted.run.getReplyPreview,
  runListConversationMessages: hoisted.run.listConversationMessages,
  runMarkConversationRead: hoisted.run.markConversationRead,
  runSendConversationTyping: hoisted.run.sendConversationTyping,
  runSubmitCsat: hoisted.run.submitCsat,
  runMintConversationStreamToken: hoisted.run.mintConversationStreamToken,
}))
vi.mock('@/lib/server/functions/tickets', () => ({
  runGetMyTickets: hoisted.run.getMyTickets,
  runGetMyTicketStageLabels: hoisted.run.getMyTicketStageLabels,
  runGetMyTicketForm: hoisted.run.getMyTicketForm,
  runGetMyTicketWatchStatus: hoisted.run.getMyTicketWatchStatus,
  runGetConversationLinkedTicket: hoisted.run.getConversationLinkedTicket,
  runCreateMyTicket: hoisted.run.createMyTicket,
  runWatchMyTicket: hoisted.run.watchMyTicket,
  runUnwatchMyTicket: hoisted.run.unwatchMyTicket,
}))
vi.mock('@/lib/server/functions/changelog', () => ({
  runGetPublicChangelog: hoisted.run.getPublicChangelog,
  runListWidgetChangelogs: hoisted.run.listWidgetChangelogs,
}))
vi.mock('@/lib/server/functions/changelog-categories', () => ({
  runListChangelogCategories: hoisted.run.listChangelogCategories,
}))
vi.mock('@/lib/server/functions/user', () => ({
  runGetUserStats: hoisted.run.getUserStats,
}))
vi.mock('@/lib/server/functions/help-center', () => ({
  resolveHelpPublicReader: hoisted.run.resolveHelpPublicReader,
  resolveHelpPublicViewer: hoisted.run.resolveHelpPublicViewer,
  serializeCategory: hoisted.run.serializeCategory,
  serializeArticle: hoisted.run.serializeArticle,
}))
vi.mock('@/lib/server/domains/help-center/help-center-locale.query', () => ({
  listPublicCategoriesWithFallback: hoisted.run.listPublicCategoriesWithFallback,
  listPublicArticlesForCategoryWithFallback: hoisted.run.listPublicArticlesForCategoryWithFallback,
  getPublicArticleByIdForLocale: vi.fn(),
  localizeArticles: hoisted.run.localizeArticles,
  getPublicArticleBySlugForLocale: hoisted.run.getPublicArticleBySlugForLocale,
}))
vi.mock('@/lib/server/domains/help-center/help-center.article.query', () => ({
  listPublicArticles: hoisted.run.listPublicArticles,
}))
vi.mock('@/lib/server/domains/help-center/help-center.service', () => ({
  recordArticleFeedback: hoisted.run.recordArticleFeedback,
  countPublicArticleView: hoisted.run.countPublicArticleView,
}))
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers({ 'x-forwarded-for': '203.0.113.7' }),
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  getClientIp: (headers: Headers) => headers.get('x-forwarded-for') ?? 'unknown',
}))
vi.mock('@/lib/shared/widget/article-ref', () => ({ canonicalArticleTypeId: () => null }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getHelpCenterConfig: hoisted.run.getHelpCenterConfig,
}))
vi.mock('@/lib/server/domains/help-center/help-center-search.service', async () => {
  const actual = await vi.importActual<
    typeof import('@/lib/server/domains/help-center/help-center-search.service')
  >('@/lib/server/domains/help-center/help-center-search.service')
  return { resolveSearchLocale: actual.resolveSearchLocale }
})
vi.mock('@/lib/shared/errors', () => ({
  NotFoundError: class NotFoundError extends Error {},
}))

import {
  widgetListPublicPostsFn,
  widgetCreatePublicPostFn,
  widgetToggleVoteFn,
  widgetGetVotedPostsFn,
  widgetFetchPublicPostDetailFn,
  widgetFetchBoardCapabilitiesFn,
} from '../posts'
import { widgetCreateCommentFn, widgetAddReactionFn, widgetRemoveReactionFn } from '../comments'
import {
  widgetSendConversationMessageFn,
  widgetGetConversationPresenceFn,
  widgetGetTeamAvatarsFn,
  widgetGetMyConversationFn,
  widgetGetMyConversationsFn,
  widgetGetMessengerUnreadFn,
  widgetGetReplyPreviewFn,
  widgetListConversationMessagesFn,
  widgetMarkConversationReadFn,
  widgetSendConversationTypingFn,
  widgetSubmitCsatFn,
  widgetMintConversationStreamTokenFn,
} from '../conversation'
import {
  widgetGetMyTicketsFn,
  widgetGetMyTicketStageLabelsFn,
  widgetGetMyTicketFormFn,
  widgetGetMyTicketWatchStatusFn,
  widgetGetConversationLinkedTicketFn,
  widgetCreateMyTicketFn,
  widgetWatchMyTicketFn,
  widgetUnwatchMyTicketFn,
} from '../tickets'
import {
  widgetGetPublicChangelogFn,
  widgetListChangelogCategoriesFn,
  widgetListPublicChangelogsFn,
} from '../changelog'
import { widgetGetUserStatsFn } from '../user'
import {
  widgetListPublicCategoriesFn,
  widgetListPublicArticlesForCategoryFn,
  widgetResolvePublicArticleRefFn,
  widgetRecordArticleFeedbackFn,
  widgetRecordArticleViewFn,
  widgetListPublicArticlesFn,
} from '../help'

const WIDGET_CTX = {
  principal: { id: 'principal_widget' },
  user: { id: 'user_widget', email: 'v@example.com', name: 'Visitor' },
  scope: 'widget',
  permissions: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.requireWidgetAuth.mockResolvedValue(WIDGET_CTX)
  hoisted.getOptionalWidgetAuth.mockResolvedValue(WIDGET_CTX)
  hoisted.requireAuth.mockRejectedValue(
    new Error('Access denied: Widget sessions cannot access this resource')
  )
  hoisted.getOptionalAuth.mockResolvedValue(null)
  hoisted.run.resolveHelpPublicReader.mockResolvedValue({ principalId: 'principal_widget' })
  hoisted.run.resolveHelpPublicViewer.mockResolvedValue({ principalId: 'principal_widget' })
  hoisted.run.serializeCategory.mockImplementation((c: unknown) => c)
  hoisted.run.serializeArticle.mockImplementation((a: unknown) => a)
  for (const fn of Object.values(hoisted.run)) {
    if (fn === hoisted.run.serializeCategory || fn === hoisted.run.serializeArticle) continue
    if (typeof fn.mockResolvedValue === 'function') fn.mockResolvedValue({ ok: true })
  }
  hoisted.run.listPublicArticles.mockResolvedValue({ items: [], nextCursor: null, hasMore: false })
  hoisted.run.localizeArticles.mockImplementation(async (items: unknown[]) => items)
  hoisted.run.listPublicCategoriesWithFallback.mockResolvedValue([{ id: 'cat_1' }])
  hoisted.run.listPublicArticlesForCategoryWithFallback.mockResolvedValue([{ id: 'art_1' }])
  hoisted.run.getHelpCenterConfig.mockResolvedValue({
    locales: { default: 'en', additional: ['fr'], chrome: {} },
  })
  hoisted.run.getPublicArticleBySlugForLocale.mockResolvedValue({
    id: 'art_1',
    helpfulCount: 0,
    notHelpfulCount: 0,
  })
  hoisted.run.recordArticleFeedback.mockResolvedValue('feedback_1')
  hoisted.run.countPublicArticleView.mockResolvedValue(true)
  hoisted.run.getUserStats.mockResolvedValue({ ideas: 0, votes: 0, comments: 0 })
})

function expectWidgetAuthOnly() {
  expect(hoisted.requireAuth).not.toHaveBeenCalled()
  expect(hoisted.getOptionalAuth).not.toHaveBeenCalled()
}

describe('widget BFF requireWidgetAuth endpoints', () => {
  const required: { name: string; call: () => Promise<unknown>; run: () => unknown }[] = [
    {
      name: 'widgetCreatePublicPostFn',
      call: () => widgetCreatePublicPostFn({ data: { boardId: 'board_1', title: 'Idea' } }),
      run: () => hoisted.run.createPublicPost,
    },
    {
      name: 'widgetToggleVoteFn',
      call: () => widgetToggleVoteFn({ data: { postId: 'post_1' } }),
      run: () => hoisted.run.toggleVote,
    },
    {
      name: 'widgetCreateCommentFn',
      call: () => widgetCreateCommentFn({ data: { postId: 'post_1', content: 'Hi' } }),
      run: () => hoisted.run.createComment,
    },
    {
      name: 'widgetAddReactionFn',
      call: () => widgetAddReactionFn({ data: { commentId: 'cmt_1', emoji: '👍' } }),
      run: () => hoisted.run.addReaction,
    },
    {
      name: 'widgetRemoveReactionFn',
      call: () => widgetRemoveReactionFn({ data: { commentId: 'cmt_1', emoji: '👍' } }),
      run: () => hoisted.run.removeReaction,
    },
    {
      name: 'widgetSendConversationMessageFn',
      call: () => widgetSendConversationMessageFn({ data: { content: 'hello' } }),
      run: () => hoisted.run.sendConversationMessage,
    },
    {
      name: 'widgetListConversationMessagesFn',
      call: () => widgetListConversationMessagesFn({ data: { conversationId: 'conv_1' } }),
      run: () => hoisted.run.listConversationMessages,
    },
    {
      name: 'widgetMarkConversationReadFn',
      call: () => widgetMarkConversationReadFn({ data: { conversationId: 'conv_1' } }),
      run: () => hoisted.run.markConversationRead,
    },
    {
      name: 'widgetSendConversationTypingFn',
      call: () => widgetSendConversationTypingFn({ data: { conversationId: 'conv_1' } }),
      run: () => hoisted.run.sendConversationTyping,
    },
    {
      name: 'widgetSubmitCsatFn',
      call: () => widgetSubmitCsatFn({ data: { conversationId: 'conv_1', rating: 5 } }),
      run: () => hoisted.run.submitCsat,
    },
    {
      name: 'widgetMintConversationStreamTokenFn',
      call: () => widgetMintConversationStreamTokenFn(),
      run: () => hoisted.run.mintConversationStreamToken,
    },
    {
      name: 'widgetGetMyTicketsFn',
      call: () => widgetGetMyTicketsFn(),
      run: () => hoisted.run.getMyTickets,
    },
    {
      name: 'widgetGetMyTicketStageLabelsFn',
      call: () => widgetGetMyTicketStageLabelsFn(),
      run: () => hoisted.run.getMyTicketStageLabels,
    },
    {
      name: 'widgetGetMyTicketFormFn',
      call: () => widgetGetMyTicketFormFn(),
      run: () => hoisted.run.getMyTicketForm,
    },
    {
      name: 'widgetGetMyTicketWatchStatusFn',
      call: () => widgetGetMyTicketWatchStatusFn({ data: { ticketId: 'ticket_1' } }),
      run: () => hoisted.run.getMyTicketWatchStatus,
    },
    {
      name: 'widgetGetConversationLinkedTicketFn',
      call: () => widgetGetConversationLinkedTicketFn({ data: { conversationId: 'conv_1' } }),
      run: () => hoisted.run.getConversationLinkedTicket,
    },
    {
      name: 'widgetCreateMyTicketFn',
      call: () => widgetCreateMyTicketFn({ data: { title: 'Broken login' } }),
      run: () => hoisted.run.createMyTicket,
    },
    {
      name: 'widgetWatchMyTicketFn',
      call: () => widgetWatchMyTicketFn({ data: { ticketId: 'ticket_1' } }),
      run: () => hoisted.run.watchMyTicket,
    },
    {
      name: 'widgetUnwatchMyTicketFn',
      call: () => widgetUnwatchMyTicketFn({ data: { ticketId: 'ticket_1' } }),
      run: () => hoisted.run.unwatchMyTicket,
    },
    {
      name: 'widgetGetUserStatsFn',
      call: () => widgetGetUserStatsFn(),
      run: () => hoisted.run.getUserStats,
    },
  ]

  it.each(required)(
    '$name uses requireWidgetAuth and not site requireAuth',
    async ({ call, run }) => {
      await call()
      expect(hoisted.requireWidgetAuth).toHaveBeenCalled()
      expectWidgetAuthOnly()
      expect(run()).toHaveBeenCalled()
    }
  )

  it.each(required)('$name rejects without a widget session', async ({ call }) => {
    hoisted.requireWidgetAuth.mockRejectedValue(new Error('Authentication required'))
    await expect(call()).rejects.toThrow(/Authentication required/)
    expectWidgetAuthOnly()
  })
})

describe('widget BFF getOptionalWidgetAuth endpoints', () => {
  const optional: { name: string; call: () => Promise<unknown> }[] = [
    {
      name: 'widgetListPublicPostsFn',
      call: () => widgetListPublicPostsFn({ data: {} }),
    },
    {
      name: 'widgetGetVotedPostsFn',
      call: () => widgetGetVotedPostsFn(),
    },
    {
      name: 'widgetFetchPublicPostDetailFn',
      call: () => widgetFetchPublicPostDetailFn({ data: { postId: 'post_1' } }),
    },
    {
      name: 'widgetFetchBoardCapabilitiesFn',
      call: () => widgetFetchBoardCapabilitiesFn(),
    },
    {
      name: 'widgetGetMyConversationFn',
      call: () => widgetGetMyConversationFn({ data: {} }),
    },
    {
      name: 'widgetGetMyConversationsFn',
      call: () => widgetGetMyConversationsFn(),
    },
    {
      name: 'widgetGetMessengerUnreadFn',
      call: () => widgetGetMessengerUnreadFn(),
    },
    {
      name: 'widgetGetReplyPreviewFn',
      call: () => widgetGetReplyPreviewFn(),
    },
    {
      name: 'widgetGetPublicChangelogFn',
      call: () => widgetGetPublicChangelogFn({ data: { id: 'changelog_1' } }),
    },
    {
      name: 'widgetListPublicChangelogsFn',
      call: () => widgetListPublicChangelogsFn({ data: {} }),
    },
    {
      name: 'widgetListChangelogCategoriesFn',
      call: () => widgetListChangelogCategoriesFn(),
    },
    {
      name: 'widgetListPublicCategoriesFn',
      call: () => widgetListPublicCategoriesFn({ data: {} }),
    },
    {
      name: 'widgetListPublicArticlesForCategoryFn',
      call: () => widgetListPublicArticlesForCategoryFn({ data: { categoryId: 'cat_1' } }),
    },
    {
      name: 'widgetResolvePublicArticleRefFn',
      call: () => widgetResolvePublicArticleRefFn({ data: { ref: 'getting-started' } }),
    },
    {
      name: 'widgetRecordArticleFeedbackFn',
      call: () =>
        widgetRecordArticleFeedbackFn({ data: { articleId: 'kbarticle_1', helpful: true } }),
    },
    {
      name: 'widgetListPublicArticlesFn',
      call: () => widgetListPublicArticlesFn({ data: {} }),
    },
    {
      name: 'widgetRecordArticleViewFn',
      call: () => widgetRecordArticleViewFn({ data: { articleId: 'article_1' } }),
    },
  ]

  it.each(optional)('$name uses getOptionalWidgetAuth and not site auth', async ({ call }) => {
    await call()
    expect(hoisted.getOptionalWidgetAuth).toHaveBeenCalled()
    expect(hoisted.requireWidgetAuth).not.toHaveBeenCalled()
    expectWidgetAuthOnly()
  })

  it('widgetRecordArticleFeedbackFn casts the vote as the widget reader', async () => {
    const reader = { principalId: 'principal_widget' }
    hoisted.run.resolveHelpPublicViewer.mockResolvedValue(reader)
    await widgetRecordArticleFeedbackFn({ data: { articleId: 'kbarticle_1', helpful: true } })
    expect(hoisted.run.resolveHelpPublicViewer).toHaveBeenCalledWith(WIDGET_CTX)
    expect(hoisted.run.recordArticleFeedback).toHaveBeenCalledWith(
      'kbarticle_1',
      true,
      'principal_widget',
      { visibleTo: reader }
    )
  })

  it.each(optional)('$name still runs when the widget session is absent', async ({ call }) => {
    hoisted.getOptionalWidgetAuth.mockResolvedValue(null)
    await expect(call()).resolves.toBeDefined()
    expectWidgetAuthOnly()
  })
})

describe('widgetRecordArticleViewFn', () => {
  it('counts the open through the shared, rate-limited view count, as the widget viewer', async () => {
    await widgetRecordArticleViewFn({ data: { articleId: 'article_1' } })
    const viewer = await hoisted.run.resolveHelpPublicViewer.mock.results[0]?.value
    expect(hoisted.run.resolveHelpPublicViewer).toHaveBeenCalledWith(WIDGET_CTX)
    expect(hoisted.run.countPublicArticleView).toHaveBeenCalledWith(
      'article_1',
      '203.0.113.7',
      viewer
    )
  })
})

describe('widget BFF unauthenticated workspace reads', () => {
  it('widgetGetConversationPresenceFn does not consult widget or site auth', async () => {
    await widgetGetConversationPresenceFn()
    expect(hoisted.requireWidgetAuth).not.toHaveBeenCalled()
    expect(hoisted.getOptionalWidgetAuth).not.toHaveBeenCalled()
    expectWidgetAuthOnly()
    expect(hoisted.run.getConversationPresence).toHaveBeenCalled()
  })

  it('widgetGetTeamAvatarsFn does not consult widget or site auth', async () => {
    await widgetGetTeamAvatarsFn()
    expect(hoisted.requireWidgetAuth).not.toHaveBeenCalled()
    expect(hoisted.getOptionalWidgetAuth).not.toHaveBeenCalled()
    expectWidgetAuthOnly()
    expect(hoisted.run.getWidgetTeamAvatars).toHaveBeenCalled()
  })
})

describe('widgetCreateMyTicketFn due date', () => {
  it('passes the proposed dueAt through to the shared run helper unchanged', async () => {
    await widgetCreateMyTicketFn({
      data: { title: 'Broken login', dueAt: '2026-11-03T23:59:00-08:00' },
    })
    const [ctx, data] = hoisted.run.createMyTicket.mock.calls[0]
    expect(ctx).toBe(WIDGET_CTX)
    expect(data).toMatchObject({ title: 'Broken login', dueAt: '2026-11-03T23:59:00-08:00' })
  })

  it('rejects a date-only or garbage dueAt before auth or the run helper', async () => {
    for (const dueAt of ['2026-11-03', 'whenever', 20261103]) {
      await expect(
        widgetCreateMyTicketFn({ data: { title: 'Broken login', dueAt } as never })
      ).rejects.toThrow()
    }
    expect(hoisted.requireWidgetAuth).not.toHaveBeenCalled()
    expect(hoisted.run.createMyTicket).not.toHaveBeenCalled()
  })
})

describe('widget help reads pick a language the help center has', () => {
  const READER = expect.anything()

  it('lists collections in the default language when the visitor language is not enabled', async () => {
    await widgetListPublicCategoriesFn({ data: { locale: 'de' } })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('en', READER)
  })

  it('lists collections in the visitor language when it is enabled', async () => {
    await widgetListPublicCategoriesFn({ data: { locale: 'fr' } })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('fr', READER)
  })

  it("lists the Home popular articles in the visitor's language when it is enabled", async () => {
    hoisted.run.listPublicArticles.mockResolvedValue({
      items: [{ id: 'art_1', title: 'Invoices' }],
      nextCursor: null,
      hasMore: false,
    })
    hoisted.run.localizeArticles.mockResolvedValue([{ id: 'art_1', title: 'Factures' }])

    const res = await widgetListPublicArticlesFn({ data: { limit: 4, locale: 'fr-CA' } })

    expect(hoisted.run.listPublicArticles).toHaveBeenCalledWith({ limit: 4 }, READER)
    expect(hoisted.run.localizeArticles).toHaveBeenCalledWith(
      [{ id: 'art_1', title: 'Invoices' }],
      'fr'
    )
    expect(res.items).toEqual([{ id: 'art_1', title: 'Factures' }])
  })

  it('lists collections in another regional form of the visitor language when only that one is enabled', async () => {
    hoisted.run.getHelpCenterConfig.mockResolvedValue({
      locales: { default: 'en', additional: ['pt-br'], chrome: {} },
    })
    await widgetListPublicCategoriesFn({ data: { locale: 'pt-pt' } })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('pt-br', READER)
  })

  it('opens a sibling-language article without calling it untranslated', async () => {
    hoisted.run.getHelpCenterConfig.mockResolvedValue({
      locales: { default: 'en', additional: ['pt-br'], chrome: {} },
    })
    const article = await widgetResolvePublicArticleRefFn({
      data: { ref: 'getting-started', locale: 'pt-pt' },
    })
    expect(article?.resolvedLocale).toBe('pt-br')
  })

  it('keeps a main-language reader on the main language when a sibling is an extra language', async () => {
    hoisted.run.getHelpCenterConfig.mockResolvedValue({
      locales: { default: 'pt-br', additional: ['pt-pt'], chrome: {} },
    })
    await widgetListPublicCategoriesFn({ data: { locale: 'pt-br' } })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('pt-br', READER)
  })

  it('never lists Simplified Chinese for a Traditional Chinese reader', async () => {
    hoisted.run.getHelpCenterConfig.mockResolvedValue({
      locales: { default: 'en', additional: ['zh-cn'], chrome: {} },
    })
    await widgetListPublicCategoriesFn({ data: { locale: 'zh-tw' } })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('en', READER)
  })

  it('uses the help center default when no locale is sent', async () => {
    hoisted.run.getHelpCenterConfig.mockResolvedValue({
      locales: { default: 'nl', additional: [], chrome: {} },
    })
    await widgetListPublicCategoriesFn({ data: {} })
    expect(hoisted.run.listPublicCategoriesWithFallback).toHaveBeenCalledWith('nl', READER)
  })

  it("lists a collection's articles in the default language when the visitor language is not enabled", async () => {
    await widgetListPublicArticlesForCategoryFn({ data: { categoryId: 'cat_1', locale: 'de' } })
    expect(hoisted.run.listPublicArticlesForCategoryWithFallback).toHaveBeenCalledWith(
      'cat_1',
      'en',
      READER
    )
  })

  it('opens an article in the default language when the visitor language is not enabled', async () => {
    const article = await widgetResolvePublicArticleRefFn({
      data: { ref: 'getting-started', locale: 'de' },
    })
    expect(hoisted.run.getPublicArticleBySlugForLocale).toHaveBeenCalledWith(
      'getting-started',
      'en',
      READER
    )
    expect(article?.resolvedLocale).toBe('en')
  })
})

describe('widget composer files', () => {
  it('a new post and a comment hand their files, with the widget identity, to the shared helpers', async () => {
    const attachments = [{ fileId: 'file_1' }]

    await widgetCreatePublicPostFn({ data: { boardId: 'board_1', title: 'Idea', attachments } })
    await widgetCreateCommentFn({ data: { postId: 'post_1', content: 'Hi', attachments } })

    expect(hoisted.run.createPublicPost).toHaveBeenCalledWith(
      WIDGET_CTX,
      expect.objectContaining({ attachments })
    )
    expect(hoisted.run.createComment).toHaveBeenCalledWith(
      WIDGET_CTX,
      expect.objectContaining({ attachments })
    )
    expectWidgetAuthOnly()
  })

  it('passes an attachment refusal back to the widget as the value it is', async () => {
    const refusal = { ok: false, code: 'ATTACHMENTS_SIGN_IN', message: 'Sign in to attach files.' }
    hoisted.run.createComment.mockResolvedValueOnce(refusal)

    await expect(
      widgetCreateCommentFn({
        data: { postId: 'post_1', content: 'Hi', attachments: [{ fileId: 'file_1' }] },
      })
    ).resolves.toEqual(refusal)
  })
})
