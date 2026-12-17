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
  routeDirectories: ['routes/api/v1/tickets/', 'routes/api/v1/ticket-statuses/'],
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
  fn('listTicketWatcherCandidatesFn', { input: ticket }),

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
  route('tickets/$ticketId.watchers.ts', 'GET', { input: ticketParams }),
  route('tickets/$ticketId.watchers.ts', 'POST', {
    input: async (w): Promise<RouteCall> => ({
      ...(await ticketParams(w)),
      body: { principalId: w.manager.principalId },
    }),
  }),
  route('tickets/$ticketId.watchers.$principalId.ts', 'DELETE', {
    input: async (w): Promise<RouteCall> => ({
      params: { ...(await ticket(w)), principalId: w.manager.principalId },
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
])
