import type { z } from 'zod'
import type {
  ConversationId,
  StatusIncidentConversationId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import { NotFoundError, ConflictError, ValidationError, ForbiddenError } from '@/lib/shared/errors'
import {
  assertConversationVisible,
  visibleConversationIds,
} from '../conversation/conversation-visibility'
import {
  getConversationIncidentLink,
  parseLinkTarget,
  searchLinkableIncidents,
  type LinkTarget,
  type LinkTargetSummary,
  type LinkRefusal,
} from '../status/status.conversation-links'
import {
  linkConversationToIncident,
  getLink,
  unlinkConversation,
  setPlannedReply,
} from '../status/status.conversation-link-writes'
import { listIncidentLinks } from '../status/status.incident-links'
import { retryLinkedReplies } from '../status/status.linked-replies'
import { type ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { validatedQuery } from './query'
import { parseTypeId } from './validation'
import { linkSearch, type linkChoice, type sharedReply } from './incident-links-contract'

function author(auth: ApiAuthContext) {
  if (auth.apiKey.kind !== 'personal' || !auth.scopePrincipalId)
    throw new ForbiddenError(
      'FORBIDDEN',
      'Use a personal key for actions that schedule or change customer replies.'
    )
  return auth.scopePrincipalId
}

function refusal(reason: LinkRefusal['reason'] | 'not_resolved'): never {
  switch (reason) {
    case 'not_found':
      throw new NotFoundError('NOT_FOUND', 'Incident or link not found.')
    case 'invalid_reply':
      throw new ValidationError('VALIDATION_ERROR', 'Enter a reply of 1 to 10,000 characters.')
    case 'already_replied':
      throw new ConflictError('CONFLICT', 'A sent or in-progress reply cannot be removed.')
    case 'not_open':
      throw new ConflictError('CONFLICT', 'The incident is no longer open.')
    case 'linked_elsewhere':
      throw new ConflictError(
        'CONFLICT',
        'Already linked to a different open incident. Unlink it first.'
      )
    case 'not_resolved':
      throw new ConflictError('CONFLICT', 'Only settled incidents can have failed replies retried.')
  }
}

export async function linkable(url: URL) {
  const input = validatedQuery(url, linkSearch)
  return searchLinkableIncidents(input.query ?? '')
}

async function visible(auth: ApiAuthContext, id: string) {
  const conversationId = parseTypeId<ConversationId>(id, 'conversation')
  await assertConversationVisible(conversationId, serviceActorFromApiAuth(auth))
  return conversationId
}

// Avoid revealing the existence or timing of links outside this caller's queues.
function summary(target: LinkTargetSummary) {
  const { linkedCount: _all, ...visibleTarget } = target
  return visibleTarget
}
export async function conversationIncident(auth: ApiAuthContext, id: string) {
  const link = await getConversationIncidentLink(await visible(auth, id))
  return { link: link ? { ...link, target: summary(link.target) } : null }
}

export async function linkIncident(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof linkChoice>
) {
  const target = parseLinkTarget(input.targetId)
  if (!target) return refusal('not_found')
  const result = await linkConversationToIncident({
    conversationId: await visible(auth, id),
    target,
    linkedBy: author(auth),
  })
  if (!result.ok) return refusal(result.reason)
  return { linkId: result.linkId }
}

export async function unlinkIncident(auth: ApiAuthContext, id: string) {
  author(auth)
  const link = await getLink(parseTypeId<StatusIncidentConversationId>(id, 'status_link'))
  if (!link) return refusal('not_found')
  await visible(auth, link.conversationId)
  const result = await unlinkConversation(link.id)
  if (!result.ok) return refusal(result.reason)
  return { linkId: link.id }
}

const incident = (id: string) => ({
  incidentId: parseTypeId<StatusIncidentId>(id, 'status_incident'),
})
const downtime = (id: string) => ({
  downtimeId: parseTypeId<StatusMonitorDowntimeId>(id, 'status_downtime'),
})

async function linked(auth: ApiAuthContext, target: LinkTarget) {
  const page = await listIncidentLinks(target, (ids) =>
    visibleConversationIds(ids, serviceActorFromApiAuth(auth))
  )
  if (!page) return refusal('not_found')
  return { target: summary(page.target), conversations: page.conversations }
}
export const incidentThreads = (auth: ApiAuthContext, id: string) => linked(auth, incident(id))
export const downtimeThreads = (auth: ApiAuthContext, id: string) => linked(auth, downtime(id))

type Plan = z.infer<typeof sharedReply>
async function plan(auth: ApiAuthContext, target: LinkTarget, { body }: Plan) {
  const result = await setPlannedReply({ target, body, by: author(auth) })
  if (!result.ok) return refusal(result.reason)
  return { planned: true }
}
export const planIncidentReply = (auth: ApiAuthContext, id: string, input: Plan) =>
  plan(auth, incident(id), input)
export const planDowntimeReply = (auth: ApiAuthContext, id: string, input: Plan) =>
  plan(auth, downtime(id), input)

async function retry(auth: ApiAuthContext, target: LinkTarget) {
  const result = await retryLinkedReplies(target, author(auth))
  if (!result.ok) return refusal(result.reason)
  return { queued: result.queued }
}
export const retryIncidentReplies = (auth: ApiAuthContext, id: string) => retry(auth, incident(id))
export const retryDowntimeReplies = (auth: ApiAuthContext, id: string) => retry(auth, downtime(id))
