/**
 * The customer side of a relayed message: an integration holding
 * `conversation.send_on_behalf` passes on what a customer wrote somewhere else.
 *
 * The message is written by the customer's own send path, as the customer. The
 * caller never names the author: it is the conversation's visitor or the
 * ticket's requester, resolved from the stored row. The policy that keeps
 * service principals from posting as a visitor is untouched; this builds the
 * customer's actor instead, after the key has passed its own gates, the same
 * way inbound email does for a sender it has matched.
 */
import { db, eq, and, inArray, isNull, files, principal, user } from '@/lib/server/db'
import type { ConversationStatus } from '@/lib/server/db'
import { isValidTypeId, type ApiKeyId, type FileId, type PrincipalId } from '@quackback/ids'
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { isBlockedExtension, savedExtension } from '@/lib/shared/files/file-types'
import { isRefusedContentType } from '@/lib/server/content/file-sniff'
import { DELETED_USER_PRINCIPAL_ID } from '@/lib/server/domains/principals/deleted-user-principal'
import type { Actor } from '@/lib/server/policy/types'
import type { ConversationMessageMetadata } from '@/lib/shared/db-types'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import type { ConversationAuthorInput } from './conversation.types'

/** The API key that passed the message on. */
export interface MessageRelay {
  apiKeyId: ApiKeyId
  principalId: PrincipalId
}

export interface RelayedCustomer {
  author: ConversationAuthorInput
  actor: Actor
}

export function relayMetadata(relay: MessageRelay): ConversationMessageMetadata {
  return { source: 'api', relayedBy: { ...relay } }
}

/**
 * The customer to write as, or a refusal: only an end user who could still send
 * the message themselves. Teammates, service principals, the placeholder that
 * holds removed people's content and blocked people are refused, and the
 * customer's own send rate applies.
 */
export async function loadRelayedCustomer(principalId: PrincipalId): Promise<RelayedCustomer> {
  const [row] = await db
    .select({
      role: principal.role,
      type: principal.type,
      blockedAt: principal.blockedAt,
      displayName: principal.displayName,
      avatarUrl: principal.avatarUrl,
      name: user.name,
      email: user.email,
    })
    .from(principal)
    .leftJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
    .limit(1)
  if (
    !row ||
    principalId === DELETED_USER_PRINCIPAL_ID ||
    row.role !== 'user' ||
    (row.type !== 'user' && row.type !== 'anonymous')
  ) {
    throw new ConflictError('NOT_A_CUSTOMER', 'No customer can send this message')
  }
  if (row.blockedAt) {
    throw new ForbiddenError('BLOCKED', 'This customer is blocked from sending messages')
  }
  const { assertConversationSendRate } = await import('./conversation.ratelimit')
  await assertConversationSendRate(principalId)
  return {
    author: {
      principalId,
      displayName: row.name ?? row.displayName,
      avatarUrl: row.avatarUrl,
      email: row.email,
    },
    actor: { principalId, role: 'user', principalType: row.type, segmentIds: new Set() },
  }
}

/** The "prevent replies to closed conversations" setting binds relayed messages too. */
export async function assertCustomerMayReply(status: ConversationStatus): Promise<void> {
  if (status !== 'closed') return
  const { getMessengerConfig } = await import('@/lib/server/domains/settings/settings.widget')
  if ((await getMessengerConfig()).preventRepliesWhenClosed) {
    throw new ConflictError('CONVERSATION_CLOSED', 'This conversation has been closed')
  }
}

/**
 * Hand the files an integration uploaded for this message to the customer, so
 * the customer send path accepts them. Only unsent files uploaded by this key
 * (or already the customer's) qualify, and a type a customer may not send is
 * refused.
 */
export async function claimRelayedAttachments(
  attachments: ConversationAttachment[] | undefined,
  customerId: PrincipalId,
  relay: MessageRelay
): Promise<ConversationAttachment[] | undefined> {
  if (!attachments || attachments.length === 0) return undefined
  const invalid = () => new ValidationError('VALIDATION_ERROR', 'Invalid attachment')
  const ids = [...new Set(attachments.map((a) => a.fileId))]
  if (!ids.every((id): id is string => !!id && isValidTypeId(id, 'file'))) throw invalid()
  const rows = await db
    .select()
    .from(files)
    .where(inArray(files.id, ids as FileId[]))
  if (rows.length !== ids.length) throw invalid()
  for (const row of rows) {
    const theirs = row.uploadedById === customerId
    const uploadedForThem =
      row.uploadedById === relay.principalId && !row.attachedAt && !row.postId && !row.commentId
    if (!theirs && !uploadedForThem) throw invalid()
    if (
      isBlockedExtension(row.name) ||
      isRefusedContentType(row.contentType) ||
      // A "#!" script is stored as code and runs from a name with no extension.
      (row.family === 'code' && savedExtension(row.name) === '')
    ) {
      throw new ValidationError('VALIDATION_ERROR', "This file type can't be sent")
    }
  }
  await db
    .update(files)
    .set({ uploadedById: customerId })
    .where(
      and(
        inArray(files.id, ids as FileId[]),
        eq(files.uploadedById, relay.principalId),
        isNull(files.attachedAt)
      )
    )
  return attachments
}
