/**
 * Server-side gate for anything with per-assistant availability (knowledge
 * documents, web pages, snippets, guidance rules). One rule, stated in
 * `aiPermissionsForItemChange` (lib/shared/ai-permissions.ts): you need the
 * AI permission of every assistant the item is on now and every assistant
 * you put it on.
 */
import { assertAnyPermission, assertPermission, type AuthContext } from './auth-helpers'
import {
  AI_ANY_PERMISSIONS,
  aiPermissionsForItemChange,
  defaultAvailabilityFor,
} from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import type { AssistantDocumentId } from '@quackback/ids'

type Auth = Pick<AuthContext, 'permissions' | 'principal' | 'scope'>

/** Throw unless the caller may move an item from `current` (null: new) to `next` (null: unchanged/deleted). */
export function assertCanChangeAiItem(
  auth: Auth,
  current: AssistantAvailability | null,
  next: AssistantAvailability | null
): void {
  assertAnyPermission(auth, AI_ANY_PERMISSIONS)
  for (const key of aiPermissionsForItemChange(current, next)) assertPermission(auth, key)
}

/** The availability a new item gets: what the caller asked for, else every assistant they manage. */
export function requestedAvailability(
  auth: Auth,
  requested: AssistantAvailability | undefined
): AssistantAvailability {
  return requested ?? defaultAvailabilityFor(new Set(auth.permissions))
}

/**
 * Check an upload before any byte moves, and return the availability a new
 * document gets. A new document is checked against the availability asked
 * for; Replace file against the document's own (and again under the row
 * lock when the file is staged).
 */
export async function authorizeDocumentUpload(
  ctx: Auth,
  replaceId: AssistantDocumentId | undefined,
  requested: AssistantAvailability | undefined
): Promise<AssistantAvailability> {
  const availability = requestedAvailability(ctx, requested)
  if (!replaceId) {
    assertCanChangeAiItem(ctx, null, availability)
    return availability
  }
  const { getAssistantDocumentAvailability } =
    await import('@/lib/server/domains/assistant/document-availability')
  assertCanChangeAiItem(ctx, await getAssistantDocumentAvailability(replaceId), null)
  return availability
}
