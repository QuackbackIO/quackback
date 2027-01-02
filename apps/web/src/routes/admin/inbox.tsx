import type { MessageDescriptor } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { createFileRoute, Navigate, redirect } from '@tanstack/react-router'
import { PermissionDeniedPage } from '@/components/shared/error-page'
import { canOpenAdminPage } from '@/lib/shared/admin-page-access'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ChatBubbleLeftRightIcon, TicketIcon } from '@heroicons/react/24/solid'
import { isValidTypeId } from '@quackback/ids'
import type {
  ConversationId,
  ConversationMessageId,
  ConversationViewId,
  CompanyId,
  TicketId,
  TicketStatusId,
} from '@quackback/ids'
import { isFieldSort, type InboxOrder } from '@/lib/shared/conversation/field-sort'
import { coerceTicketTypeId } from '@/lib/shared/tickets'
import { conversationIdOf, type ConversationPriority } from '@/lib/shared/conversation/types'
import {
  viewFiltersToListParams,
  type ConversationViewAttributeRule,
  isConversationSort,
  defaultConversationSort,
  explicitConversationSort,
  type ConversationViewDTO,
} from '@/lib/shared/conversation/views'
import {
  AgentConversationThread,
  type ThreadComposerHandle,
} from '@/components/conversation/agent-conversation-thread'
import type { ComposerMode } from '@/components/conversation/composer-ai-actions'
import {
  agentEventChangesInboxCounts,
  agentEventChangesInboxList,
  companionRefreshFallback,
  applyAgentThreadEvent,
  applyTicketThreadEvent,
  type AgentThreadCache,
  type TicketThreadCache,
} from '@/components/conversation/events-reducer'
import { conversationKeys } from '@/components/conversation/query-keys'
import { ConversationListColumn } from '@/components/admin/conversation/conversation-list-column'
import {
  SavedMessagesColumn,
  type SavedMessageTarget,
} from '@/components/admin/conversation/saved-messages-column'
import {
  BulkActionBar,
  type BulkFieldControl,
  type BulkMenuId,
} from '@/components/admin/conversation/bulk-action-bar'
import { InboxCommandBar } from '@/components/admin/conversation/inbox-command-bar'
import { ShortcutHelpPanel } from '@/components/admin/conversation/shortcut-help-panel'
import { DETAIL_PANEL_MEDIA_QUERY } from '@/lib/client/conversation/detail-panel'
import { useInboxKeyboard } from '@/components/admin/conversation/use-inbox-keyboard'
import {
  useBulkConversationUpdate,
  type BulkConversationAction,
  type BulkConversationSummary,
  unsentReplies,
} from '@/lib/client/mutations/conversation-bulk'
import type { InboxActionId } from '@/lib/shared/conversation/inbox-actions'
import {
  assignConversationFn,
  setConversationPriorityFn,
  setConversationStatusFn,
  snoozeConversationFn,
} from '@/lib/server/functions/conversation'
import { addConversationTagFn } from '@/lib/server/functions/conversation-tags'
import { CONVERSATION_TAGS_KEY } from '@/lib/client/hooks/use-conversation-tags'
import { assignConversationTeamFn } from '@/lib/server/functions/teams'
import { bulkUpdateTicketsFn, type BulkTicketActionInput } from '@/lib/server/functions/tickets'
import {
  applyTicketDetail,
  useAssignTicket,
  useSetTicketPriority,
  useSetTicketStatus,
} from '@/lib/client/mutations/inbox'
import {
  InboxNavSidebar,
  isTicketInboxView as isTicketNavView,
  scopeLabelFor,
  useConversationTagsWithCounts,
  useInboxSegmentsWithCounts,
  useInboxTeams,
  useConversationViews,
} from '@/components/admin/conversation/inbox-nav-sidebar'
import { conversationAttributeQueries } from '@/lib/client/queries/conversation-attributes'
import { ConversationViewDialog } from '@/components/admin/conversation/conversation-view-dialog'
import { RequiredAttributesDialog } from '@/components/admin/conversation/required-attributes-dialog'
import { CreateTicketDialog } from '@/components/admin/inbox/create-ticket-dialog'
import { isMissingRequiredAttributesMessage } from '@/lib/shared/conversation/attribute-values'
import { resolveDefaultClosedStatusId } from '@/lib/shared/tickets'
import { inboxTeamsQueryOptions } from '@/lib/client/queries/inbox-teams'
import {
  inboxNavKey,
  inboxScopeHasRefinements,
  isInboxView,
  navFromSearch,
  normalizeTriageFacet,
  normalizeInboxChannel,
  facetToStatusFilter,
  refreshAfterTicketUpdate,
  buildInboxListParams,
  usesUnifiedInboxList,
  ticketTypeForView,
  PRIORITY_VALUES,
  type InboxNavItem,
  type InboxSearch,
} from '@/lib/client/conversation/inbox-scope'
import { catchUpLanguage } from '@/lib/client/conversation/catch-up-language'
import { reconcileCachedThread } from '@/lib/client/conversation/reconcile-cached-thread'
import { applyConversationReadToLists } from '@/lib/client/conversation/inbox-read'
import { itemRefId, selectedTickets } from '@/lib/client/conversation/inbox-cache'
import { coalescedJitter } from '@/lib/client/coalesced-jitter'
import { createOwnSendEchoHold } from '@/components/conversation/thread-echo'
import {
  createInboxRemovalHandler,
  settleOpenItemAfterScopeChange,
} from '@/lib/client/conversation/inbox-removal'
import type { Channel } from '@/lib/shared/channels'
import { conversationInboxQueries } from '@/lib/client/queries/conversation-inbox'
import { inboxQueries, inboxKeys, ticketQueries, ticketKeys } from '@/lib/client/queries/inbox'
import {
  inboxItemRefFromId,
  type InboxItemDTO,
  type InboxTriageFacet,
} from '@/lib/shared/inbox/items'
import { inboxCompaniesQueryOptions, useInboxCompanies } from '@/lib/client/queries/inbox-companies'
import type { TicketDTO } from '@/lib/server/domains/tickets'
import { useConversationStream } from '@/lib/client/hooks/use-conversation-stream'
import { useConversationTyping } from '@/lib/client/hooks/use-conversation-typing'
import { useDebouncedValue } from '@/lib/client/hooks/use-debounced-value'
import { useStableCallback } from '@/lib/client/hooks/use-stable-callback'
import { useInboxListSource } from '@/lib/client/hooks/use-inbox-list-source'
import { useMediaQuery } from '@/lib/client/hooks/use-media-query'
import { useCopilotTabGate } from '@/lib/client/hooks/use-copilot-tab-gate'
import { EmptyState } from '@/components/shared/empty-state'
import { cn } from '@/lib/shared/utils'
import {
  getFirstEnabledAdminProductPath,
  isProductEnabled,
  type FeatureFlags,
} from '@/lib/shared/types/settings'
import {
  useFeatureFlag,
  usePermissions,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { QuinnViewHeader } from '@/components/admin/conversation/quinn-view-header'
import { TestViewHeader } from '@/components/admin/conversation/test-view-header'
import { seedAdminAreas } from '@/lib/shared/i18n'

// URL is the source of truth for open item + filters (refresh-safe, shareable).
// `?c=` is the legacy alias for `?i=`, accepted forever.
// This runs in the script every page loads, so check the shape by hand. The
// server validates each rule again before it reads the list.
const URL_DATE_OPERATORS = ['before', 'after', 'on', 'in_next_days']
const URL_FIELD_OPERATORS = ['eq', 'neq', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte']
function isUrlFieldRule(rule: unknown): rule is ConversationViewAttributeRule {
  if (!rule || typeof rule !== 'object') return false
  const { field, key, ticketTypeId, operator, value } = rule as Record<string, unknown>
  const ofTicket =
    field === 'ticket_field' &&
    typeof ticketTypeId === 'string' &&
    !!coerceTicketTypeId(ticketTypeId)
  if ((!ofTicket && field !== 'attribute') || typeof key !== 'string') return false
  if (operator === 'is_set' || operator === 'is_empty') return true
  if (URL_DATE_OPERATORS.includes(operator as string)) {
    return Number.isInteger(value) || /^\d{4}-\d\d-\d\d$/.test(String(value))
  }
  return (
    ofTicket &&
    URL_FIELD_OPERATORS.includes(operator as string) &&
    ['string', 'number', 'boolean'].includes(typeof value) &&
    value !== ''
  )
}

function validateInboxSearch(search: Record<string, unknown>): InboxSearch {
  const rawI = typeof search.i === 'string' ? search.i : undefined
  const rawC = typeof search.c === 'string' ? search.c : undefined
  const i =
    rawI && inboxItemRefFromId(rawI) ? rawI : rawC && inboxItemRefFromId(rawC) ? rawC : undefined
  return {
    i,
    // Only accept a well-formed conversation-message id — a stray `?m=` is harmless
    // (the thread just won't find it), but validating keeps it tidy.
    m:
      typeof search.m === 'string' && isValidTypeId(search.m, 'conversation_msg')
        ? search.m
        : undefined,
    // Allowlist tracks the nav view lists (incl. 'saved' + the Tickets-section
    // scopes) so deep-links can't silently drop a real view and fall back to
    // the conversation list.
    view: isInboxView(search.view) ? search.view : undefined,
    // Only accept a well-formed conversation-tag id — a malformed `?tag=` would reach a
    // uuid-backed query and 500 the conversation list.
    tag:
      typeof search.tag === 'string' && isValidTypeId(search.tag, 'conversation_tag')
        ? search.tag
        : undefined,
    // Only accept a well-formed segment id — a malformed `?segment=` would reach
    // a uuid-backed membership subquery and 500 the conversation list.
    segment:
      typeof search.segment === 'string' && isValidTypeId(search.segment, 'segment')
        ? search.segment
        : undefined,
    // Per-team inbox scope — validated to a real team id.
    team:
      typeof search.team === 'string' && isValidTypeId(search.team, 'team')
        ? search.team
        : undefined,
    // Custom saved view scope — validated to a real conversation-view id.
    viewId:
      typeof search.viewId === 'string' && isValidTypeId(search.viewId, 'conversation_view')
        ? search.viewId
        : undefined,
    // Inbox ordering; only a canonical sort is accepted (else the default).
    sort: isConversationSort(search.sort) || isFieldSort(search.sort) ? search.sort : undefined,
    // The triage facet (open/waiting/closed/all), accepting the legacy
    // 'snoozed' value as 'waiting'.
    status: normalizeTriageFacet(search.status),
    priority: PRIORITY_VALUES.includes(search.priority as ConversationPriority | 'all')
      ? (search.priority as ConversationPriority | 'all')
      : undefined,
    // The tickets-branch registry-type dropdown — only a well-formed
    // ticket_type id is accepted (a junk value is dropped, never reaching
    // the uuid-backed ticket query).
    ttype: coerceTicketTypeId(typeof search.ttype === 'string' ? search.ttype : undefined),
    // Quackback AI view sub-filter by involvement outcome; only the canonical buckets.
    ai:
      search.ai === 'resolved' || search.ai === 'escalated' || search.ai === 'pending'
        ? search.ai
        : undefined,
    q:
      typeof search.q === 'string' && search.q
        ? search.q
        : typeof search.q === 'number' && Number.isFinite(search.q)
          ? String(search.q)
          : undefined,
    channel: normalizeInboxChannel(search.channel),
    dates:
      Array.isArray(search.dates) && search.dates.length && search.dates.every(isUrlFieldRule)
        ? search.dates
        : undefined,
    // Carries the shared `?post=` modal target (the admin layout mounts the
    // modal) so clicking an embedded post in a conversation opens it without leaving the
    // inbox. Validated to a real post id; a junk value is dropped.
    post:
      typeof search.post === 'string' && isValidTypeId(search.post, 'post')
        ? search.post
        : undefined,
    // Company refinement (deep-linked from the conversation CompanyCard). Only a
    // well-formed company id is accepted — a malformed `?company=` would reach a
    // uuid-backed subquery and 500 the conversation list.
    company:
      typeof search.company === 'string' && isValidTypeId(search.company, 'company')
        ? search.company
        : undefined,
  }
}

/** The toasts a single-item action shows. */
const SOLO = {
  ticketAssigned: {
    id: 'admin.inbox.inbox.solo.ticketAssigned',
    defaultMessage: 'Ticket assigned',
  },
  assignTicketFailed: {
    id: 'admin.inbox.inbox.solo.assignTicketFailed',
    defaultMessage: 'Failed to assign ticket',
  },
  conversationAssigned: {
    id: 'admin.inbox.inbox.solo.conversationAssigned',
    defaultMessage: 'Conversation assigned',
  },
  assignConversationFailed: {
    id: 'admin.inbox.inbox.solo.assignConversationFailed',
    defaultMessage: 'Failed to assign conversation',
  },
  assignedToTeam: {
    id: 'admin.inbox.inbox.solo.assignedToTeam',
    defaultMessage: 'Assigned to team',
  },
  assignTeamFailed: {
    id: 'admin.inbox.inbox.solo.assignTeamFailed',
    defaultMessage: 'Failed to assign team',
  },
  priorityUpdated: {
    id: 'admin.inbox.inbox.solo.priorityUpdated',
    defaultMessage: 'Priority updated',
  },
  priorityFailed: {
    id: 'admin.inbox.inbox.solo.priorityFailed',
    defaultMessage: 'Failed to set priority',
  },
  conversationSnoozed: {
    id: 'admin.inbox.inbox.solo.conversationSnoozed',
    defaultMessage: 'Conversation snoozed',
  },
  snoozeFailed: {
    id: 'admin.inbox.inbox.solo.snoozeFailed',
    defaultMessage: 'Failed to snooze conversation',
  },
  tagAdded: { id: 'admin.inbox.inbox.solo.tagAdded', defaultMessage: 'Tag added' },
  tagFailed: { id: 'admin.inbox.inbox.solo.tagFailed', defaultMessage: 'Failed to add tag' },
  replySent: { id: 'admin.inbox.inbox.solo.replySent', defaultMessage: 'Reply sent' },
  macroReplyFailed: {
    id: 'admin.inbox.inbox.solo.macroReplyFailed',
    defaultMessage: 'Failed to send macro reply',
  },
  ticketResolved: {
    id: 'admin.inbox.inbox.solo.ticketResolved',
    defaultMessage: 'Ticket resolved',
  },
  resolveFailed: {
    id: 'admin.inbox.inbox.solo.resolveFailed',
    defaultMessage: 'Failed to resolve ticket',
  },
  conversationReopened: {
    id: 'admin.inbox.inbox.solo.conversationReopened',
    defaultMessage: 'Conversation reopened',
  },
  reopenFailed: {
    id: 'admin.inbox.inbox.solo.reopenFailed',
    defaultMessage: 'Failed to reopen conversation',
  },
} satisfies Record<string, MessageDescriptor>

export const Route = createFileRoute('/admin/inbox')({
  validateSearch: validateInboxSearch,
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'support')) {
      throw redirect({ to: getFirstEnabledAdminProductPath(context.settings?.featureFlags) })
    }
  },
  // No loaderDeps: runs once for SSR. Filter/selection changes are served by
  // the component's own queries, so switching conversations never blocks the
  // outlet behind the pending spinner. First load still awaits list + thread
  // so the document hydrates instead of racing a fire-and-forget prefetch.
  loader: async ({ context, location }) => {
    // Auth is enforced by the parent `/admin` guard (admin/member wall) plus
    // each inbox server function's own authz — no per-route RPC guard needed.
    const flags = context.settings?.featureFlags as FeatureFlags | undefined
    // The component redirects when neither flag is on — don't pay for a
    // prefetch. A tickets-only workspace (supportTickets on, supportInbox off)
    // still reaches this route (§2.3 decision log): the shell renders with
    // conversation affordances hidden.
    if (!flags?.supportInbox && !flags?.supportTickets) return {}
    if (!canOpenAdminPage(context.permissions ?? [], '/admin/inbox')) return {}
    const { queryClient } = context
    // No loaderDeps (so filter/selection changes do not remount the outlet),
    // which also means the loader is not given the validateSearch result.
    // `location.search` is the raw parsed URL — re-run the same normalizer
    // so `?q=123` is a string, `?c=` maps onto `i`, and rejected facets
    // never reach the prefetch queries.
    const search = validateInboxSearch(location.search as Record<string, unknown>)
    const nav = navFromSearch(search, { conversations: !!flags?.supportInbox })
    const facet: InboxTriageFacet = search.status ?? 'open'
    const dateRules =
      search.dates && inboxScopeHasRefinements(nav) ? { rules: search.dates } : undefined
    const priority = search.priority ?? 'all'
    const searchTerm = (search.q ?? '').trim()
    const sort = search.sort ?? defaultConversationSort(!!searchTerm)
    const isSaved = nav.kind === 'view' && nav.view === 'saved'
    // A custom view's list depends on its rule set (loaded client-side from the
    // views list), so — like Saved — it hydrates client-side, not here.
    const skipListPrefetch = isSaved || nav.kind === 'custom'
    const useUnified = usesUnifiedInboxList(nav)
    // A `?company=` deep link SSR-prefetches the FILTERED list under the same
    // factory key the component reads, so the filtered view hydrates too.
    const company = search.company as CompanyId | undefined
    // Best-effort: a failed prefetch (e.g. a stale `?i=`) must never break the
    // page — each is caught independently and the component's useQuery still
    // fetches client-side.
    const warm = (p: Promise<unknown>) => p.catch(() => undefined)
    const canRead = (permission: PermissionKey) => (context.permissions ?? []).includes(permission)
    const ref = search.i ? inboxItemRefFromId(search.i) : null
    let listPrefetch: Promise<unknown> | undefined
    if (skipListPrefetch) {
      listPrefetch = undefined
    } else if (useUnified) {
      listPrefetch = warm(
        queryClient.ensureQueryData(
          inboxQueries.itemList(
            buildInboxListParams(
              nav,
              facet,
              priority,
              searchTerm,
              company,
              sort,
              dateRules,
              search.ttype,
              search.channel
            )
          )
        )
      )
    } else {
      listPrefetch = warm(
        queryClient.ensureQueryData(
          conversationInboxQueries.conversationList(
            nav,
            facetToStatusFilter(facet),
            priority,
            searchTerm,
            company,
            sort,
            dateRules ? viewFiltersToListParams(dateRules) : undefined,
            search.ai,
            search.channel
          )
        )
      )
    }
    // Nav badges, the company and ticket-type pickers, the team roster and
    // the attribute definitions are read on every load whatever is selected.
    // Prefetched here, they arrive with the document rather than as one
    // client round trip (and one more session resolution) each.
    const showTickets = !!flags?.supportTickets
    await Promise.all([
      listPrefetch,
      warm(queryClient.ensureQueryData(conversationInboxQueries.tagCounts())),
      warm(queryClient.ensureQueryData(conversationInboxQueries.segmentCounts())),
      warm(queryClient.ensureQueryData(conversationInboxQueries.views())),
      warm(queryClient.ensureQueryData(inboxQueries.counts())),
      // The roster and the company picker need permissions an inbox-only
      // custom role may lack; the server would only refuse them.
      canRead(PERMISSIONS.MEMBER_VIEW)
        ? warm(queryClient.ensureQueryData(inboxTeamsQueryOptions()))
        : undefined,
      canRead(PERMISSIONS.COMPANY_VIEW)
        ? warm(queryClient.ensureQueryData(inboxCompaniesQueryOptions()))
        : undefined,
      warm(queryClient.ensureQueryData(conversationAttributeQueries.live())),
      // The status catalogue backs every ticket-kind row's badge, not just a
      // tickets-scoped view, so it's warmed whenever tickets are on at all.
      showTickets ? warm(queryClient.ensureQueryData(ticketQueries.statuses())) : undefined,
      // The type registry looks scoped to the tickets filter dropdown, but the
      // standalone create-ticket dialog (mounted the whole time the page is,
      // just hidden) reads it unconditionally too. Match that, not the
      // dropdown's narrower gate, or the dialog's own fetch keeps this a
      // separate round trip.
      showTickets ? warm(queryClient.ensureQueryData(ticketQueries.types())) : undefined,
      // Ticket thread prefetch arrives with M3 (ticket SSE); the loader only
      // warms the conversation thread cache for now.
      ref?.kind === 'conversation'
        ? warm(queryClient.ensureQueryData(conversationInboxQueries.thread(ref.id)))
        : undefined,
    ])
    return seedAdminAreas(context.personLocale, 'adminInbox', 'adminStatusLinks')
  },
  component: InboxRoute,
})

/**
 * Gate the inbox behind `supportInbox` OR `supportTickets` (either enables the
 * shell — a tickets-only workspace still reaches it via the redirect route or
 * the single "Support" sidebar entry, §2.3's decision log). Wrapping keeps the
 * flag check above the inbox's hooks so they aren't conditionally called.
 */
function InboxRoute() {
  const settings = useWorkspaceSettings()
  const permissions = usePermissions()
  const flags = settings?.featureFlags as FeatureFlags | undefined
  if (!flags?.supportInbox && !flags?.supportTickets) {
    return <Navigate to={getFirstEnabledAdminProductPath(flags)} />
  }
  // A viewer who can list neither conversations nor tickets gets the
  // no-access state (as AdminPageGate renders it, without its extra chunk).
  if (!canOpenAdminPage(permissions, '/admin/inbox'))
    return <PermissionDeniedPage fullPage={false} />
  return <InboxPage />
}

/** Split a mixed selection (conversation + ticket TypeIDs) into per-kind id
 *  arrays, dropping anything that doesn't resolve to a real ref. */
function splitByKind(ids: Iterable<string>): {
  conversationIds: ConversationId[]
  ticketIds: TicketId[]
} {
  const conversationIds: ConversationId[] = []
  const ticketIds: TicketId[] = []
  for (const id of ids) {
    const ref = inboxItemRefFromId(id)
    if (ref?.kind === 'conversation') conversationIds.push(ref.id)
    else if (ref?.kind === 'ticket') ticketIds.push(ref.id)
  }
  return { conversationIds, ticketIds }
}

/**
 * `ticket_updated` carries the full, fresh `TicketDTO` — rather than
 * invalidating the whole unified item-list (every scope/filter combo has its
 * own cache entry under `inboxKeys.items()`), patch the ONE row across all of
 * them directly: a standalone ticket row's own `ticket` field, or a plain
 * conversation row's `linkedTicket` chip when it points at this ticket. Rows
 * that don't reference this ticket, and any other cached list, come back
 * untouched (same array/object references) so unrelated list rows never
 * re-render off this event either (see conversation-list-column.tsx's row
 * memoization).
 */
function patchTicketInInboxLists(queryClient: QueryClient, ticket: TicketDTO): void {
  queryClient.setQueriesData<{ items: InboxItemDTO[]; cursor: string | null }>(
    { queryKey: inboxKeys.items() },
    (prev) => {
      if (!prev) return prev
      let changed = false
      const items = prev.items.map((item) => {
        if (item.kind === 'ticket' && item.ticket.id === ticket.id) {
          changed = true
          return { ...item, ticket }
        }
        if (item.kind === 'conversation' && item.linkedTicket?.id === ticket.id) {
          changed = true
          return {
            ...item,
            linkedTicket: {
              id: ticket.id,
              number: ticket.number,
              title: ticket.title,
              statusName: ticket.status.name,
              statusCategory: ticket.status.category,
              ticketTypeId: ticket.ticketType?.id ?? null,
            },
          }
        }
        return item
      })
      return changed ? { ...prev, items } : prev
    }
  )
}

/** The longest this tab's own send holds its echo, should it never settle. */
const THREAD_ECHO_HOLD_MS = 5_000

/** The most a refetch after a scope change is delayed, to spread the load. */
const SCOPE_REFETCH_JITTER_MS = 2_000

function InboxPage() {
  const intl = useOptionalIntl()
  const queryClient = useQueryClient()
  const navigate = Route.useNavigate()
  const {
    i: urlI,
    m: urlM,
    view: urlView,
    tag: urlTag,
    segment: urlSegment,
    team: urlTeam,
    viewId: urlViewId,
    sort: urlSort,
    status: urlStatus,
    priority: urlPriority,
    ttype: urlTicketType,
    q: urlQ,
    channel: urlChannel,
    dates: urlDates,
    company: urlCompany,
    ai: urlAi,
    post: urlPost,
  } = Route.useSearch()

  // The URL is the single source of truth for the open item + filters, so a
  // refresh restores the exact view and any link is shareable. Every selection
  // merges into the search params (replace, so it doesn't spam history) and the
  // values below are derived straight back from the URL.
  const updateSearch = useCallback(
    (partial: Partial<InboxSearch>) => {
      void navigate({
        to: '/admin/inbox',
        search: (prev) => ({ ...prev, ...partial }),
        replace: true,
      })
    },
    [navigate]
  )

  // Left-nav scope: an assignee queue (Mine / Unassigned / All), the Mentions
  // feed, a Label, a Segment, a per-team inbox, a Tickets-section scope, or a
  // custom saved view. Scopes are mutually exclusive; precedence custom > team >
  // tag > segment > view. Status/priority chips refine WITHIN a built-in scope;
  // Mentions + custom views are self-contained so those chips are hidden.
  // A tickets-only workspace never lands on a conversation view.
  const conversationsEnabled = useFeatureFlag('supportInbox')
  const nav = useMemo<InboxNavItem>(
    () =>
      navFromSearch(
        {
          tag: urlTag,
          segment: urlSegment,
          team: urlTeam,
          viewId: urlViewId,
          view: urlView,
        },
        { conversations: conversationsEnabled }
      ),
    [urlTag, urlSegment, urlTeam, urlViewId, urlView, conversationsEnabled]
  )
  const { data: navViews } = useConversationViews()
  // Per-scope memory: each scope (view / tag / segment, keyed by inboxNavKey)
  // remembers the item last open in it, so returning to a scope resumes where
  // you left off instead of carrying a now-out-of-scope thread across or
  // dropping to an empty pane. Session-scoped (a refresh restores the current
  // scope + item from the URL). It only ever re-opens an item you yourself had
  // open here — never auto-opens an arbitrary unread one — so it can't silently
  // clear unread badges the way auto-opening the top would.
  const scopeMemory = useRef<Map<string, string>>(new Map())
  // Selecting any scope clears the others so exactly one stays in the URL, and
  // resumes that scope's last-open item (or clears to the empty state when
  // there's nothing remembered).
  const setNav = useCallback(
    (item: InboxNavItem, savedSort?: boolean) =>
      updateSearch({
        view: item.kind === 'view' ? item.view : undefined,
        tag: item.kind === 'tag' ? item.tagId : undefined,
        segment: item.kind === 'segment' ? item.segmentId : undefined,
        team: item.kind === 'team' ? item.teamId : undefined,
        viewId: item.kind === 'custom' ? item.viewId : undefined,
        ...(item.kind === 'custom' &&
          (savedSort ||
            isFieldSort(urlSort) ||
            navViews?.find((v) => v.id === item.viewId)?.filters.fieldSort) && { sort: undefined }),
        // A scope without refinements has no company control, so the filter
        // does not follow the agent into it.
        ...(!inboxScopeHasRefinements(item) && { company: undefined, dates: undefined }),
        i: scopeMemory.current.get(inboxNavKey(item)),
        m: undefined,
      }),
    [updateSearch, navViews, urlSort]
  )

  const facet: InboxTriageFacet = urlStatus ?? 'open'
  const setFacet = useCallback(
    (f: InboxTriageFacet) => updateSearch({ status: f === 'open' ? undefined : f }),
    [updateSearch]
  )
  const priorityFilter: ConversationPriority | 'all' = urlPriority ?? 'all'
  const setPriorityFilter = useCallback(
    (p: ConversationPriority | 'all') => updateSearch({ priority: p === 'all' ? undefined : p }),
    [updateSearch]
  )
  // The tickets-branch registry-type dropdown (Phase 4). Selecting a type
  // clears the open item (it may fall outside the filtered list), mirroring
  // the company filter's `i: undefined` behavior.
  const setTicketTypeFilter = useCallback(
    (id: string | undefined) => updateSearch({ ttype: id, i: undefined, m: undefined }),
    [updateSearch]
  )
  const setChannelFilter = useCallback(
    (channel: Channel | undefined) => updateSearch({ channel, i: undefined, m: undefined }),
    [updateSearch]
  )
  // Search is a live local input mirrored (debounced) into the URL `q`. It sits
  // above the sort control because which sort is implicit depends on it.
  const [searchInput, setSearchInput] = useState(urlQ ?? '')
  const search = useDebouncedValue(searchInput.trim(), 300)
  useEffect(() => {
    updateSearch({ q: search || undefined })
  }, [search, updateSearch])

  // The active selection, discriminated by kind (a conversation or a ticket).
  const selectedRef = useMemo(() => (urlI ? inboxItemRefFromId(urlI) : null), [urlI])
  const selectedId: string | null = selectedRef?.id ?? null
  // Selecting an item clears any stale jump target — `?m=` only ever pairs
  // with the conversation it was opened from (via selectSavedMessage).
  const setSelectedId = useCallback(
    (id: string | null) => updateSearch({ i: id ?? undefined, m: undefined }),
    [updateSearch]
  )
  // Open a conversation AND deep-link a specific message (the "Saved for later"
  // feed): the thread scrolls to it and flashes it on arrival. A ticket-parented
  // flag has no message-level deep link yet (§2.5's `deepLinkJump` capability is
  // off for tickets) — it just opens the ticket.
  const targetMessageId = (urlM as ConversationMessageId | undefined) ?? null
  const selectSavedMessage = useCallback(
    (target: SavedMessageTarget) =>
      'ticketId' in target
        ? updateSearch({ i: target.ticketId, m: undefined })
        : updateSearch({ i: target.conversationId, m: target.messageId }),
    [updateSearch]
  )

  // Open an embedded post (clicked in a conversation message) in the in-place
  // `?post=` modal the admin layout mounts — route-bound + search-only, so it
  // stays on /admin/inbox with `?i=` intact, and closing returns to the exact
  // conversation. Mirrors how the roadmap board opens a card; NOT `replace`, so
  // the browser back button closes the modal.
  const openPost = useCallback(
    (postId: string) => {
      void navigate({ to: '/admin/inbox', search: (prev) => ({ ...prev, post: postId }) })
    },
    [navigate]
  )

  const { data: navTags } = useConversationTagsWithCounts()
  const { data: navSegments } = useInboxSegmentsWithCounts()
  const { data: navTeams } = useInboxTeams()
  const scopeLabel = scopeLabelFor(
    (m) => intl.formatMessage(m),
    nav,
    navTags,
    navSegments,
    navTeams,
    navViews
  )

  // The active custom view (if any): its saved rules become the list-query
  // params, and its own sort is the default until the user re-sorts. The
  // status/priority chips are hidden for a custom view (the view owns them),
  // as they are for the self-contained Mentions/Spam/Created-by-me feeds.
  const activeView: ConversationViewDTO | undefined =
    nav.kind === 'custom' ? navViews?.find((v) => v.id === nav.viewId) : undefined
  const showRefinements = inboxScopeHasRefinements(nav)
  const showTickets = useFeatureFlag('supportTickets')
  const permissions = usePermissions()
  const canListTypes = showTickets && permissions.has(PERMISSIONS.TICKET_VIEW)
  const isTicketScope = nav.kind === 'view' && isTicketNavView(nav.view)
  const { data: liveTypes } = useQuery({
    ...ticketQueries.types(),
    enabled: canListTypes,
  })
  const registryTypes = canListTypes ? liveTypes : undefined
  const ticketTypeOptions = useMemo(() => {
    if (!isTicketScope) return undefined
    const scopeCategory =
      nav.kind === 'view' && nav.view !== 'tickets_all' && isTicketNavView(nav.view)
        ? ticketTypeForView(nav.view)
        : undefined
    return (registryTypes ?? []).filter((t) => !scopeCategory || t.category === scopeCategory)
  }, [isTicketScope, nav, registryTypes])

  const canListAttributes = permissions.has(PERMISSIONS.CONVERSATION_VIEW)
  const { data: liveAttributes } = useQuery({
    ...conversationAttributeQueries.live(),
    enabled: canListAttributes,
  })
  const attributes = canListAttributes ? liveAttributes : undefined
  const dateFilter = useMemo(
    () => ({
      ticketTypes: ticketTypeOptions ?? registryTypes,
      attributes,
      fields:
        attributes?.filter((def) => def.fieldType === 'date' || def.fieldType === 'date_time') ??
        [],
      rules: urlDates ?? [],
      onChange: (rules: ConversationViewAttributeRule[]) =>
        updateSearch({ dates: rules.length ? rules : undefined, i: undefined, m: undefined }),
    }),
    [attributes, urlDates, updateSearch, ticketTypeOptions, registryTypes]
  )
  // Ordering: URL sort wins; else a custom view's saved sort; else the list's
  // implicit default (relevance while searching, most-recent otherwise).
  const saved = activeView?.filters.fieldSort
  const sort: InboxOrder =
    urlSort ?? (isFieldSort(saved) ? saved : activeView?.sort) ?? defaultConversationSort(!!search)

  // Even the implicit default can override a saved field sort.
  const setSort = useCallback(
    (s: InboxOrder) =>
      updateSearch({
        sort: isFieldSort(s) || saved ? s : explicitConversationSort(s, !!search),
      }),
    [updateSearch, search, saved]
  )

  // Custom-view dialog (create / edit), reachable from the nav "+" and per-view
  // menu. The route owns it so a save can select the new view.
  const [viewDialogOpen, setViewDialogOpen] = useState(false)
  const [editingView, setEditingView] = useState<ConversationViewDTO | null>(null)
  const openCreateView = useCallback(() => {
    setEditingView(null)
    setViewDialogOpen(true)
  }, [])
  const openEditView = useCallback((v: ConversationViewDTO) => {
    setEditingView(v)
    setViewDialogOpen(true)
  }, [])

  // The "Saved for later" view shows flagged MESSAGES, not conversations, so the
  // conversation-list query is idle there. The query options come from the shared
  // factory so the route loader's SSR prefetch (same key) hydrates this read.
  const isSaved = nav.kind === 'view' && nav.view === 'saved'

  // Company refinement: a picker in the list header + the deep-link from the
  // conversation CompanyCard. The picker only appears when companies exist.
  const { data: companies } = useInboxCompanies()
  // A deep link can carry `?company=` into a scope that cannot filter by it.
  useEffect(() => {
    if (urlCompany && !showRefinements) updateSearch({ company: undefined })
  }, [urlCompany, showRefinements, updateSearch])
  // Drop a stale `?company=` (deleted / no longer visible) so the filter never
  // strands the list on an unselectable company — mirrors the tag/segment
  // scope-cleanup effect.
  useEffect(() => {
    if (urlCompany && companies && !companies.some((co) => co.id === urlCompany)) {
      updateSearch({ company: undefined })
    }
  }, [urlCompany, companies, updateSearch])

  // Targeted cache refresh, split so each surface only pays for what actually
  // moved (a broad invalidate-everything on every SSE event/solo mutation was
  // measurably wasteful — see the perf review). `refreshInboxList` covers
  // both list surfaces (the legacy per-scope conversation list + the unified
  // item list); `refreshInboxCounts` is the separate nav-badge counts. A solo
  // mutation (assign/priority/snooze/close/reopen/create-ticket) always
  // touches both — the actor just made exactly that kind of change, and a
  // ticket mutation already seeds its own detail/list caches directly (see
  // the `assignTicketMutation`/etc comment below) — so `refreshInbox` below
  // stays their one call. The SSE handler is pickier: it reuses the reducer's
  // own predicates to invalidate only when an event could actually have
  // moved that surface. A ticket patch alone covers an unfiltered activity list.
  const refreshInboxList = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: conversationKeys.agentConversations() })
    void queryClient.invalidateQueries({ queryKey: inboxKeys.items() })
  }, [queryClient])
  // Refreshes the list should a new message's companion conversation event
  // never arrive (see companionRefreshFallback).
  const refreshIfCompanionLost = useMemo(
    () => companionRefreshFallback(refreshInboxList),
    [refreshInboxList]
  )
  const refreshInboxCounts = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: inboxKeys.counts() })
  }, [queryClient])
  const refreshInbox = useCallback(() => {
    refreshInboxList()
    refreshInboxCounts()
  }, [refreshInboxList, refreshInboxCounts])
  // SSE reconnect (and a first open after failed attempts) forgoes
  // Last-Event-ID replay, so list/count invalidation alone leaves
  // hover-prefetched threads fresh and missing gap events. Mark those
  // caches stale; the open pane refetches, inactive prefetches refetch
  // on select.
  const refreshInboxAfterReconnect = useCallback(() => {
    refreshInbox()
    void queryClient.invalidateQueries({ queryKey: ['admin', 'inbox', 'thread'] })
    void queryClient.invalidateQueries({ queryKey: [...ticketKeys.all(), 'thread'] })
    void queryClient.invalidateQueries({ queryKey: [...ticketKeys.all(), 'detail'] })
  }, [queryClient, refreshInbox])

  // Track whether the visitor of the selected conversation is currently typing.
  const {
    remoteTyping: visitorTyping,
    onRemoteTyping,
    clearRemoteTyping,
  } = useConversationTyping(() => {})
  // Collision detection: another agent typing in the same thread (self-echo is
  // filtered server-side, so any agent-typing here is a different agent).
  const {
    remoteTyping: otherAgentTyping,
    onRemoteTyping: onOtherAgentTyping,
    clearRemoteTyping: clearOtherAgentTyping,
  } = useConversationTyping(() => {})

  // The open conversation/ticket id, or null when the other kind (or nothing)
  // is selected.
  const activeConversationId = selectedRef?.kind === 'conversation' ? selectedRef.id : null

  // Hoisted above `useInboxListSource` (below) so its connection state can
  // gate that hook's polling-fallback `refetchInterval`s — while the stream
  // is connected, it already keeps both list surfaces current (via
  // `refreshInboxList`/the ticket row-patch below), making a parallel poll
  // redundant load (QC-3).
  // A scope change refetches the lists and the open item. Spread over a
  // short random delay so streams told together do not ask together; a
  // burst of changes runs one refetch; leaving the page cancels it. The open
  // item is the one open when it runs, since that may be the one that left.
  const onScopeChanged = useRef(() => {})
  onScopeChanged.current = () => {
    refreshInboxAfterReconnect()
    if (selectedRef) void settleOpenItemAfterScopeChange(queryClient, selectedRef)
  }
  const scopeRefetch = useMemo(
    () => coalescedJitter(() => onScopeChanged.current(), SCOPE_REFETCH_JITTER_MS),
    []
  )
  useEffect(() => () => scopeRefetch.cancel(), [scopeRefetch])

  const removals = useMemo(
    () => createInboxRemovalHandler(queryClient, refreshInboxCounts, refreshInboxList),
    [queryClient, refreshInboxCounts, refreshInboxList]
  )
  useEffect(() => () => removals.cancel(), [removals])

  // This tab's own send reaches the open thread as its response and as the
  // stream's echo. While the send is in flight, its conversation's echo frames
  // wait and land after the response, where they change nothing, so the thread
  // renders once whichever arrives first (see thread-echo.ts).
  const ownSendEcho = useMemo(
    () =>
      createOwnSendEchoHold({
        isSending: (id) =>
          queryClient.isMutating({ mutationKey: conversationKeys.agentSend(id) }) > 0,
        onSendSettled: (id, done) => {
          const key = conversationKeys.agentSend(id)
          return queryClient.getMutationCache().subscribe(() => {
            if (queryClient.isMutating({ mutationKey: key }) === 0) done()
          })
        },
        flush: (id, frames) =>
          reconcileCachedThread<AgentThreadCache>(
            queryClient,
            conversationKeys.agentThread(id),
            (prev) =>
              frames.reduce<AgentThreadCache | undefined>(
                (acc, evt) => applyAgentThreadEvent(acc, evt, id),
                prev
              )
          ),
        timeoutMs: THREAD_ECHO_HOLD_MS,
      }),
    [queryClient]
  )
  useEffect(() => () => ownSendEcho.cancel(), [ownSendEcho])

  const { connected: streamConnected } = useConversationStream({
    enabled: true,
    buildUrl: async () => '/api/chat/stream?scope=inbox',
    // Only after a real gap: refetching the lists and the open item on every
    // first open would double the inbox's load cost.
    onCatchUp: (reason) => {
      if (reason === 'reconnect') refreshInboxAfterReconnect()
      else if (activeConversationId) catchUpLanguage(queryClient, activeConversationId)
    },
    onEvent: (evt) => {
      // Scope events name no thread to patch. A removed item leaves every list
      // at once and its open pane refetches into not found; a scope change
      // refetches as a reconnect does, since lists and the open pane may all
      // have moved.
      if (evt.kind === 'inbox_item_removed') {
        // The lists are patched here; only the counts need the server, once
        // per burst (a sweep sends one removal per row).
        removals.onRemoved(evt)
        return
      }
      if (evt.kind === 'inbox_scope_changed') {
        scopeRefetch.schedule()
        return
      }
      refreshIfCompanionLost(evt)
      // A ticket's live properties (status/assignee/priority/stage/type) name
      // their own cache keys precisely, so this patches them directly instead
      // of refetching the ticket: the detail cache any open thread/panel
      // reads (`inboxQueries.ticketDetail`, keyed under `ticketKeys.detail`,
      // regardless of whether THIS ticket is the active item — it may be the
      // active conversation's linked ticket instead), and the matching row(s)
      // in every cached item-list page (`patchTicketInInboxLists`). The patch
      // updates the ticket but cannot decide field ordering or view membership.
      if (evt.kind === 'ticket_updated') {
        // Seed the event DTO, then reapply after any in-flight detail prefetch
        // so its older snapshot cannot overwrite this and stay fresh for 60s.
        applyTicketDetail(queryClient, evt.ticket)
        reconcileCachedThread<TicketDTO>(queryClient, ticketKeys.detail(evt.ticket.id), (cached) =>
          cached && cached.updatedAt > evt.ticket.updatedAt ? cached : evt.ticket
        )
        patchTicketInInboxLists(queryClient, evt.ticket)
        // A saved view or field filter can use the property that just changed.
        if (refreshAfterTicketUpdate(nav, sort, urlDates)) refreshInboxList()
      } else if (evt.kind === 'read' && evt.side === 'agent') {
        // An agent-side read moves only the row's unread badge, so the row is
        // patched in each cached list; a list the patch cannot be sure of
        // (a watermark moved back, or a fetch in flight) is refetched.
        applyConversationReadToLists(queryClient, evt.conversationId, evt.at)
      } else if (agentEventChangesInboxList(evt)) {
        // Every membership/order/preview-changing event (a new message, a
        // conversation's status/assignee/tags, an agent-side read move) —
        // the reducer's own predicate decides, so this can't drift from what
        // the thread-cache reducers already treat as list-affecting.
        refreshInboxList()
      }
      // Nav-badge counts only move on an assignment/status/type change, never
      // on a message/reaction/flag/typing/read event — see the predicate's
      // own doc comment for why it's a separate check from the list one above.
      if (agentEventChangesInboxCounts(evt)) refreshInboxCounts()

      // Typing indicators are component state, not cache: a visitor message
      // clears the visitor dots; agent activity clears the collision notice
      // (self-echo is dropped server-side, so it's always another agent).
      // Ticket threads carry no typing capability (§2.5), so there's no
      // ticket-side equivalent to wire up here.
      if (evt.kind === 'message' && evt.conversationId === activeConversationId) {
        if (evt.message.senderType === 'visitor') clearRemoteTyping()
        if (evt.message.senderType === 'agent') clearOtherAgentTyping()
      } else if (evt.kind === 'typing' && evt.conversationId === activeConversationId) {
        if (evt.side === 'visitor') onRemoteTyping()
        else if (evt.side === 'agent') onOtherAgentTyping()
      }

      // Thread caches: the open thread and any hover-prefetched (or previously
      // opened) thread for this event. Unvisited rows stay untouched. Ephemeral
      // typing / assistant frames have nothing in the cache to patch.
      const conversationId = conversationIdOf(evt)
      if (
        conversationId &&
        evt.kind !== 'typing' &&
        evt.kind !== 'assistant_activity' &&
        evt.kind !== 'assistant_delta'
      ) {
        // Held while this tab's own send to the conversation is in flight.
        if (!ownSendEcho.hold(conversationId, evt)) {
          reconcileCachedThread<AgentThreadCache>(
            queryClient,
            conversationKeys.agentThread(conversationId),
            (prev) => applyAgentThreadEvent(prev, evt, conversationId)
          )
        }
        // A new message with files invalidates the detail panel's Files
        // section — same event, no separate read.
        if (evt.kind === 'message' && evt.message.attachments.length > 0) {
          void queryClient.invalidateQueries({
            queryKey: conversationKeys.agentConversationFiles(conversationId),
          })
        }
      } else if (
        evt.kind === 'ticket_message' ||
        evt.kind === 'ticket_message_updated' ||
        (evt.kind === 'message_deleted' && 'ticketId' in evt)
      ) {
        reconcileCachedThread<TicketThreadCache>(
          queryClient,
          ticketKeys.thread(evt.ticketId),
          (prev) => applyTicketThreadEvent(prev, evt, evt.ticketId)
        )
        if (evt.kind === 'ticket_message' && evt.message.attachments.length > 0) {
          void queryClient.invalidateQueries({
            queryKey: conversationKeys.agentConversationFiles(evt.ticketId),
          })
        }
      }
    },
  })

  // The unified endpoint (mine/unassigned/all, a team scope, a Tickets-section
  // scope, or a custom view carrying a ticket-only rule — §2.8) vs the legacy
  // conversation-only endpoint (mentions/quinn/saved, tag/segment, and a
  // custom view with no ticket rules — see inbox-scope.ts's module note). The
  // predicate + both param builders live in `useInboxListSource`; the loader
  // (server context, no hooks) makes its own `usesUnifiedInboxList` call above
  // against the same predicate for its SSR prefetch.
  const { items, isLoading: listLoading } = useInboxListSource({
    nav,
    facet,
    priorityFilter,
    search,
    companyId: urlCompany as CompanyId | undefined,
    sort,
    ticketTypeId: urlTicketType,
    activeViewFilters: showRefinements && urlDates ? { rules: urlDates } : activeView?.filters,
    aiBucket: nav.kind === 'view' && nav.view === 'quinn' ? urlAi : undefined,
    isSaved,
    streamConnected,
    channel: urlChannel,
  })

  // Quackback AI view sub-filter counts (only fetched while that view is open).
  const isQuinnView = nav.kind === 'view' && nav.view === 'quinn'
  const isTestView = nav.kind === 'view' && nav.view === 'test'
  const { data: assistantCounts } = useQuery({
    ...conversationInboxQueries.assistantCounts(),
    enabled: isQuinnView,
  })

  // The ticket status catalogue, needed to resolve "close" → the default
  // closed-category status for a ticket target (§3.4). Gated on the same flag
  // as the Tickets nav section — mirrors TicketDetail's existing assumption
  // that any agent who can reach a ticket item holds ticket.view.
  const { data: ticketStatusList } = useQuery({
    ...ticketQueries.statuses(),
    enabled: showTickets,
  })

  // Whether the detail panel's Copilot tab exists for this viewer right now —
  // the SAME gate InboxDetailPanel renders the tab from (useCopilotTabGate:
  // copilot.use) plus the ≥xl viewport that renders the panel at all. Gates
  // the Ask Copilot command-bar row and makes the `q` shortcut a no-op when
  // there is no panel to open.
  const copilotTabGate = useCopilotTabGate()
  const isDetailPanelViewport = useMediaQuery(DETAIL_PANEL_MEDIA_QUERY)
  const copilotAvailable = copilotTabGate && isDetailPanelViewport

  // Keep the active scope's memory in sync with what's open, so it's current the
  // moment you switch away. Only remember an item that's actually IN this
  // scope's list — a cross-scope deep-link (`?i=X` paired with an unrelated
  // `?tag=`) must not pollute the scope's memory and resurface out of scope.
  // (An item below the first page simply isn't remembered — recent ones
  // dominate.) Closing an item forgets it for the scope.
  useEffect(() => {
    const key = inboxNavKey(nav)
    if (selectedId && items.some((it) => itemRefId(it) === selectedId)) {
      scopeMemory.current.set(key, selectedId)
    } else if (!selectedId) {
      scopeMemory.current.delete(key)
    }
  }, [nav, selectedId, items])

  // If the active tag/segment/team/custom scope no longer exists (deleted here or
  // by another agent, or a stale deep-link to a removed id), fall back to the
  // default view instead of stranding the user on an empty, unlabelled scope.
  // Guarded on the option list having loaded so a valid scope isn't reset
  // mid-fetch.
  useEffect(() => {
    if (nav.kind === 'tag' && navTags && !navTags.some((t) => t.id === nav.tagId)) {
      updateSearch({ tag: undefined })
    } else if (
      nav.kind === 'segment' &&
      navSegments &&
      !navSegments.some((s) => s.id === nav.segmentId)
    ) {
      updateSearch({ segment: undefined })
    } else if (nav.kind === 'team' && navTeams && !navTeams.some((t) => t.id === nav.teamId)) {
      updateSearch({ team: undefined })
    } else if (nav.kind === 'custom' && navViews && !navViews.some((v) => v.id === nav.viewId)) {
      updateSearch({ viewId: undefined })
    }
  }, [nav, navTags, navSegments, navTeams, navViews, updateSearch])

  // ── Keyboard-first layer + bulk selection (support platform §4.6) ────────
  // Multi-select set (bulk actions) — TypeIDs of either kind. Cleared whenever
  // the scope/filters change so a stale id from a different list can never be
  // acted on, and after a fully successful bulk apply.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const hasSelection = selectedIds.size > 0
  const hasActiveConversation = !!selectedRef
  // True when the current target (the selection, or the solo active item)
  // includes a ticket — disables Snooze, which has no ticket-row equivalent.
  const hasTicketTarget = useMemo(() => {
    if (hasSelection) {
      for (const id of selectedIds) {
        if (inboxItemRefFromId(id)?.kind === 'ticket') return true
      }
      return false
    }
    return selectedRef?.kind === 'ticket'
  }, [hasSelection, selectedIds, selectedRef])
  // The solo active conversation's linked customer ticket (the one-row rule's
  // chip data rides on the list row). Gates the command bar's create_ticket —
  // a second ticket for the same conversation would be an orphan the list
  // never surfaces (the header icon/panel already hide their own affordance)
  // — and swaps in open_ticket, which navigates to the linked ticket instead.
  const activeLinkedTicket = useMemo(() => {
    if (hasSelection || selectedRef?.kind !== 'conversation') return null
    const row = items.find((it) => itemRefId(it) === selectedRef.id)
    return row?.kind === 'conversation' ? row.linkedTicket : null
  }, [hasSelection, selectedRef, items])
  // Which value menu the floating bar shows open — driven by the command bar /
  // keyboard so a single keypress can pop the right picker.
  const [bulkMenu, setBulkMenu] = useState<BulkMenuId | null>(null)
  // Close refusals from required-to-close enforcement (single or bulk): the
  // reasons shown in the blocking prompt, or null when nothing is blocked.
  const [closeBlocked, setCloseBlocked] = useState<string[] | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  // Create-ticket flow (unified inbox §M5). The command bar's `create_ticket`
  // action pings the open conversation thread (`createTicketToken`, since
  // only that component holds the conversation data the dialog prefills
  // from) when a conversation is active, or opens the route-level standalone
  // dialog otherwise (nothing selected — the action is disabled for a ticket
  // target, see `isInboxActionEnabled`).
  const [createTicketToken, setCreateTicketToken] = useState(0)
  const [standaloneCreateTicketOpen, setStandaloneCreateTicketOpen] = useState(false)
  // Ask Copilot ping (`q` / command bar): the open thread's detail panel
  // switches to its Copilot tab and focuses the ask input on a bump — the
  // same token idiom as `createTicketToken`, since only that subtree owns the
  // tab state and the input node.
  const [openCopilotToken, setOpenCopilotToken] = useState(0)
  // A bump aimed at one item must never auto-open Copilot on the NEXT one, so
  // the token resets to 0 whenever the selection changes. Reset during render
  // (the adjust-state-while-rendering pattern), not in an effect: the detail
  // subtree remounts under `key={selectedRef.id}` in this same commit, and its
  // mount effects would otherwise observe the stale token before an effect
  // here could clear it. The panel treats 0 as "no pending bump".
  const copilotTokenItemRef = useRef(selectedId)
  if (copilotTokenItemRef.current !== selectedId) {
    copilotTokenItemRef.current = selectedId
    if (openCopilotToken !== 0) setOpenCopilotToken(0)
  }
  // Anchor for shift-click range selection.
  const selectAnchor = useRef<string | null>(null)
  // The open thread's composer seam, so the reply/note actions can put the
  // cursor in the right composer. Null whenever no thread is open.
  const composerHandleRef = useRef<ThreadComposerHandle | null>(null)
  const bulk = useBulkConversationUpdate()
  // Solo (no-selection) ticket mutations route through these shared hooks
  // rather than the raw server fns, so a change to the open ticket seeds
  // `ticketKeys.detail` immediately — the same cache-seeding `ticket-controls.tsx`
  // relies on — instead of waiting on `refreshInbox`'s broader invalidation.
  const assignTicketMutation = useAssignTicket()
  const priorityTicketMutation = useSetTicketPriority()
  const statusTicketMutation = useSetTicketStatus()

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set())
    setBulkMenu(null)
    selectAnchor.current = null
  }, [])

  // Reset the selection when the visible list changes (scope / facet / priority
  // / company / search) — the checked ids belong to the previous list. The
  // first-mount clear is harmless (the selection starts empty).
  const selectionScopeKey = `${inboxNavKey(nav)}|${facet}|${priorityFilter}|${JSON.stringify(urlDates)}|${urlCompany ?? ''}|${search}`
  useEffect(() => {
    clearSelection()
  }, [selectionScopeKey, clearSelection])

  const toggleSelect = useCallback(
    (id: string, opts?: { range?: boolean }) => {
      setSelectedIds((prev) => {
        const next = new Set(prev)
        const ids = items.map((it) => itemRefId(it))
        const a = selectAnchor.current ? ids.indexOf(selectAnchor.current) : -1
        const b = ids.indexOf(id)
        if (opts?.range && a >= 0 && b >= 0) {
          // Shift-click adds the contiguous range from the anchor to here.
          const [lo, hi] = a < b ? [a, b] : [b, a]
          for (let i = lo; i <= hi; i++) next.add(ids[i])
        } else if (next.has(id)) {
          next.delete(id)
        } else {
          next.add(id)
        }
        return next
      })
      selectAnchor.current = id
    },
    [items]
  )

  // Toast the bulk summary: a clean line on full success, a partial-failure count
  // otherwise. Verb is the past-tense action word ("Closed", "Snoozed", …).
  const summarize = useCallback(
    (verb: string, ok: number, fail: number) => {
      if (fail === 0) {
        toast.success(
          intl.formatMessage(
            {
              id: 'admin.inbox.bulk.done',
              defaultMessage:
                '{verb, select, Assigned {Assigned} Updated {Updated} Snoozed {Snoozed} Tagged {Tagged} Replied {Replied} Closed {Closed} Reopened {Reopened} Restored {Restored} Deleted {Deleted} other {Updated}} {count, plural, one {# item} other {# items}}',
            },
            { verb, count: ok }
          )
        )
      } else {
        toast.warning(
          intl.formatMessage(
            { id: 'admin.inbox.bulk.partial', defaultMessage: '{ok} updated, {fail} failed' },
            { ok, fail }
          )
        )
      }
    },
    [intl]
  )

  /** Apply a conversation-only bulk action, filtering the selection down to
   *  conversation ids (silently dropping any ticket ids — used by snooze/reopen,
   *  which have no ticket-row equivalent). No-ops when nothing conversation-kind
   *  is selected. */
  const runConversationOnlyBulk = useCallback(
    async (action: BulkConversationAction, verb: string) => {
      const { conversationIds } = splitByKind(selectedIds)
      if (conversationIds.length === 0) return
      try {
        const res = await bulk.mutateAsync({ conversationIds, action })
        const unsent = new Set(unsentReplies(res))
        summarize(verb, conversationIds.length - unsent.size, unsent.size)
        if (unsent.size === 0) clearSelection()
        else {
          setBulkMenu(null)
          // Drop the chats that got the reply, so running the macro again
          // cannot send it twice. The selection may have changed meanwhile.
          if (action.type === 'macro') {
            const tried = new Set<string>(conversationIds)
            setSelectedIds(
              (prev) => new Set([...prev].filter((id) => unsent.has(id) || !tried.has(id)))
            )
          }
        }
      } catch {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.bulkActionFailed',
            defaultMessage: 'Bulk action failed',
          })
        )
      }
    },
    [selectedIds, bulk, summarize, clearSelection, intl]
  )

  /** Apply a bulk action to a mixed selection: conversation ids via the shared
   *  bulk mutation, ticket ids via the bulk ticket server fn, summarized
   *  together. Returns each kind's own result too — `applyClose` reuses this
   *  for its required-attributes blocking prompt, which only ever reads
   *  conversation failures. */
  const runMixedBulk = useCallback(
    async (
      verb: string,
      conversationAction: BulkConversationAction | null,
      ticketAction: BulkTicketActionInput | null
    ): Promise<{
      conversationResult: BulkConversationSummary
      ticketResult: BulkConversationSummary
    }> => {
      const { conversationIds, ticketIds } = splitByKind(selectedIds)
      const [conversationResult, ticketResult] = await Promise.all([
        conversationIds.length && conversationAction
          ? bulk.mutateAsync({ conversationIds, action: conversationAction })
          : Promise.resolve<BulkConversationSummary>({ succeeded: [], failed: [] }),
        ticketIds.length && ticketAction
          ? bulkUpdateTicketsFn({ data: { ticketIds, action: ticketAction } })
          : Promise.resolve<BulkConversationSummary>({ succeeded: [], failed: [] }),
      ])
      const succeeded = [...conversationResult.succeeded, ...ticketResult.succeeded]
      const failed = [...conversationResult.failed, ...ticketResult.failed]
      summarize(verb, succeeded.length, failed.length)
      refreshInbox()
      if (failed.length === 0) clearSelection()
      else setBulkMenu(null)
      return { conversationResult, ticketResult }
    },
    [selectedIds, bulk, summarize, refreshInbox, clearSelection]
  )

  // Apply a single-item action for the solo (no-selection) case: run its own
  // server fn, refresh the inbox, and toast the outcome. Always dismisses any
  // open value menu so every control behaves the same.
  const runSolo = useCallback(
    async (
      fn: () => Promise<unknown>,
      msg: { success: MessageDescriptor; error: MessageDescriptor }
    ) => {
      setBulkMenu(null)
      try {
        await fn()
        refreshInbox()
        toast.success(intl.formatMessage(msg.success))
      } catch {
        toast.error(intl.formatMessage(msg.error))
      }
    },
    [refreshInbox, intl]
  )

  /** One "assign / assignTeam / priority"-shaped verb: a selection routes
   *  through the mixed-kind bulk mutation; a solo target dispatches straight
   *  to its own kind — the ticket case through its shared mutation hook
   *  (`mutateAsync`, see the comment by `assignTicketMutation` above), the
   *  conversation case through its own server fn. A missing ticket verb is
   *  just a missing table entry at the call site, not a new branch here.
   *  Snooze/reopen don't fit this shape (no ticket verb at all) and keep their
   *  own `runConversationOnlyBulk`-based implementations below. */
  const applyVerb = useCallback(
    async <TArgs,>(
      args: TArgs,
      opts: {
        verb: string
        bulkAction: (args: TArgs) => BulkConversationAction
        ticketBulkAction: (args: TArgs) => BulkTicketActionInput
        soloTicket: (ticketId: TicketId, args: TArgs) => Promise<unknown>
        soloConversation: (conversationId: ConversationId, args: TArgs) => Promise<unknown>
        messages: {
          ticket: { success: MessageDescriptor; error: MessageDescriptor }
          conversation: { success: MessageDescriptor; error: MessageDescriptor }
        }
      }
    ) => {
      if (hasSelection) {
        await runMixedBulk(opts.verb, opts.bulkAction(args), opts.ticketBulkAction(args))
        return
      }
      if (!selectedRef) return
      if (selectedRef.kind === 'ticket') {
        return runSolo(() => opts.soloTicket(selectedRef.id, args), opts.messages.ticket)
      }
      return runSolo(() => opts.soloConversation(selectedRef.id, args), opts.messages.conversation)
    },
    [hasSelection, selectedRef, runMixedBulk, runSolo]
  )

  const applyAssign = useCallback(
    (assignTo: string | null) =>
      applyVerb(assignTo, {
        verb: 'Assigned',
        bulkAction: (a) => ({ type: 'assign', assignTo: a }),
        ticketBulkAction: (a) => ({ type: 'assign', assignTo: a }),
        soloTicket: (id, a) =>
          assignTicketMutation.mutateAsync({ ticketId: id, assigneePrincipalId: a }),
        soloConversation: (id, a) =>
          assignConversationFn({ data: { conversationId: id, assignTo: a } }),
        messages: {
          ticket: { success: SOLO.ticketAssigned, error: SOLO.assignTicketFailed },
          conversation: {
            success: SOLO.conversationAssigned,
            error: SOLO.assignConversationFailed,
          },
        },
      }),
    [applyVerb, assignTicketMutation]
  )

  const applyAssignTeam = useCallback(
    (teamId: string) =>
      applyVerb(teamId, {
        verb: 'Assigned',
        bulkAction: (t) => ({ type: 'assign_team', teamId: t }),
        ticketBulkAction: (t) => ({ type: 'assign_team', teamId: t }),
        soloTicket: (id, t) =>
          assignTicketMutation.mutateAsync({ ticketId: id, assigneeTeamId: t }),
        soloConversation: (id, t) =>
          assignConversationTeamFn({ data: { conversationId: id, teamId: t } }),
        messages: {
          ticket: { success: SOLO.assignedToTeam, error: SOLO.assignTeamFailed },
          conversation: { success: SOLO.assignedToTeam, error: SOLO.assignTeamFailed },
        },
      }),
    [applyVerb, assignTicketMutation]
  )

  const applyPriority = useCallback(
    (priority: ConversationPriority) =>
      applyVerb(priority, {
        verb: 'Updated',
        bulkAction: (p) => ({ type: 'priority', priority: p }),
        ticketBulkAction: (p) => ({ type: 'priority', priority: p }),
        soloTicket: (id, p) => priorityTicketMutation.mutateAsync({ ticketId: id, priority: p }),
        soloConversation: (id, p) =>
          setConversationPriorityFn({ data: { conversationId: id, priority: p } }),
        messages: {
          ticket: { success: SOLO.priorityUpdated, error: SOLO.priorityFailed },
          conversation: { success: SOLO.priorityUpdated, error: SOLO.priorityFailed },
        },
      }),
    [applyVerb, priorityTicketMutation]
  )

  // Fields are set on tickets only, and only on a selection: the open ticket
  // has them in its own panel.
  const applyField = useCallback<BulkFieldControl['onApply']>(
    async (change) => {
      setBulkMenu(null)
      try {
        // The list can change while the menu is open. Never skip a row silently.
        const { ticketIds, complete } = selectedTickets(selectedIds, items)
        if (!complete) throw new Error('a selected row has no ticket in the list')
        const { succeeded, failed } = await bulkUpdateTicketsFn({
          data: { ticketIds, action: { type: 'set_field', ...change } },
        })
        summarize('Updated', succeeded.length, failed.length)
        refreshInbox()
        for (const id of ticketIds)
          void queryClient.invalidateQueries({ queryKey: ticketKeys.detail(id) })
        // An attribute of a linked ticket is its conversation's too.
        for (const item of items) {
          if (item.kind === 'conversation' && item.linkedTicket) {
            const { conversation, linkedTicket } = item
            if (!ticketIds.includes(linkedTicket.id)) continue
            void queryClient.invalidateQueries({
              queryKey: conversationKeys.agentThread(conversation.id),
            })
          }
        }
        if (failed.length === 0) clearSelection()
      } catch {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.bulkActionFailed',
            defaultMessage: 'Bulk action failed',
          })
        )
      }
    },
    [selectedIds, items, summarize, refreshInbox, queryClient, clearSelection, intl]
  )
  const canSetFields = permissions.has(PERMISSIONS.TICKET_SET_STATUS)
  const bulkField = useMemo((): BulkFieldControl | undefined => {
    const { ticketIds, typeId, complete } = selectedTickets(selectedIds, items)
    if (!canSetFields || ticketIds.length === 0) return undefined
    return {
      disabled: !complete,
      ticketFields: registryTypes?.find((type) => type.id === typeId)?.fields ?? [],
      ticketId: canListAttributes ? undefined : ticketIds[0],
      onApply: applyField,
    }
  }, [selectedIds, items, registryTypes, canSetFields, canListAttributes, applyField])

  // Snooze has no ticket-row equivalent (§2.5: the status axis stands in for
  // it) — the bulk bar disables its trigger whenever the target includes a
  // ticket (`hasTicketTarget`), so this only ever runs against conversation ids.
  const applySnooze = useCallback(
    async (until: string | null) => {
      if (hasSelection) {
        return runConversationOnlyBulk({ type: 'snooze', until }, 'Snoozed')
      }
      if (!selectedRef || selectedRef.kind === 'ticket') return
      return runSolo(
        () => snoozeConversationFn({ data: { conversationId: selectedRef.id, until } }),
        { success: SOLO.conversationSnoozed, error: SOLO.snoozeFailed }
      )
    },
    [hasSelection, selectedRef, runConversationOnlyBulk, runSolo]
  )

  // Tagging has no ticket-row equivalent either (tickets carry no tags), so the
  // bar disables its trigger whenever the target includes a ticket
  // (`hasTicketTarget`) and this only ever runs against conversation ids. The
  // bulk mutation refreshes the tag taxonomy + counts itself; the solo path goes
  // through the single-conversation add fn, so it refreshes the open thread and
  // the counts here.
  const applyTag = useCallback(
    async (tagId: string) => {
      if (hasSelection) {
        await runConversationOnlyBulk({ type: 'tag', tagId }, 'Tagged')
        refreshInbox()
        return
      }
      if (!selectedRef || selectedRef.kind === 'ticket') return
      const conversationId = selectedRef.id
      return runSolo(
        async () => {
          await addConversationTagFn({ data: { conversationId, tagId } })
          void queryClient.invalidateQueries({
            queryKey: conversationKeys.agentThread(conversationId),
          })
          void queryClient.invalidateQueries({ queryKey: CONVERSATION_TAGS_KEY })
        },
        { success: SOLO.tagAdded, error: SOLO.tagFailed }
      )
    },
    [hasSelection, selectedRef, runConversationOnlyBulk, runSolo, refreshInbox, queryClient]
  )

  // A macro reply posts a conversation message, so like snooze/tag it has no
  // ticket-row equivalent — the bar disables its trigger for ticket targets
  // (`hasTicketTarget`) and this only ever runs against conversation ids. The
  // solo case goes through the same bulk fn with the single id: applying from
  // the bar sends immediately (unlike the composer's picker, which stages the
  // rendered body for editing first).
  const applyMacroReply = useCallback(
    async (macroId: string) => {
      if (hasSelection) {
        await runConversationOnlyBulk({ type: 'macro', macroId }, 'Replied')
        refreshInbox()
        return
      }
      if (!selectedRef || selectedRef.kind === 'ticket') return
      const conversationId = selectedRef.id
      return runSolo(
        async () => {
          const res = await bulk.mutateAsync({
            conversationIds: [conversationId],
            action: { type: 'macro', macroId },
          })
          if (unsentReplies(res).length > 0) throw new Error(res.failed[0].reason)
        },
        { success: SOLO.replySent, error: SOLO.macroReplyFailed }
      )
    },
    [hasSelection, selectedRef, runConversationOnlyBulk, runSolo, refreshInbox, bulk]
  )

  const applyClose = useCallback(async () => {
    const closedStatusId = resolveDefaultClosedStatusId(ticketStatusList)
    if (hasSelection) {
      const { ticketIds } = splitByKind(selectedIds)
      if (ticketIds.length > 0 && !closedStatusId) {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.noClosedTicketStatus',
            defaultMessage: 'No closed ticket status is configured',
          })
        )
      }
      try {
        // `runMixedBulk` already does the succeeded/failed merge, the summary
        // toast, `refreshInbox`, and the clear-selection/keep-menu-open split;
        // only the required-attributes blocking prompt below is close-specific,
        // so it reads `conversationResult` straight off the shared helper's
        // return value instead of re-running the whole dispatch by hand. No
        // ticket verb at all (rather than the missing-status toast above)
        // when there's no closed status configured — mirrors the pre-shared
        // behavior of silently skipping ticket ids in that case.
        const { conversationResult } = await runMixedBulk(
          'Closed',
          { type: 'close' },
          closedStatusId ? { type: 'set_status', statusId: closedStatusId } : null
        )
        // Required-to-close refusals get the blocking prompt (one line per
        // distinct reason); other failures keep the generic summary toast.
        const blocked = [
          ...new Set(
            conversationResult.failed
              .map((f) => f.reason)
              .filter((reason) => isMissingRequiredAttributesMessage(reason))
          ),
        ]
        if (blocked.length > 0) {
          const count = conversationResult.failed.filter((f) =>
            isMissingRequiredAttributesMessage(f.reason)
          ).length
          setCloseBlocked([
            intl.formatMessage(
              {
                id: 'admin.inbox.inbox.missingRequired',
                defaultMessage:
                  '{count, plural, one {# conversation is} other {# conversations are}} missing required attributes.',
              },
              { count }
            ),
            ...blocked,
          ])
        }
      } catch {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.bulkActionFailed',
            defaultMessage: 'Bulk action failed',
          })
        )
      }
      return
    }
    if (!selectedRef) return
    if (selectedRef.kind === 'ticket') {
      if (!closedStatusId) {
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.noClosedTicketStatus',
            defaultMessage: 'No closed ticket status is configured',
          })
        )
        return
      }
      return runSolo(
        () =>
          statusTicketMutation.mutateAsync({
            ticketId: selectedRef.id,
            statusId: closedStatusId as TicketStatusId,
          }),
        { success: SOLO.ticketResolved, error: SOLO.resolveFailed }
      )
    }
    setBulkMenu(null)
    try {
      await setConversationStatusFn({ data: { conversationId: selectedRef.id, status: 'closed' } })
      refreshInbox()
      toast.success(
        intl.formatMessage({
          id: 'admin.inbox.inbox.conversationClosed',
          defaultMessage: 'Conversation closed',
        })
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : null
      if (message && isMissingRequiredAttributesMessage(message)) setCloseBlocked([message])
      else
        toast.error(
          intl.formatMessage({
            id: 'admin.inbox.inbox.failedToCloseConversation',
            defaultMessage: 'Failed to close conversation',
          })
        )
    }
  }, [
    hasSelection,
    selectedIds,
    selectedRef,
    ticketStatusList,
    runMixedBulk,
    statusTicketMutation,
    runSolo,
    refreshInbox,
    intl,
  ])

  // Reopen stays conversation-only for M2 — the ticket capability matrix (§2.5)
  // has no "reopen" verb of its own (a resolved ticket is reopened via its
  // status control), so a ticket-only target is a no-op here.
  const applyReopen = useCallback(async () => {
    if (hasSelection) {
      return runConversationOnlyBulk({ type: 'reopen' }, 'Reopened')
    }
    if (!selectedRef || selectedRef.kind === 'ticket') return
    return runSolo(
      () => setConversationStatusFn({ data: { conversationId: selectedRef.id, status: 'open' } }),
      { success: SOLO.conversationReopened, error: SOLO.reopenFailed }
    )
  }, [hasSelection, selectedRef, runConversationOnlyBulk, runSolo])

  // Focus the open thread's composer in a given mode, switching the thread into
  // that mode first when it isn't already there. The thread owns both the mode
  // and the editor, so this goes through its imperative handle rather than a
  // DOM lookup. Works for either thread kind.
  const focusComposer = useCallback((mode: ComposerMode) => {
    composerHandleRef.current?.focusComposer(mode)
  }, [])

  // j / k: move the open item to the next / previous row in the list.
  const moveSelection = useCallback(
    (delta: number) => {
      if (items.length === 0) return
      const ids = items.map((it) => itemRefId(it))
      const idx = selectedId ? ids.indexOf(selectedId) : -1
      const nextIdx =
        idx < 0
          ? delta > 0
            ? 0
            : ids.length - 1
          : Math.min(Math.max(idx + delta, 0), ids.length - 1)
      setSelectedId(ids[nextIdx])
    },
    [items, selectedId, setSelectedId]
  )

  // The single action router shared by the command bar and the keyboard hook.
  // Both-scope value actions (assign/team/priority/snooze) pop the matching menu
  // in the floating bar (targeting the selection, or the single open thread);
  // close/reopen apply immediately. Snooze is additionally gated on
  // `!hasTicketTarget` (§2.5). See the report for the value-action UX note.
  const onInboxAction = useCallback(
    (id: InboxActionId) => {
      const needsTarget = hasSelection || hasActiveConversation
      switch (id) {
        case 'reply':
          focusComposer('reply')
          break
        case 'note':
          focusComposer('note')
          break
        case 'macro':
          // With a selection the floating bar owns the macro menu (a macro
          // reply posts a conversation message, so ticket targets are gated
          // out like snooze). On the single open thread the composer owns the
          // picker; a note-only thread no-ops (mirrors the picker's render
          // gate on capabilities.macros).
          if (hasSelection) {
            if (!hasTicketTarget) setBulkMenu('macro')
          } else {
            composerHandleRef.current?.openMacros()
          }
          break
        case 'next':
          moveSelection(1)
          break
        case 'prev':
          moveSelection(-1)
          break
        case 'toggle_select':
          if (selectedId) toggleSelect(selectedId)
          break
        case 'assign':
          if (needsTarget) setBulkMenu('assign')
          break
        case 'assign_team':
          if (needsTarget) setBulkMenu('assign_team')
          break
        case 'priority':
          if (needsTarget) setBulkMenu('priority')
          break
        case 'snooze':
          if (needsTarget && !hasTicketTarget) setBulkMenu('snooze')
          break
        case 'close':
          if (needsTarget) void applyClose()
          break
        case 'reopen':
          if (needsTarget) void applyReopen()
          break
        case 'create_ticket':
          // Never mint an orphan ticket on a conversation that already links
          // one (the palette row is greyed out via hasLinkedTicket; this also
          // covers the `c` key, which skips the palette's disabled gate).
          if (activeLinkedTicket) break
          if (selectedRef?.kind === 'conversation') setCreateTicketToken((t) => t + 1)
          else if (!hasTicketTarget) setStandaloneCreateTicketOpen(true)
          break
        case 'open_ticket':
          // The linked-ticket alternative to create_ticket: the ticket has no
          // row of its own (one-row rule), but selecting its id opens its
          // thread the same way a cross-scope deep-link would.
          if (activeLinkedTicket) setSelectedId(activeLinkedTicket.id)
          break
        case 'copilot':
          // No-op unless the Copilot tab actually exists for this viewer and
          // an item is open — never a broken state (mirrors the palette gate
          // in isInboxActionEnabled).
          if (copilotAvailable && selectedRef) setOpenCopilotToken((t) => t + 1)
          break
      }
    },
    [
      hasSelection,
      hasActiveConversation,
      hasTicketTarget,
      activeLinkedTicket,
      selectedRef,
      focusComposer,
      moveSelection,
      selectedId,
      toggleSelect,
      setSelectedId,
      applyClose,
      applyReopen,
      copilotAvailable,
    ]
  )

  // The page's closed dialogs and command bar are memoised; these keep their
  // handlers stable so a list or thread update does not render them again.
  const runInboxAction = useStableCallback(onInboxAction)
  const openSavedView = useStableCallback((viewId: ConversationViewId) =>
    setNav({ kind: 'custom', viewId }, true)
  )
  const selectCreatedTicket = useStableCallback((id: TicketId) => setSelectedId(id))
  const clearCloseBlocked = useCallback(() => setCloseBlocked(null), [])

  // Bind global shortcuts only when the inbox itself is focused — never behind a
  // modal (command bar, help, the view dialog, or the `?post=` overlay), so their
  // own key handling wins.
  useInboxKeyboard({
    enabled: !commandOpen && !helpOpen && !viewDialogOpen && !urlPost,
    onAction: onInboxAction,
    onOpenCommandBar: () => setCommandOpen(true),
    onOpenHelp: () => setHelpOpen(true),
  })

  // The list header's slot: the Quackback AI view's outcome sub-filter chips
  // (Resolved/Escalated/Pending). Memoized so opening an item leaves the
  // (memoized) list header as it was.
  const listHeaderSlot = useMemo(
    () =>
      isQuinnView ? (
        <QuinnViewHeader
          value={urlAi}
          counts={assistantCounts}
          onChange={(ai) => updateSearch({ ai, i: undefined, m: undefined })}
        />
      ) : isTestView ? (
        <TestViewHeader
          onDeleted={() => {
            refreshInbox()
            setNav({ kind: 'view', view: 'all' })
          }}
        />
      ) : undefined,
    [isQuinnView, isTestView, urlAi, assistantCounts, updateSearch, refreshInbox, setNav]
  )

  // The company refinement, offered only when the workspace has companies.
  // Memoized for the same reason as the header slot.
  const companyFilter = useMemo(
    () =>
      companies && companies.length > 0
        ? {
            companies,
            value: urlCompany,
            onChange: (id: string | undefined) =>
              updateSearch({ company: id, i: undefined, m: undefined }),
          }
        : undefined,
    [companies, urlCompany, updateSearch]
  )

  // The floating bar shows for a real multi-selection, or when a value menu was
  // popped for the single open item.
  const bulkBarVisible = hasSelection || (bulkMenu !== null && hasActiveConversation)

  return (
    <div className="flex h-full">
      <InboxNavSidebar
        nav={nav}
        onSelect={setNav}
        onCreateView={openCreateView}
        onEditView={openEditView}
      />
      <ConversationViewDialog
        attributes={attributes}
        ticketTypes={registryTypes}
        open={viewDialogOpen}
        onOpenChange={setViewDialogOpen}
        editing={editingView}
        onSaved={openSavedView}
      />
      <RequiredAttributesDialog messages={closeBlocked} onClose={clearCloseBlocked} />
      {/* Standalone create-ticket (command bar with nothing selected) — the
          "from a conversation" flow is mounted inside `AgentConversationThread`
          instead, where the conversation data it prefills from already lives. */}
      <CreateTicketDialog
        open={standaloneCreateTicketOpen}
        onOpenChange={setStandaloneCreateTicketOpen}
        onCreated={selectCreatedTicket}
        onChanged={refreshInbox}
      />
      {isSaved ? (
        <SavedMessagesColumn selectedId={selectedId} onSelect={selectSavedMessage} />
      ) : (
        <ConversationListColumn
          nav={nav}
          onSelectNav={setNav}
          scopeLabel={scopeLabel}
          archivedFields={activeView?.archivedFields}
          showRefinements={showRefinements}
          headerSlot={listHeaderSlot}
          onMove={hasSelection ? undefined : moveSelection}
          dateFilter={dateFilter}
          companyFilter={companyFilter}
          searchInput={searchInput}
          onSearchInput={setSearchInput}
          facet={facet}
          onFacet={setFacet}
          priorityFilter={priorityFilter}
          onPriorityFilter={setPriorityFilter}
          ticketTypeFilter={urlTicketType}
          onTicketTypeFilter={setTicketTypeFilter}
          ticketTypeOptions={ticketTypeOptions}
          channelFilter={urlChannel}
          onChannelFilter={setChannelFilter}
          sort={sort}
          onSort={setSort}
          loading={listLoading}
          items={items}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      )}

      {/* Thread / detail pane. Both kinds render the unified thread, which
          mounts the one unified `InboxDetailPanel` internally (§2.7, M5). */}
      <div
        className={cn('min-w-0 flex-1', !selectedRef && 'hidden md:block md:max-xl:short:hidden')}
      >
        {selectedRef?.kind === 'ticket' ? (
          <AgentConversationThread
            key={selectedRef.id}
            item={selectedRef}
            targetMessageId={null}
            onChanged={refreshInbox}
            onBack={() => setSelectedId(null)}
            onSelectItem={setSelectedId}
            onOpenPost={openPost}
            isVisitorTyping={false}
            isOtherAgentTyping={false}
            openCopilotToken={openCopilotToken}
            composerRef={composerHandleRef}
            detailPanelShown={isDetailPanelViewport}
          />
        ) : selectedRef?.kind === 'conversation' ? (
          <AgentConversationThread
            key={selectedRef.id}
            item={selectedRef}
            targetMessageId={targetMessageId}
            onChanged={refreshInbox}
            onBack={() => setSelectedId(null)}
            onSelectItem={setSelectedId}
            onOpenPost={openPost}
            isVisitorTyping={visitorTyping}
            isOtherAgentTyping={otherAgentTyping}
            createTicketToken={createTicketToken}
            openCopilotToken={openCopilotToken}
            composerRef={composerHandleRef}
            detailPanelShown={isDetailPanelViewport}
          />
        ) : (
          <div className="hidden h-full items-center justify-center md:flex">
            <EmptyState
              icon={isTicketScope ? TicketIcon : ChatBubbleLeftRightIcon}
              title={intl.formatMessage(
                isTicketScope
                  ? { id: 'admin.inbox.inbox.selectTicket', defaultMessage: 'Select a ticket' }
                  : {
                      id: 'admin.inbox.inbox.selectConversation',
                      defaultMessage: 'Select a conversation',
                    }
              )}
              description={intl.formatMessage(
                isTicketScope
                  ? {
                      id: 'admin.inbox.inbox.chooseTicket',
                      defaultMessage: 'Choose a ticket from the list to view and reply.',
                    }
                  : {
                      id: 'admin.inbox.inbox.chooseConversation',
                      defaultMessage: 'Choose a conversation from the list to view and reply.',
                    }
              )}
            />
          </div>
        )}
      </div>

      {bulkBarVisible && (
        <BulkActionBar
          count={hasSelection ? selectedIds.size : 1}
          solo={!hasSelection}
          pending={bulk.isPending}
          openMenu={bulkMenu}
          onOpenMenuChange={setBulkMenu}
          onClear={clearSelection}
          onAssign={applyAssign}
          onAssignTeam={applyAssignTeam}
          onPriority={applyPriority}
          onSnooze={applySnooze}
          onTag={applyTag}
          onMacro={applyMacroReply}
          onClose={applyClose}
          field={bulkField}
          disableSnooze={hasTicketTarget}
          disableTag={hasTicketTarget}
          disableMacro={hasTicketTarget}
          spam={nav.kind === 'view' && nav.view === 'spam'}
          onRestore={() => runConversationOnlyBulk({ type: 'restore_spam' }, 'Restored')}
          onDeleteForever={() => runConversationOnlyBulk({ type: 'delete_forever' }, 'Deleted')}
        />
      )}

      <InboxCommandBar
        open={commandOpen}
        onOpenChange={setCommandOpen}
        onAction={runInboxAction}
        hasSelection={hasSelection}
        hasActiveConversation={hasActiveConversation}
        hasTicketTarget={hasTicketTarget}
        hasLinkedTicket={!!activeLinkedTicket}
        linkedTicketNumber={activeLinkedTicket?.number}
        copilotAvailable={copilotAvailable}
      />
      <ShortcutHelpPanel
        open={helpOpen}
        onOpenChange={setHelpOpen}
        copilotAvailable={copilotAvailable}
      />
    </div>
  )
}
