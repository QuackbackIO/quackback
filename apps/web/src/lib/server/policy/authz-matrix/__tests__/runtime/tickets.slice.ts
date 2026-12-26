/**
 * The tickets slice: which entry points it covers, and one valid call for each.
 *
 * A case holds only what cannot be read from the code: an input the handler
 * accepts, built from rows of the workspace it is given. Who may make the call
 * is never written here. It is read from the scanned gates, so a case cannot
 * disagree with the code about the permission an entry point requires.
 *
 * Each input plants the rows it names, so every call works on rows of its own.
 *
 * Every entry point in the slice needs a case, and every case needs a live
 * entry point. The suites fail on either mismatch.
 */
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { RouteCall, Slice, SliceCase, SliceCases } from './harness'
import type { Workspace } from './world'

export const TICKETS_SLICE: Slice = {
  serverFunctionFiles: ['lib/server/functions/tickets.ts'],
  routeDirectories: [
    'routes/api/v1/tickets/',
    'routes/api/v1/ticket-statuses/',
    'routes/api/v1/ticket-types/',
  ],
}

const ticket = async (w: Workspace) => ({ ticketId: (await w.newTicket()).ticketId })
const ticketParams = async (w: Workspace): Promise<RouteCall> => ({ params: await ticket(w) })
// Sharing needs a customer ticket with a conversation thread to share.
const pairedTicket = async (w: Workspace) => {
  const { ticketId } = await w.newTicket()
  await w.pair(ticketId, await w.newConversation())
  return { ticketId }
}
const pairedTicketParams = async (w: Workspace): Promise<RouteCall> => ({
  params: await pairedTicket(w),
})

const changePriority = async (w: Workspace): Promise<RouteCall> => ({
  body: {
    ticketIds: [(await w.newTicket()).ticketId],
    action: { type: 'priority', priority: 'high' },
  },
})

const FN = 'lib/server/functions/tickets.ts'
const fn = (name: string, c: SliceCase): [string, SliceCase] => [`${FN}::${name}`, c]
const route = (file: string, method: string, c: SliceCase): [string, SliceCase] => [
  `routes/api/v1/${file}::${method}`,
  c,
]

export const TICKETS_CASES: SliceCases = Object.fromEntries([
  // Agent reads
  fn('listTicketsFn', { input: async (w) => (await w.newTicket(), {}), answersWithRows: true }),
  fn('searchTicketsFn', {
    input: async (w) => ({ query: (await w.newTicket()).word }),
    answersWithRows: true,
    whenRowsAreUnknown: (answer) => Array.isArray(answer) && answer.length === 0,
  }),
  fn('getTicketFn', { input: ticket, answersWithRows: true }),
  fn('fetchTicketActivityFn', { input: ticket }),
  fn('getTicketLinksFn', { input: ticket }),
  fn('fetchTicketExternalLinksFn', { input: ticket }),
  fn('getTicketProvenanceConversationsFn', { input: ticket }),
  fn('listTicketMessagesFn', { input: ticket, answersWithRows: true }),
  fn('exportTicketTranscriptFn', { input: ticket }),
  fn('getTicketWatchStatusFn', { input: ticket }),
  fn('listTicketWatchersFn', { input: ticket }),
  fn('listEligibleTicketWatcherIdsFn', {
    input: ticket,
    // Returns existing teammate IDs, never the newly planted ticket ID.
    whenRowsAreUnknown: (answer) => Array.isArray(answer) && answer.length === 0,
  }),

  // Agent writes
  fn('createTicketFn', {
    input: (w) => ({ type: 'customer', title: `Billing question ${w.marker}` }),
  }),
  fn('setTicketStatusFn', {
    input: async (w) => ({ ...(await ticket(w)), statusId: await w.newStatus() }),
  }),
  fn('assignTicketFn', {
    input: async (w) => ({ ...(await ticket(w)), assigneePrincipalId: w.manager.principalId }),
  }),
  fn('setTicketPriorityFn', { input: async (w) => ({ ...(await ticket(w)), priority: 'high' }) }),
  fn('setTicketTitleFn', { input: async (w) => ({ ...(await ticket(w)), title: 'Renamed' }) }),
  fn('setTicketDueAtFn', {
    input: async (w) => ({ ...(await ticket(w)), dueAt: '2030-01-15T09:00:00Z' }),
  }),
  fn('bulkUpdateTicketsFn', {
    input: async (w) => ({
      ticketIds: [(await w.newTicket()).ticketId],
      action: { type: 'priority', priority: 'high' },
    }),
    answersWithRows: true,
    // Each ticket is tried on its own; one that is not there is reported as failed.
    whenRowsAreUnknown: (answer) => (answer as { succeeded: unknown[] }).succeeded.length === 0,
    variants: {
      [PERMISSIONS.TICKET_SET_STATUS]: async (w) => ({
        ticketIds: [(await w.newTicket()).ticketId],
        action: { type: 'priority', priority: 'high' },
      }),
      [PERMISSIONS.TICKET_ASSIGN]: async (w) => ({
        ticketIds: [(await w.newTicket()).ticketId],
        action: { type: 'assign', assignTo: w.manager.principalId },
      }),
    },
  }),
  fn('linkTicketToTrackerFn', {
    input: async (w) => ({
      trackerTicketId: (await w.newTicket('tracker')).ticketId,
      ticketId: (await w.newTicket()).ticketId,
    }),
  }),
  fn('unlinkTicketFromTrackerFn', {
    input: async (w) => ({
      trackerTicketId: (await w.newTicket('tracker')).ticketId,
      ticketId: (await w.newTicket()).ticketId,
    }),
  }),
  fn('searchTicketIssuesFn', {
    input: async (w) => ({
      ...(await ticket(w)),
      integrationType: 'github',
      scope: 'test',
      query: 'login',
    }),
    allowed: 'passes-gate',
  }),
  fn('linkTicketIssueFn', {
    input: async (w) => ({
      ...(await ticket(w)),
      issue: 'acme/app#1',
      integrationType: 'github',
    }),
    allowed: 'passes-gate',
  }),
  fn('createTicketIssueFn', {
    input: async (w) => ({ ...(await ticket(w)), integrationType: 'github' }),
    allowed: 'passes-gate',
  }),
  fn('unlinkTicketIssueFn', {
    input: async (w) => ({ ...(await ticket(w)), linkId: createId('ticket_external_link') }),
    allowed: 'passes-gate',
  }),
  // A ticket with no linked issues: the sync has nothing to push and answers at once.
  fn('syncTicketIntegrationsFn', { input: ticket }),
  fn('linkTicketToConversationFn', {
    input: async (w) => ({ ...(await ticket(w)), conversationId: await w.newConversation() }),
  }),
  fn('suggestTicketFieldValuesFn', {
    input: async (w) => ({
      conversationId: await w.newConversation(),
      ticketTypeId: w.customerTicketTypeId,
    }),
  }),
  fn('sendTicketMessageFn', {
    input: async (w) => ({ ...(await ticket(w)), content: `We are looking into it ${w.marker}` }),
  }),
  fn('addTicketNoteFn', {
    input: async (w) => ({ ...(await ticket(w)), content: `Seen before ${w.marker}` }),
  }),
  fn('markTicketUnreadFromMessageFn', {
    input: async (w) => {
      const { ticketId, messageId } = await w.newTicket()
      return { ticketId, messageId }
    },
  }),
  fn('markTicketReadFn', { input: ticket }),
  fn('watchTicketFn', { input: ticket }),
  fn('unwatchTicketFn', { input: ticket }),
  fn('muteTicketFn', { input: async (w) => ({ ...(await ticket(w)), days: 7 }) }),
  fn('unmuteTicketFn', { input: ticket }),
  fn('adminAddTicketWatcherFn', {
    input: async (w) => ({ ...(await ticket(w)), principalId: w.manager.principalId }),
  }),
  fn('adminRemoveTicketWatcherFn', {
    input: async (w) => ({ ...(await ticket(w)), principalId: w.manager.principalId }),
  }),
  fn('listTicketParticipantsFn', { input: pairedTicket }),
  fn('addTicketParticipantFn', {
    input: async (w) => ({ ...(await pairedTicket(w)), email: w.otherPortalUser.email }),
  }),
  fn('removeTicketParticipantFn', {
    input: async (w) => ({
      ...(await pairedTicket(w)),
      principalId: w.otherPortalUser.principalId,
    }),
  }),

  // Status settings
  fn('listTicketStatusesFn', { input: () => undefined }),
  fn('getTicketStageLabelsFn', { input: () => undefined }),
  fn('createTicketStatusFn', {
    input: (w) => ({
      name: `Escalated ${w.marker}`.slice(0, 50),
      color: '#112233',
      category: 'open',
    }),
  }),
  fn('updateTicketStatusFn', {
    input: async (w) => ({ id: await w.newStatus(), color: '#445566' }),
  }),
  fn('reorderTicketStatusesFn', {
    input: async (w) => ({ orderedIds: [await w.newStatus()] }),
    // An id that matches no status moves nothing, and the answer does not say.
    answerTellsNothing: true,
  }),
  fn('deleteTicketStatusFn', { input: async (w) => ({ id: await w.newStatus() }) }),
  fn('setTicketStageLabelsFn', { input: () => ({ received: 'Received' }) }),

  // Requester side
  fn('getMyTicketStageLabelsFn', { input: () => undefined }),
  fn('getMyTicketFormFn', { input: () => undefined }),
  fn('getMyTicketsFn', {
    input: async (w) => (await w.newTicket(), undefined),
    answersWithRows: true,
  }),
  fn('getMyTicketWatchStatusFn', { input: ticket }),
  fn('watchMyTicketFn', { input: ticket }),
  fn('unwatchMyTicketFn', { input: ticket }),
  fn('getMyTicketSharingFn', { input: pairedTicket }),
  fn('listMyTicketColleaguesFn', { input: pairedTicket }),
  fn('shareMyTicketFn', {
    input: async (w) => ({
      ...(await pairedTicket(w)),
      principalId: w.otherPortalUser.principalId,
    }),
    // Sharing also needs the requester and the colleague in one company, which
    // the suite's people are not. The service's company rule is covered in
    // ticket-sharing.db.test.ts; here the call must get past the gate.
    allowed: 'passes-gate',
  }),
  fn('removeMyTicketShareFn', {
    input: async (w) => ({
      ...(await pairedTicket(w)),
      principalId: w.otherPortalUser.principalId,
    }),
  }),
  fn('getConversationLinkedTicketFn', {
    input: async (w) => {
      const { ticketId } = await w.newTicket()
      const conversationId = await w.newConversation()
      await w.pair(ticketId, conversationId)
      return { conversationId }
    },
    answersWithRows: true,
    // No linked ticket of the caller's is a value here, not an error.
    whenRowsAreUnknown: (answer) => answer === null,
  }),
  fn('createMyTicketFn', { input: (w) => ({ title: `Refund request ${w.marker}` }) }),

  // REST
  route('tickets/index.ts', 'GET', {
    input: async (w) => (await w.newTicket(), {}),
    answersWithRows: true,
  }),
  route('tickets/index.ts', 'POST', {
    input: (w): RouteCall => ({ body: { title: `Billing question ${w.marker}` } }),
  }),
  route('tickets/$ticketId.ts', 'GET', { input: ticketParams, answersWithRows: true }),
  route('tickets/$ticketId.ts', 'DELETE', { input: ticketParams }),
  route('tickets/$ticketId.activity.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.provenance.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.transcript.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.attributes.ts', 'GET', { input: ticketParams, answersWithRows: true }),
  route('tickets/$ticketId.attributes.ts', 'PATCH', {
    input: async (w) => ({
      params: await ticket(w),
      body: { key: await w.newAttribute(), value: w.marker },
    }),
    answersWithRows: true,
  }),
  route('tickets/$ticketId.read.ts', 'POST', { input: ticketParams }),
  route('tickets/$ticketId.unread.ts', 'POST', {
    input: async (w) => {
      const { ticketId, messageId } = await w.newTicket()
      return { params: { ticketId }, body: { messageId } }
    },
  }),
  route('tickets/$ticketId.mute.ts', 'POST', {
    input: async (w) => ({ params: { ticketId: await w.newWatchedTicket() }, body: { days: 7 } }),
  }),
  route('tickets/$ticketId.unmute.ts', 'POST', {
    input: async (w) => ({ params: { ticketId: await w.newWatchedTicket() } }),
  }),
  route('tickets/$ticketId.watch.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.watch.ts', 'POST', { input: ticketParams }),
  route('tickets/$ticketId.unwatch.ts', 'POST', { input: ticketParams }),
  route('tickets/$ticketId.watchers.ts', 'GET', { input: ticketParams }),
  ...['watchers', 'watchers.remove'].map((suffix) =>
    route(`tickets/$ticketId.${suffix}.ts`, 'POST', {
      input: async (w) => ({
        params: await ticket(w),
        body: { principalId: w.manager.principalId },
      }),
    })
  ),
  route('tickets/$ticketId.issues.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.issues.ts', 'POST', {
    input: async (w) => ({
      params: await ticket(w),
      body: { provider: 'github', reference: 'acme/app#1' },
    }),
    allowed: 'passes-gate',
  }),
  route('tickets/$ticketId.issues.$issueLinkId.ts', 'DELETE', {
    input: async (w) => ({
      params: { ...(await ticket(w)), issueLinkId: createId('ticket_external_link') },
    }),
    allowed: 'passes-gate',
  }),
  route('tickets/$ticketId.issue-preview.ts', 'GET', {
    input: async (w) => ({
      params: await ticket(w),
      query: { provider: 'github', message: 'omit' },
    }),
    allowed: 'passes-gate',
  }),
  route('tickets/$ticketId.issue-operations.ts', 'POST', {
    input: async (w) => ({
      params: await ticket(w),
      body: { provider: 'github', message: 'omit', revision: '0'.repeat(64) },
    }),
    allowed: 'passes-gate',
  }),
  route('tickets/$ticketId.issue-operations.$operationId.ts', 'GET', {
    input: async (w) => ({ params: { ...(await ticket(w)), operationId: crypto.randomUUID() } }),
    allowed: 'passes-gate',
  }),
  route('tickets/bulk.ts', 'POST', {
    input: changePriority,
    variants: {
      [PERMISSIONS.TICKET_SET_STATUS]: changePriority,
      [PERMISSIONS.TICKET_ASSIGN]: async (w) => ({
        body: {
          ticketIds: [(await w.newTicket()).ticketId],
          action: { type: 'assign', assignTo: w.manager.principalId },
        },
      }),
    },
    answersWithRows: true,
    whenRowsAreUnknown: (answer) =>
      (answer as { data: { succeeded: unknown[] } }).data.succeeded.length === 0,
  }),
  route('tickets/$ticketId.messages.ts', 'GET', { input: ticketParams, answersWithRows: true }),
  route('tickets/$ticketId.reply.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { content: `We are looking into it ${w.marker}` },
    }),
  }),
  route('tickets/$ticketId.note.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { content: `Seen before ${w.marker}` },
    }),
  }),
  route('tickets/$ticketId.status.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { statusId: await w.newStatus() },
    }),
  }),
  route('tickets/$ticketId.assign.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { assigneePrincipalId: w.manager.principalId },
    }),
  }),
  route('tickets/$ticketId.priority.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { priority: 'high' },
    }),
  }),
  route('tickets/$ticketId.title.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { title: 'Renamed' },
    }),
  }),
  route('tickets/$ticketId.due.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { dueAt: '2030-01-15T09:00:00Z' },
    }),
  }),
  route('tickets/$ticketId.links.ts', 'GET', { input: ticketParams, answersWithRows: true }),
  ...['POST', 'DELETE'].map((method) =>
    route('tickets/$ticketId.links.ts', method, {
      input: async (w): Promise<RouteCall> => ({
        params: await ticket(w),
        body: { trackerTicketId: (await w.newTicket('tracker')).ticketId },
      }),
    })
  ),
  route('tickets/$ticketId.conversation.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      params: await ticket(w),
      body: { conversationId: await w.newConversation() },
    }),
  }),
  route('tickets/$ticketId.participants.ts', 'GET', { input: pairedTicketParams }),
  route('tickets/$ticketId.participants.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await pairedTicketParams(w)),
      body: { email: w.otherPortalUser.email },
    }),
  }),
  route('tickets/$ticketId.participants.$principalId.ts', 'DELETE', {
    input: async (w): Promise<RouteCall> => ({
      params: { ...(await pairedTicket(w)), principalId: w.otherPortalUser.principalId },
    }),
  }),
  route('ticket-statuses/index.ts', 'GET', { input: () => ({}) }),
  route('ticket-statuses/index.ts', 'POST', {
    input: () => ({
      body: {
        name: 'Updated ' + createId('ticket_status').slice(-10),
        category: 'pending',
        color: '#123456',
      },
    }),
  }),
  route('ticket-statuses/$ticketStatusId.ts', 'PATCH', {
    input: async (w) => ({
      params: { ticketStatusId: await w.newStatus() },
      body: { color: '#abcada' },
    }),
  }),
  route('ticket-statuses/$ticketStatusId.ts', 'DELETE', {
    input: async (w) => ({ params: { ticketStatusId: await w.newStatus() } }),
  }),
  route('ticket-statuses/order.ts', 'PUT', {
    input: async (w) => ({ body: { orderedIds: await w.allStatuses() } }),
  }),
  route('ticket-statuses/stages.ts', 'GET', { input: () => ({}) }),
  route('ticket-statuses/stages.ts', 'PUT', {
    input: () => ({
      body: {
        received: 'Received',
        in_progress: 'Working',
        awaiting_requester: 'Waiting',
        resolved: 'Resolved',
      },
    }),
  }),
  route('ticket-types/index.ts', 'GET', {
    input: async (w) => (await w.newType(), {}),
    answersWithRows: true,
  }),
  route('ticket-types/usage.ts', 'GET', {
    input: async (w) => (await w.newType(true), {}),
    answersWithRows: true,
  }),
  route('ticket-types/index.ts', 'POST', {
    input: () => ({
      body: { name: 'Question ' + createId('ticket_type').slice(-10), category: 'customer' },
    }),
  }),
  route('ticket-types/$ticketTypeId.ts', 'GET', {
    input: async (w) => ({ params: { ticketTypeId: await w.newType() } }),
    answersWithRows: true,
  }),
  route('ticket-types/$ticketTypeId.ts', 'PATCH', {
    input: async (w) => ({ params: { ticketTypeId: await w.newType() }, body: { icon: 'box' } }),
  }),
  route('ticket-types/$ticketTypeId.ts', 'DELETE', {
    input: async (w) => ({ params: { ticketTypeId: await w.newType() } }),
  }),
  route('ticket-types/$ticketTypeId.restore.ts', 'POST', {
    input: async (w) => ({ params: { ticketTypeId: await w.newType(true) } }),
  }),
])
