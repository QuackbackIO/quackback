import { describe, it, expect, vi } from 'vitest'
import type { PostStatusId, PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

// `createServerFn` needs the TanStack Start build transform; stub it so importing
// the module under test only registers the (never-run) handler. The viewer-gated
// resolvers are dynamically imported inside that handler, so they never load here
// — we exercise the pure projection/resolve helpers with injected fakes instead.
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = { validator: () => chain, handler: () => chain }
    return chain
  },
}))

import {
  projectPostPreview,
  projectChangelogPreview,
  projectArticlePreview,
  projectTicketPreview,
  scopeTicketEmbed,
  resolveEmbed,
  resolveEmbedAuth,
} from '../embeds'
import type { EmbedResolverDeps, TicketEmbedRow } from '../embeds'
import type { AuthContext } from '../auth-helpers'
import { allOnPrimary } from '@/lib/shared/section-links'

const sid = (s: string) => s as PostStatusId

const POST_DETAIL = {
  id: 'post_01ktjwt5tyf6br9mw521h13n6n',
  title: 'Dark mode',
  content: 'A native solution would be much appreciated.',
  voteCount: 42,
  statusId: sid('post_status_01abc'),
  board: { name: 'Features', slug: 'features' },
  tags: [{ id: 'tag_1', name: 'Feature', color: '#6366f1' }],
  authorName: 'Marcus Garcia',
  authorAvatarUrl: null,
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
}
const STATUSES = [
  { id: sid('post_status_01abc'), name: 'Planned', color: '#3b82f6' },
  { id: sid('post_status_01xyz'), name: 'Shipped', color: '#22c55e' },
]

// Canonical portal base injected into the projections (the server fn passes
// config.baseUrl). The `url` it yields is the absolute, viewer-shareable link a
// new-tab embed (e.g. in the widget) opens.
const BASE = allOnPrimary('https://feedback.example.com')
// The same workspace with its help center, changelog and support on their own hosts.
const ON_HOSTS = {
  ...BASE,
  help: 'https://help.acme.com',
  changelog: 'https://news.acme.com',
  support: 'https://support.acme.com',
  feedback: 'https://ideas.acme.com',
}

describe('projectPostPreview', () => {
  it('projects a post with its resolved status name + color + absolute url', () => {
    expect(projectPostPreview(POST_DETAIL, STATUSES, BASE)).toEqual({
      kind: 'post',
      postId: 'post_01ktjwt5tyf6br9mw521h13n6n',
      title: 'Dark mode',
      excerpt: 'A native solution would be much appreciated.',
      voteCount: 42,
      statusName: 'Planned',
      statusColor: '#3b82f6',
      boardName: 'Features',
      boardSlug: 'features',
      tags: [{ id: 'tag_1', name: 'Feature', color: '#6366f1' }],
      authorName: 'Marcus Garcia',
      authorAvatarUrl: null,
      createdAt: '2026-01-02T03:04:05.000Z',
      url: 'https://feedback.example.com/b/features/posts/post_01ktjwt5tyf6br9mw521h13n6n',
    })
  })
  it('nulls the status fields when the post has no status', () => {
    const r = projectPostPreview({ ...POST_DETAIL, statusId: null }, STATUSES, BASE)
    expect(r.statusName).toBeNull()
    expect(r.statusColor).toBeNull()
  })
  it('nulls the status fields when the status id is not in the taxonomy', () => {
    const r = projectPostPreview(
      { ...POST_DETAIL, statusId: sid('post_status_gone') },
      STATUSES,
      BASE
    )
    expect(r.statusName).toBeNull()
    expect(r.statusColor).toBeNull()
  })
  it('joins the post url cleanly when the base has a trailing slash', () => {
    const r = projectPostPreview(
      POST_DETAIL,
      STATUSES,
      allOnPrimary('https://feedback.example.com/')
    )
    expect(r.url).toBe(
      'https://feedback.example.com/b/features/posts/post_01ktjwt5tyf6br9mw521h13n6n'
    )
  })
})

describe('projectChangelogPreview', () => {
  it('projects a changelog entry with an ISO publishedAt + absolute url', () => {
    expect(
      projectChangelogPreview(
        {
          id: 'changelog_01ktjwt5tyf6br9mwcz1vskk44',
          title: 'v2 is here',
          publishedAt: new Date('2026-01-02T03:04:05.000Z'),
        },
        BASE
      )
    ).toEqual({
      kind: 'changelog',
      entryId: 'changelog_01ktjwt5tyf6br9mwcz1vskk44',
      title: 'v2 is here',
      publishedAt: '2026-01-02T03:04:05.000Z',
      url: 'https://feedback.example.com/changelog/changelog_01ktjwt5tyf6br9mwcz1vskk44',
    })
  })
  it('carries a calendar override through to the card', () => {
    const publishedAt = new Date('2026-01-02T12:00:00Z')
    expect(
      projectChangelogPreview({ id: 'changelog_x', title: 't', publishedAt, dateOnly: true }, BASE)
    ).toMatchObject({
      publishedAt: publishedAt.toISOString(),
      dateOnly: true,
    })
  })
  it('tolerates a null publishedAt', () => {
    expect(
      projectChangelogPreview({ id: 'changelog_x', title: 't', publishedAt: null }, BASE)
        .publishedAt
    ).toBeNull()
  })
})

describe('resolveEmbed', () => {
  const baseDeps: EmbedResolverDeps = {
    getPostDetail: async () => POST_DETAIL,
    listStatuses: async () => STATUSES,
    getChangelog: async () => ({
      id: 'changelog_01ktjwt5tyf6br9mwcz1vskk44',
      title: 'v2 is here',
      publishedAt: new Date('2026-01-02T03:04:05.000Z'),
    }),
    getArticle: async () => null,
    getTicket: async () => null,
  }
  const actor = {} as never

  it('resolves a post happy path through the injected resolvers', async () => {
    const r = await resolveEmbed('post', POST_DETAIL.id, actor, baseDeps, BASE)
    expect(r).toMatchObject({
      kind: 'post',
      title: 'Dark mode',
      statusName: 'Planned',
      url: 'https://feedback.example.com/b/features/posts/post_01ktjwt5tyf6br9mw521h13n6n',
    })
  })
  it('resolves a changelog happy path through the injected resolver', async () => {
    const r = await resolveEmbed(
      'changelog',
      'changelog_01ktjwt5tyf6br9mwcz1vskk44',
      actor,
      baseDeps,
      BASE
    )
    expect(r).toMatchObject({
      kind: 'changelog',
      title: 'v2 is here',
      url: 'https://feedback.example.com/changelog/changelog_01ktjwt5tyf6br9mwcz1vskk44',
    })
  })
  it('returns unavailable when the post resolver yields null', async () => {
    const r = await resolveEmbed(
      'post',
      POST_DETAIL.id,
      actor,
      {
        ...baseDeps,
        getPostDetail: async () => null,
      },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })
  it('returns unavailable (no exception escapes) when the post resolver throws', async () => {
    const r = await resolveEmbed(
      'post',
      POST_DETAIL.id,
      actor,
      {
        ...baseDeps,
        getPostDetail: async () => {
          throw new Error('gated')
        },
      },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })
  it('returns unavailable when the changelog resolver throws not-found', async () => {
    const r = await resolveEmbed(
      'changelog',
      'changelog_x',
      actor,
      {
        ...baseDeps,
        getChangelog: async () => {
          throw new Error('not found')
        },
      },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })
})

// ---------------------------------------------------------------------------
// Article embed
// ---------------------------------------------------------------------------

const ARTICLE_INPUT = {
  slug: 'how-to-reset-password',
  title: 'How to reset your password',
  content: 'To reset your password, click Forgot password on the login page.',
  description: null as string | null,
  category: { slug: 'getting-started' },
}

describe('projectArticlePreview', () => {
  it('projects an article with title, excerpt, and absolute url', () => {
    expect(projectArticlePreview(ARTICLE_INPUT, BASE)).toEqual({
      kind: 'article',
      articleId: 'how-to-reset-password',
      categorySlug: 'getting-started',
      title: 'How to reset your password',
      excerpt: 'To reset your password, click Forgot password on the login page.',
      url: 'https://feedback.example.com/hc/articles/getting-started/how-to-reset-password',
    })
  })

  it('uses description as excerpt when content is absent', () => {
    const r = projectArticlePreview(
      { ...ARTICLE_INPUT, content: '', description: 'A short summary.' },
      BASE
    )
    expect(r.excerpt).toBe('A short summary.')
  })

  it('nulls excerpt when both content and description are absent', () => {
    const r = projectArticlePreview({ ...ARTICLE_INPUT, content: '', description: null }, BASE)
    expect(r.excerpt).toBeNull()
  })

  it('joins the article url cleanly when the base has a trailing slash', () => {
    const r = projectArticlePreview(ARTICLE_INPUT, allOnPrimary('https://feedback.example.com/'))
    expect(r.url).toBe(
      'https://feedback.example.com/hc/articles/getting-started/how-to-reset-password'
    )
  })
})

describe('resolveEmbed — article', () => {
  const actor = {} as never
  const articleDeps: EmbedResolverDeps = {
    getPostDetail: async () => POST_DETAIL,
    listStatuses: async () => STATUSES,
    getChangelog: async () => ({
      id: 'changelog_01ktjwt5tyf6br9mwcz1vskk44',
      title: 'v2 is here',
      publishedAt: new Date('2026-01-02T03:04:05.000Z'),
    }),
    getArticle: async () => ARTICLE_INPUT,
    getTicket: async () => null,
  }

  it('resolves an article happy path through the injected resolver', async () => {
    const r = await resolveEmbed('article', 'how-to-reset-password', actor, articleDeps, BASE)
    expect(r).toMatchObject({
      kind: 'article',
      title: 'How to reset your password',
      url: 'https://feedback.example.com/hc/articles/getting-started/how-to-reset-password',
    })
  })

  it('returns unavailable when the article resolver yields null', async () => {
    const r = await resolveEmbed(
      'article',
      'unknown-slug',
      actor,
      { ...articleDeps, getArticle: async () => null },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })

  it('returns unavailable (no exception escapes) when the article resolver throws', async () => {
    const r = await resolveEmbed(
      'article',
      'slug',
      actor,
      {
        ...articleDeps,
        getArticle: async () => {
          throw new Error('private')
        },
      },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })
})

// ---------------------------------------------------------------------------
// Ticket embed
// ---------------------------------------------------------------------------

const REQUESTER = 'principal_01requester' as PrincipalId

const TICKET_ROW: TicketEmbedRow = {
  id: 'ticket_01ktjwt5tyf6br9mw521h13n6n',
  number: 142,
  title: 'Cannot log in',
  type: 'customer',
  requesterPrincipalId: REQUESTER,
  deletedAt: null,
  conversationId: 'conversation_01pair',
  teamVisible: true,
  statusLabel: 'In progress',
  statusColor: '#3b82f6',
  priority: 'high',
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
}

function actorOf(over: Partial<Actor>): Actor {
  return {
    principalId: null,
    role: 'user',
    principalType: 'user',
    segmentIds: new Set(),
    ...over,
  } as Actor
}

const requesterActor = actorOf({ principalId: REQUESTER, role: 'user' })
const otherVisitorActor = actorOf({ principalId: 'principal_01other' as PrincipalId, role: 'user' })
const teamActor = actorOf({ principalId: 'principal_01agent' as PrincipalId, role: 'member' })

describe('projectTicketPreview', () => {
  it('projects a ticket with its reference, stage label, priority, and absolute url', () => {
    expect(projectTicketPreview(TICKET_ROW, BASE)).toEqual({
      kind: 'ticket',
      ticketId: 'ticket_01ktjwt5tyf6br9mw521h13n6n',
      conversationId: 'conversation_01pair',
      reference: '#142',
      title: 'Cannot log in',
      statusLabel: 'In progress',
      statusColor: '#3b82f6',
      priority: 'high',
      createdAt: '2026-01-02T03:04:05.000Z',
      // Converged Messages: the requester-facing ticket URL is the pair's
      // conversation thread.
      url: 'https://feedback.example.com/support/conversation_01pair',
    })
  })
  it('tolerates a null stage label and createdAt', () => {
    const r = projectTicketPreview({ ...TICKET_ROW, statusLabel: null, createdAt: null }, BASE)
    expect(r.statusLabel).toBeNull()
    expect(r.createdAt).toBeNull()
  })
  it('links an internal ticket (no pair conversation) to the admin inbox', () => {
    const r = projectTicketPreview(
      { ...TICKET_ROW, type: 'back_office', conversationId: null },
      BASE
    )
    expect(r.url).toBe(`https://feedback.example.com/admin/inbox?i=${TICKET_ROW.id}`)
  })
  it('joins the ticket url cleanly when the base has a trailing slash', () => {
    const r = projectTicketPreview(TICKET_ROW, allOnPrimary('https://feedback.example.com/'))
    expect(r.url).toBe('https://feedback.example.com/support/conversation_01pair')
  })
})

describe('scopeTicketEmbed', () => {
  it('lets the ticket requester see their own customer ticket', () => {
    expect(scopeTicketEmbed(TICKET_ROW, requesterActor)).toEqual(TICKET_ROW)
  })
  it('lets a team member see the ticket even when they are not the requester', () => {
    expect(scopeTicketEmbed(TICKET_ROW, teamActor)).toEqual(TICKET_ROW)
  })
  it('hides the ticket from a team member whose ticket filter leaves it out', () => {
    expect(scopeTicketEmbed({ ...TICKET_ROW, teamVisible: false }, teamActor)).toBeNull()
  })
  it('hides the ticket from a different visitor principal', () => {
    expect(scopeTicketEmbed(TICKET_ROW, otherVisitorActor)).toBeNull()
  })
  it('hides the ticket from an anonymous viewer with no principal', () => {
    expect(scopeTicketEmbed(TICKET_ROW, actorOf({ principalId: null }))).toBeNull()
  })
  it('hides a soft-deleted ticket from the requester', () => {
    expect(scopeTicketEmbed({ ...TICKET_ROW, deletedAt: new Date() }, requesterActor)).toBeNull()
  })
  it('hides a soft-deleted ticket even from a team member', () => {
    expect(scopeTicketEmbed({ ...TICKET_ROW, deletedAt: new Date() }, teamActor)).toBeNull()
  })
  it('does not treat a matching principal on a non-customer ticket as the requester', () => {
    // A back_office ticket that happens to carry a matching requester principal
    // is still internal — only a team member may embed it.
    const backOffice: TicketEmbedRow = { ...TICKET_ROW, type: 'back_office' }
    expect(scopeTicketEmbed(backOffice, requesterActor)).toBeNull()
    expect(scopeTicketEmbed(backOffice, teamActor)).toEqual(backOffice)
  })
})

describe('resolveEmbed — ticket', () => {
  const ticketDeps: EmbedResolverDeps = {
    getPostDetail: async () => POST_DETAIL,
    listStatuses: async () => STATUSES,
    getChangelog: async () => null,
    getArticle: async () => null,
    getTicket: async () => TICKET_ROW,
  }

  it('resolves a ticket happy path through the injected resolver', async () => {
    const r = await resolveEmbed('ticket', TICKET_ROW.id, requesterActor as never, ticketDeps, BASE)
    expect(r).toMatchObject({
      kind: 'ticket',
      reference: '#142',
      title: 'Cannot log in',
      url: 'https://feedback.example.com/support/conversation_01pair',
    })
  })

  it('returns unavailable when the ticket resolver yields null (viewer denied)', async () => {
    const r = await resolveEmbed(
      'ticket',
      TICKET_ROW.id,
      otherVisitorActor as never,
      { ...ticketDeps, getTicket: async () => null },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })

  it('returns unavailable (no exception escapes) when the ticket resolver throws', async () => {
    const r = await resolveEmbed(
      'ticket',
      TICKET_ROW.id,
      requesterActor as never,
      {
        ...ticketDeps,
        getTicket: async () => {
          throw new Error('boom')
        },
      },
      BASE
    )
    expect(r).toEqual({ unavailable: true })
  })
})

describe("embed links on each section's own host", () => {
  it('links a post at the feedback host', () => {
    expect(projectPostPreview(POST_DETAIL, STATUSES, ON_HOSTS).url).toBe(
      'https://ideas.acme.com/b/features/posts/post_01ktjwt5tyf6br9mw521h13n6n'
    )
  })
  it('links a changelog entry at the changelog host', () => {
    const r = projectChangelogPreview(
      { id: 'changelog_x', title: 't', publishedAt: null },
      ON_HOSTS
    )
    expect(r.url).toBe('https://news.acme.com/changelog/changelog_x')
  })
  it('links an article at the help center host, keeping its /hc path', () => {
    expect(projectArticlePreview(ARTICLE_INPUT, ON_HOSTS).url).toMatch(
      /^https:\/\/help\.acme\.com\/hc\/articles\//
    )
  })
  it('links a ticket at the support host, and an internal one at the primary inbox', () => {
    expect(projectTicketPreview(TICKET_ROW, ON_HOSTS).url).toBe(
      'https://support.acme.com/support/conversation_01pair'
    )
    const internal = projectTicketPreview(
      { ...TICKET_ROW, type: 'back_office', conversationId: null },
      ON_HOSTS
    )
    expect(internal.url).toBe(`https://feedback.example.com/admin/inbox?i=${TICKET_ROW.id}`)
  })
})

describe('resolveEmbedAuth', () => {
  const siteAuth = { scope: 'portal' } as unknown as AuthContext
  const widgetAuth = { scope: 'widget' } as unknown as AuthContext

  it('uses the site session when there is one', async () => {
    const widget = vi.fn(async () => widgetAuth)
    expect(await resolveEmbedAuth({ site: async () => siteAuth, widget })).toBe(siteAuth)
    expect(widget).not.toHaveBeenCalled()
  })

  it('falls back to the widget session, so a widget customer can see their own ticket', async () => {
    expect(await resolveEmbedAuth({ site: async () => null, widget: async () => widgetAuth })).toBe(
      widgetAuth
    )
  })

  it('stays anonymous when neither session is present', async () => {
    expect(await resolveEmbedAuth({ site: async () => null, widget: async () => null })).toBeNull()
  })
})
