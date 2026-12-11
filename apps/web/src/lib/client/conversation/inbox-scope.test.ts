import { describe, it, expect } from 'vitest'
import type {
  ConversationTagId,
  SegmentId,
  CompanyId,
  TeamId,
  ConversationViewId,
} from '@quackback/ids'
import {
  navFromSearch,
  buildListParams,
  buildInboxListParams,
  usesUnifiedInboxList,
  normalizeTriageFacet,
  normalizeInboxChannel,
  facetToStatusFilter,
  isTicketInboxView,
  ticketTypeForView,
  ticketCategoryForView,
  isInboxView,
  inboxNavKey,
  inboxScopeHasRefinements,
  type InboxNavItem,
} from './inbox-scope'
import { registerChannelDescriptor, unregisterChannelDescriptor } from '@/lib/shared/channels'
import {
  TEST_CHANNEL_ID,
  testChannelDescriptor,
} from '@/lib/shared/channels/__tests__/test-channel.fixture'

const tagId = 'conversation_tag_x' as ConversationTagId
const segId = 'segment_y' as SegmentId
const companyId = 'company_z' as CompanyId
const teamId = 'team_t' as TeamId
const viewId = 'conversation_view_v' as ConversationViewId

describe('navFromSearch', () => {
  it('resolves a tag scope', () => {
    expect(navFromSearch({ tag: tagId })).toEqual({ kind: 'tag', tagId })
  })

  it('resolves a segment scope when there is no tag', () => {
    expect(navFromSearch({ segment: segId })).toEqual({ kind: 'segment', segmentId: segId })
  })

  it('prefers tag over segment over view (exclusive precedence)', () => {
    expect(navFromSearch({ tag: tagId, segment: segId, view: 'mine' })).toEqual({
      kind: 'tag',
      tagId,
    })
    expect(navFromSearch({ segment: segId, view: 'mine' })).toEqual({
      kind: 'segment',
      segmentId: segId,
    })
  })

  it('falls back to the view, defaulting to "all"', () => {
    expect(navFromSearch({ view: 'unassigned' })).toEqual({ kind: 'view', view: 'unassigned' })
    expect(navFromSearch({})).toEqual({ kind: 'view', view: 'all' })
  })

  it('resolves team + custom scopes with precedence custom > team > tag', () => {
    expect(navFromSearch({ team: teamId })).toEqual({ kind: 'team', teamId })
    expect(navFromSearch({ viewId })).toEqual({ kind: 'custom', viewId })
    // custom wins over everything; team wins over tag/segment/view.
    expect(navFromSearch({ viewId, team: teamId, tag: tagId })).toEqual({ kind: 'custom', viewId })
    expect(navFromSearch({ team: teamId, tag: tagId, view: 'mine' })).toEqual({
      kind: 'team',
      teamId,
    })
  })
})

describe('inboxNavKey', () => {
  it('namespaces every scope kind so query keys never collide', () => {
    expect(inboxNavKey({ kind: 'view', view: 'all' })).toBe('view:all')
    expect(inboxNavKey({ kind: 'tag', tagId })).toBe(`tag:${tagId}`)
    expect(inboxNavKey({ kind: 'segment', segmentId: segId })).toBe(`segment:${segId}`)
    expect(inboxNavKey({ kind: 'team', teamId })).toBe(`team:${teamId}`)
    expect(inboxNavKey({ kind: 'custom', viewId })).toBe(`custom:${viewId}`)
  })
})

describe('buildListParams', () => {
  const view = (v: 'mine' | 'unassigned' | 'all' | 'mentions' | 'spam' | 'test'): InboxNavItem => ({
    kind: 'view',
    view: v,
  })

  it('maps a tag scope to tagIds, carrying status/priority/search', () => {
    expect(buildListParams({ kind: 'tag', tagId }, 'open', 'high', 'refund')).toEqual({
      tagIds: [tagId],
      status: 'open',
      priority: 'high',
      search: 'refund',
    })
  })

  it('maps a segment scope to segmentIds', () => {
    expect(buildListParams({ kind: 'segment', segmentId: segId }, 'closed', 'all', '')).toEqual({
      segmentIds: [segId],
      status: 'closed',
      priority: undefined,
      search: undefined,
    })
  })

  it('maps the mentions view to a self-contained feed (no status/priority/assignee)', () => {
    expect(buildListParams(view('mentions'), 'open', 'high', 'hi')).toEqual({
      view: 'mentions',
      search: 'hi',
    })
  })

  it('maps the spam view to a self-contained feed (no status/priority/assignee)', () => {
    expect(buildListParams(view('spam'), 'open', 'high', 'junk')).toEqual({
      view: 'spam',
      search: 'junk',
    })
  })

  it('maps the test view to a self-contained feed across every status', () => {
    expect(buildListParams(view('test'), 'open', 'high', 'hi')).toEqual({
      view: 'test',
      search: 'hi',
    })
  })

  it('maps assignee queues, dropping "all" status/priority to undefined', () => {
    expect(buildListParams(view('mine'), 'all', 'all', '')).toEqual({
      status: undefined,
      priority: undefined,
      assignee: 'mine',
      search: undefined,
    })
    expect(buildListParams(view('unassigned'), 'open', 'all', '')).toEqual({
      status: 'open',
      priority: undefined,
      assignee: 'unassigned',
      search: undefined,
    })
    expect(buildListParams(view('all'), 'open', 'all', '')).toEqual({
      status: 'open',
      priority: undefined,
      assignee: 'all',
      search: undefined,
    })
  })

  it('carries the optional company refinement across scopes', () => {
    expect(buildListParams(view('all'), 'open', 'all', '', companyId)).toMatchObject({
      assignee: 'all',
      companyId,
    })
    expect(buildListParams({ kind: 'tag', tagId }, 'open', 'all', '', companyId)).toMatchObject({
      tagIds: [tagId],
      companyId,
    })
  })

  it('carries a non-default sort but omits the implicit "recent" default', () => {
    expect(buildListParams(view('all'), 'open', 'all', '', undefined, 'waiting')).toMatchObject({
      assignee: 'all',
      sort: 'waiting',
    })
    // 'recent' is the server default, so it is dropped to keep params stable.
    expect(
      buildListParams(view('all'), 'open', 'all', '', undefined, 'recent').sort
    ).toBeUndefined()
  })

  it('swaps which sort is implicit once a search term is active', () => {
    // Relevance is the DEFAULT order for a searched list, so it is the value
    // that drops out — and 'recent' becomes an explicit choice that has to
    // reach the server, or a chronological scan of the matches is impossible.
    expect(buildListParams(view('all'), 'open', 'all', 'refund', undefined, 'recent').sort).toBe(
      'recent'
    )
    expect(buildListParams(view('all'), 'open', 'all', 'refund', undefined, 'oldest').sort).toBe(
      'oldest'
    )
    expect(
      buildListParams(view('all'), 'open', 'all', 'refund', undefined, 'relevance').sort
    ).toBeUndefined()
    // Without a term relevance has nothing to score, so it drops out too.
    expect(
      buildListParams(view('all'), 'open', 'all', '', undefined, 'relevance').sort
    ).toBeUndefined()
  })

  it('carries an explicit channel filter on conversation scopes', () => {
    expect(
      buildListParams(
        view('all'),
        'open',
        'all',
        '',
        undefined,
        undefined,
        undefined,
        undefined,
        'email'
      )
    ).toMatchObject({
      assignee: 'all',
      channel: 'email',
    })
    expect(
      buildListParams(
        { kind: 'team', teamId },
        'open',
        'all',
        '',
        undefined,
        undefined,
        undefined,
        undefined,
        'messenger'
      )
    ).toMatchObject({ teamId, channel: 'messenger' })
    expect(buildListParams(view('all'), 'open', 'all', '')).not.toHaveProperty('channel')
  })

  it('validates the inbox channel filter from the descriptor registry', () => {
    expect(normalizeInboxChannel('email')).toBe('email')
    expect(normalizeInboxChannel('messenger')).toBe('messenger')
    expect(normalizeInboxChannel('sms')).toBeUndefined()
    expect(normalizeInboxChannel(undefined)).toBeUndefined()
  })

  it('maps a team scope to a teamId filter', () => {
    expect(buildListParams({ kind: 'team', teamId }, 'open', 'high', 'bug')).toMatchObject({
      teamId,
      status: 'open',
      priority: 'high',
      search: 'bug',
    })
  })

  it('runs a custom view from its pre-translated params (chips ignored)', () => {
    const customParams = {
      status: 'closed' as const,
      waitingOnly: true,
      tagIds: ['conversation_tag_x'],
    }
    // Even though status='open'/priority='high' chips are passed, a custom scope
    // uses ONLY its own rule set (plus search/company/sort).
    expect(
      buildListParams(
        { kind: 'custom', viewId },
        'open',
        'high',
        'refund',
        companyId,
        'oldest',
        customParams
      )
    ).toEqual({
      status: 'closed',
      waitingOnly: true,
      tagIds: ['conversation_tag_x'],
      search: 'refund',
      companyId,
      sort: 'oldest',
    })
  })
})

describe('normalizeTriageFacet', () => {
  it('accepts the canonical facets', () => {
    expect(normalizeTriageFacet('open')).toBe('open')
    expect(normalizeTriageFacet('waiting')).toBe('waiting')
    expect(normalizeTriageFacet('closed')).toBe('closed')
    expect(normalizeTriageFacet('all')).toBe('all')
  })

  it('normalizes the legacy "snoozed" status to "waiting"', () => {
    expect(normalizeTriageFacet('snoozed')).toBe('waiting')
  })

  it('rejects anything else', () => {
    expect(normalizeTriageFacet('bogus')).toBeUndefined()
    expect(normalizeTriageFacet(undefined)).toBeUndefined()
    expect(normalizeTriageFacet(42)).toBeUndefined()
  })
})

describe('facetToStatusFilter', () => {
  it('maps facets back to the legacy conversation StatusFilter shape', () => {
    expect(facetToStatusFilter('open')).toBe('open')
    expect(facetToStatusFilter('waiting')).toBe('snoozed')
    expect(facetToStatusFilter('closed')).toBe('closed')
    expect(facetToStatusFilter('all')).toBe('all')
  })
})

describe('ticket inbox views', () => {
  it('isTicketInboxView recognizes every Tickets-section scope', () => {
    expect(isTicketInboxView('tickets_all')).toBe(true)
    expect(isTicketInboxView('tickets_customer')).toBe(true)
    expect(isTicketInboxView('tickets_back_office')).toBe(true)
    expect(isTicketInboxView('tickets_tracker')).toBe(true)
    expect(isTicketInboxView('tickets_watching')).toBe(true)
    expect(isTicketInboxView('mine')).toBe(false)
    expect(isTicketInboxView('quinn')).toBe(false)
  })

  it('ticketTypeForView maps each view to its ticket type', () => {
    expect(ticketTypeForView('tickets_customer')).toBe('customer')
    expect(ticketTypeForView('tickets_back_office')).toBe('back_office')
    expect(ticketTypeForView('tickets_tracker')).toBe('tracker')
  })

  it('ticketCategoryForView leaves the scopes that span every type unfiltered', () => {
    expect(ticketCategoryForView('tickets_all')).toBeUndefined()
    expect(ticketCategoryForView('tickets_watching')).toBeUndefined()
    expect(ticketCategoryForView('tickets_customer')).toBe('customer')
  })

  it('accepts the Watching view in the URL', () => {
    expect(isInboxView('tickets_watching')).toBe(true)
  })

  it('navFromSearch resolves a Tickets-section view like any other view', () => {
    expect(navFromSearch({ view: 'tickets_all' })).toEqual({
      kind: 'view',
      view: 'tickets_all',
    })
  })
})

describe('usesUnifiedInboxList', () => {
  it('routes mine/unassigned/all and team scopes through the unified endpoint', () => {
    expect(usesUnifiedInboxList({ kind: 'view', view: 'mine' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'unassigned' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'all' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'team', teamId })).toBe(true)
  })

  it('routes every Tickets-section scope through the unified endpoint', () => {
    expect(usesUnifiedInboxList({ kind: 'view', view: 'tickets_all' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'tickets_customer' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'tickets_back_office' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'tickets_tracker' })).toBe(true)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'tickets_watching' })).toBe(true)
  })

  it('routes Mentions through the unified endpoint, so mentioned tickets list too', () => {
    expect(usesUnifiedInboxList({ kind: 'view', view: 'mentions' })).toBe(true)
  })

  it('keeps quinn/saved and tag/segment/custom scopes on the legacy endpoint', () => {
    expect(usesUnifiedInboxList({ kind: 'view', view: 'quinn' })).toBe(false)
    expect(usesUnifiedInboxList({ kind: 'view', view: 'saved' })).toBe(false)
    expect(usesUnifiedInboxList({ kind: 'tag', tagId })).toBe(false)
    expect(usesUnifiedInboxList({ kind: 'segment', segmentId: segId })).toBe(false)
    expect(usesUnifiedInboxList({ kind: 'custom', viewId })).toBe(false)
  })

  // Unified inbox §2.8: a custom view with a ticket-only rule routes through
  // the unified endpoint; one with no such rule stays on the legacy path.
  it('routes a custom view through the unified endpoint only when it carries a ticket rule', () => {
    expect(
      usesUnifiedInboxList(
        { kind: 'custom', viewId },
        { rules: [{ field: 'kind', value: 'ticket' }] }
      )
    ).toBe(true)
    expect(
      usesUnifiedInboxList(
        { kind: 'custom', viewId },
        { rules: [{ field: 'status', value: 'open' }] }
      )
    ).toBe(false)
    expect(usesUnifiedInboxList({ kind: 'custom', viewId }, undefined)).toBe(false)
  })
})

describe('buildInboxListParams', () => {
  it('maps Mentions to both kinds, whatever their status, and carries search, company and sort', () => {
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'mentions' },
        'open',
        'high',
        'refund',
        'company_acme' as CompanyId,
        'oldest'
      )
    ).toEqual({
      facet: 'all',
      mentions: true,
      search: 'refund',
      companyId: 'company_acme',
      sort: 'oldest',
    })
  })

  it('maps the mine/unassigned assignee queues to conversation-only kinds', () => {
    expect(buildInboxListParams({ kind: 'view', view: 'mine' }, 'open', 'all', '')).toEqual({
      facet: 'open',
      kinds: ['conversation'],
      assignee: 'me',
      priority: undefined,
      search: undefined,
      companyId: undefined,
      sort: undefined,
    })
    expect(
      buildInboxListParams({ kind: 'view', view: 'unassigned' }, 'waiting', 'high', 'refund')
    ).toEqual({
      facet: 'waiting',
      kinds: ['conversation'],
      assignee: 'unassigned',
      priority: 'high',
      search: 'refund',
      companyId: undefined,
      sort: undefined,
    })
  })

  it('maps "all" to conversations only, with no assignee filter', () => {
    expect(buildInboxListParams({ kind: 'view', view: 'all' }, 'closed', 'all', '')).toEqual({
      facet: 'closed',
      kinds: ['conversation'],
      priority: undefined,
      search: undefined,
      companyId: undefined,
      sort: undefined,
    })
  })

  it('carries an explicit channel filter', () => {
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'all' },
        'open',
        'all',
        '',
        undefined,
        undefined,
        undefined,
        undefined,
        'email'
      )
    ).toMatchObject({ facet: 'open', channel: 'email' })
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '')
    ).not.toHaveProperty('channel')
  })

  it('accepts a registered fixture channel without a new list-params branch', () => {
    registerChannelDescriptor(testChannelDescriptor)
    try {
      expect(normalizeInboxChannel(TEST_CHANNEL_ID)).toBe(TEST_CHANNEL_ID)
      expect(
        buildListParams(
          { kind: 'view', view: 'all' },
          'open',
          'all',
          '',
          undefined,
          undefined,
          undefined,
          undefined,
          TEST_CHANNEL_ID
        )
      ).toMatchObject({ channel: TEST_CHANNEL_ID })
      expect(
        buildInboxListParams(
          { kind: 'view', view: 'all' },
          'open',
          'all',
          '',
          undefined,
          undefined,
          undefined,
          undefined,
          TEST_CHANNEL_ID
        )
      ).toMatchObject({ channel: TEST_CHANNEL_ID })
    } finally {
      unregisterChannelDescriptor(TEST_CHANNEL_ID)
    }
  })

  it('maps a team scope to conversation-only kinds + teamId', () => {
    expect(buildInboxListParams({ kind: 'team', teamId }, 'open', 'all', '', companyId)).toEqual({
      facet: 'open',
      kinds: ['conversation'],
      teamId,
      priority: undefined,
      search: undefined,
      companyId,
      sort: undefined,
    })
  })

  it('maps All tickets to both kinds + the pair-conversation restriction, without a type filter', () => {
    // Convergence Phase 2 alias semantics: a linked pair lists as its ONE
    // conversation row; the ticket branch adds still-standalone rows.
    expect(
      buildInboxListParams({ kind: 'view', view: 'tickets_all' }, 'all', 'all', '')
    ).toMatchObject({
      kinds: ['conversation', 'ticket'],
      ticketType: undefined,
      linkedPairsOnly: true,
    })
  })

  it('maps the Customer tickets scope to both kinds + ticketType + the pair restriction', () => {
    expect(
      buildInboxListParams({ kind: 'view', view: 'tickets_customer' }, 'all', 'all', '')
    ).toMatchObject({
      kinds: ['conversation', 'ticket'],
      ticketType: 'customer',
      linkedPairsOnly: true,
    })
  })

  it('maps Watching to what the caller watches, a watched pair as its conversation row', () => {
    const params = buildInboxListParams(
      { kind: 'view', view: 'tickets_watching' },
      'open',
      'all',
      ''
    )
    expect(params).toMatchObject({
      facet: 'open',
      kinds: ['conversation', 'ticket'],
      linkedPairsOnly: true,
      watching: true,
    })
    expect(params.ticketType).toBeUndefined()
  })

  it('keeps back-office/tracker scopes ticket-only (they never link to a conversation)', () => {
    expect(
      buildInboxListParams({ kind: 'view', view: 'tickets_back_office' }, 'all', 'all', '')
    ).toMatchObject({ kinds: ['ticket'], ticketType: 'back_office' })
    expect(
      buildInboxListParams({ kind: 'view', view: 'tickets_tracker' }, 'all', 'all', '')
    ).toMatchObject({ kinds: ['ticket'], ticketType: 'tracker' })
  })

  it('carries every sort the unified list can run, SLA and waiting longest included', () => {
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '', undefined, 'priority')
        .sort
    ).toBe('priority')
    // 'sla' ranks both kinds by their nearest unmet deadline, so it reaches
    // the endpoint rather than silently listing by most recent activity.
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '', undefined, 'sla').sort
    ).toBe('sla')
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'tickets_all' },
        'open',
        'all',
        '',
        undefined,
        'sla'
      ).sort
    ).toBe('sla')
    // 'waiting' lists every waiting conversation first, tickets after them,
    // so it reaches the endpoint rather than listing by most recent activity.
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '', undefined, 'waiting')
        .sort
    ).toBe('waiting')
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'tickets_all' },
        'open',
        'all',
        '',
        undefined,
        'waiting'
      ).sort
    ).toBe('waiting')
    // The default 'recent' is omitted just like the legacy buildListParams.
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '', undefined, 'recent')
        .sort
    ).toBeUndefined()
  })

  it('swaps which sort is implicit once a search term is active', () => {
    // Same contract as the legacy builder: relevance is the searched-list
    // default (so it drops out) and a pinned 'recent' must survive.
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'all' },
        'open',
        'all',
        'refund',
        undefined,
        'recent'
      ).sort
    ).toBe('recent')
    expect(
      buildInboxListParams(
        { kind: 'view', view: 'all' },
        'open',
        'all',
        'refund',
        undefined,
        'relevance'
      ).sort
    ).toBeUndefined()
  })

  // Unified inbox §2.8: a custom view carrying a ticket-only rule is routed
  // here (nav.kind === 'custom'); its OWN rules fully determine the params —
  // the passed-in facet/priority chips are ignored, mirroring how
  // buildListParams ignores them for a custom view on the legacy path.
  it('a custom view with ticket rules ignores the URL facet/priority and uses its own rules', () => {
    expect(
      buildInboxListParams(
        { kind: 'custom', viewId },
        'open',
        'urgent',
        'refund',
        companyId,
        undefined,
        {
          rules: [
            { field: 'ticket_type', value: 'customer' },
            { field: 'ticket_status_category', value: 'open' },
          ],
        }
      )
    ).toEqual({
      facet: 'open',
      kinds: ['ticket'],
      ticketType: 'customer',
      ticketStage: undefined,
      assignee: undefined,
      teamId: undefined,
      priority: undefined,
      search: 'refund',
      companyId,
      sort: undefined,
    })
  })

  it('reproduces the old tickets page: kind=ticket, type=customer, category=open', () => {
    const result = buildInboxListParams(
      { kind: 'custom', viewId },
      'all',
      'all',
      '',
      undefined,
      undefined,
      {
        rules: [
          { field: 'kind', value: 'ticket' },
          { field: 'ticket_type', value: 'customer' },
          { field: 'ticket_status_category', value: 'open' },
        ],
      }
    )
    expect(result.kinds).toEqual(['ticket'])
    expect(result.ticketType).toBe('customer')
    expect(result.facet).toBe('open')
  })

  it('carries the due-date sort to the unified endpoint (it ranks both kinds)', () => {
    expect(
      buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '', undefined, 'due').sort
    ).toBe('due')
  })

  it('threads the Due date filter through every built-in unified scope', () => {
    const scopes: InboxNavItem[] = [
      { kind: 'view', view: 'mine' },
      { kind: 'view', view: 'unassigned' },
      { kind: 'view', view: 'all' },
      { kind: 'team', teamId },
      { kind: 'view', view: 'tickets_all' },
      { kind: 'view', view: 'tickets_back_office' },
    ]
    for (const nav of scopes) {
      const params = buildInboxListParams(
        nav,
        'open',
        'all',
        '',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        'overdue'
      )
      expect(params.due).toBe('overdue')
    }
  })

  it('omits due when no Due date filter is set (stable params and query keys)', () => {
    const params = buildInboxListParams({ kind: 'view', view: 'all' }, 'open', 'all', '')
    expect('due' in params).toBe(false)
  })

  it('a custom view applies its own ticket_due rule, ignoring the URL filter, and keeps both kinds', () => {
    const params = buildInboxListParams(
      { kind: 'custom', viewId },
      'open',
      'all',
      '',
      undefined,
      undefined,
      { rules: [{ field: 'ticket_due', value: 'due_soon' }] },
      undefined,
      undefined,
      'overdue'
    )
    expect(params.due).toBe('due_soon')
    // A due rule alone never narrows to tickets: linked tickets list as their
    // conversation's row.
    expect(params.kinds).toBeUndefined()
  })
})

describe('inboxScopeHasRefinements', () => {
  it('is true for the queue, label, segment and team scopes', () => {
    expect(inboxScopeHasRefinements({ kind: 'view', view: 'all' })).toBe(true)
    expect(inboxScopeHasRefinements({ kind: 'tag', tagId })).toBe(true)
    expect(inboxScopeHasRefinements({ kind: 'segment', segmentId: segId })).toBe(true)
  })

  it('is false for custom views and the self-contained feeds', () => {
    expect(
      inboxScopeHasRefinements({
        kind: 'custom',
        viewId: 'conversation_view_v' as ConversationViewId,
      })
    ).toBe(false)
    for (const view of ['mentions', 'spam', 'created_by_me', 'test'] as const) {
      expect(inboxScopeHasRefinements({ kind: 'view', view })).toBe(false)
    }
  })
})
