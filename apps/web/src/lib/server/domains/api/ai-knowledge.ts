/**
 * Quackback AI knowledge over the REST API and MCP: the authorization rule
 * both apply, and the shapes they answer with.
 *
 * The rule is the one the settings page applies (`aiPermissionsForItemChange`
 * in lib/shared/ai-permissions.ts): you need the AI permission of every
 * assistant an item is on now and every assistant you put it on, plus some AI
 * permission. A credential holds a permission when its authority grants it
 * AND it holds the scope that permission maps to (`write:feedback` for both
 * AI permissions), so a key without the customer AI permission can never put
 * anything in front of customers, or change anything that is.
 *
 * The check runs twice for every change to an existing item: once before any
 * work, and again in the service's `authorize` callback, under the row lock.
 */
import {
  AI_ANY_PERMISSIONS,
  aiPermissionsForItemChange,
  defaultAvailabilityFor,
  holdsAnyAiPermission,
} from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import {
  KNOWLEDGE_DOCUMENT_FAILURE_MESSAGES,
  type KnowledgeDocumentFailureReason,
} from '@/lib/shared/assistant/knowledge-documents'
import { permissionsWithinScopes, scopeForPermission } from '@/lib/shared/api-key-scopes'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import type { PermissionKey } from '@/lib/shared/permissions'
import { isValidTypeId } from '@quackback/ids'
import {
  ConflictError,
  DomainException,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@/lib/shared/errors'
import type { AssistantDocumentListItem } from '@/lib/server/domains/assistant/document-list'
import type { AssistantSnippetWithAvailability } from '@/lib/server/domains/assistant/snippet.service'

/** The permissions a credential holds within its scopes (null scopes: a legacy key, every scope). */
export function aiCredentialPermissions(
  permissions: ReadonlySet<PermissionKey>,
  scopes: readonly ApiKeyScope[] | null | undefined
): ReadonlySet<PermissionKey> {
  if (scopes == null) return permissions
  return permissionsWithinScopes(permissions, new Set(scopes))
}

function refusal(permission: PermissionKey): ForbiddenError {
  const scope = scopeForPermission(permission)
  return new ForbiddenError(
    'FORBIDDEN',
    `Requires the '${permission}' permission, with the '${scope}' scope`
  ).requiring({ permission, scope })
}

/**
 * Throw unless `held` may move an item from `current` (null: a new item) to
 * `next` (null: availability left as it is, or the item deleted).
 */
export function assertCredentialCanChangeAiItem(
  held: ReadonlySet<PermissionKey>,
  current: AssistantAvailability | null,
  next: AssistantAvailability | null
): void {
  if (!holdsAnyAiPermission(held)) {
    const scope = scopeForPermission(AI_ANY_PERMISSIONS[0])
    throw new ForbiddenError(
      'FORBIDDEN',
      `Requires the ${AI_ANY_PERMISSIONS.map((p) => `'${p}'`).join(' or ')} permission, with the '${scope}' scope`
    ).requiring({ scope })
  }
  const missing = aiPermissionsForItemChange(current, next).find((p) => !held.has(p))
  if (missing) throw refusal(missing)
}

/** The availability a new item gets: what was asked for, else every assistant the credential manages. */
export function availabilityForNewItem(
  held: ReadonlySet<PermissionKey>,
  requested: AssistantAvailability | undefined
): AssistantAvailability {
  return requested ?? defaultAvailabilityFor(held)
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface KnowledgeDocumentView {
  id: string
  title: string
  fileName: string
  mimeType: string
  status: AssistantDocumentListItem['status']
  failureReason: KnowledgeDocumentFailureReason | null
  failureMessage: string | null
  byteSize: number | null
  pageCount: number | null
  availability: AssistantAvailability
  /** A replacement file being read; the current file answers meanwhile. */
  replacementFileName: string | null
  /** Why the last replacement file could not be read; the current file still answers. */
  replacementFailure: { reason: KnowledgeDocumentFailureReason; message: string } | null
  uploadedBy: { id: string; name: string | null } | null
  createdAt: string
  updatedAt: string
}

export function knowledgeDocumentView(doc: AssistantDocumentListItem): KnowledgeDocumentView {
  return {
    id: doc.id,
    title: doc.title,
    fileName: doc.fileName,
    mimeType: doc.mimeType,
    status: doc.status,
    failureReason: doc.failureReason,
    failureMessage: doc.failureReason
      ? KNOWLEDGE_DOCUMENT_FAILURE_MESSAGES[doc.failureReason]
      : null,
    byteSize: doc.byteSize,
    pageCount: doc.pageCount,
    availability: { agent: doc.availability.agent, copilot: doc.availability.copilot },
    replacementFileName: doc.replacementFileName,
    replacementFailure: doc.replacementFailure
      ? {
          reason: doc.replacementFailure,
          message: KNOWLEDGE_DOCUMENT_FAILURE_MESSAGES[doc.replacementFailure],
        }
      : null,
    uploadedBy: doc.uploadedBy ? { id: doc.uploadedBy.id, name: doc.uploadedBy.name } : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  }
}

export interface KnowledgeSnippetView {
  id: string
  title: string
  content: string
  enabled: boolean
  availability: AssistantAvailability
  createdAt: string
  updatedAt: string
}

/** A snippet without its embedding or legacy audience column. */
export function knowledgeSnippetView(
  snippet: AssistantSnippetWithAvailability
): KnowledgeSnippetView {
  return {
    id: snippet.id,
    title: snippet.title,
    content: snippet.content,
    enabled: snippet.enabled,
    availability: { agent: snippet.availability.agent, copilot: snippet.availability.copilot },
    createdAt: snippet.createdAt.toISOString(),
    updatedAt: snippet.updatedAt.toISOString(),
  }
}

/**
 * One page of an in-memory list, newest first: the items after `cursor`
 * (the id of the last item on the previous page). A cursor of another type,
 * or one that names no item (deleted since), is refused rather than quietly
 * restarting from the first page.
 */
export function pageOf<T extends { id: string }>(
  items: readonly T[],
  cursor: string | undefined,
  limit: number,
  prefix: 'assistant_document' | 'assistant_snippet'
): { items: T[]; cursor: string | null; hasMore: boolean; total: number } {
  let after = 0
  if (cursor) {
    const index = isValidTypeId(cursor, prefix) ? items.findIndex((item) => item.id === cursor) : -1
    if (index < 0) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Invalid cursor: it names no item. List again from the first page.'
      )
    }
    after = index + 1
  }
  const page = items.slice(after, after + limit)
  const hasMore = after + limit < items.length
  return {
    items: page,
    cursor: hasMore && page.length > 0 ? page[page.length - 1].id : null,
    hasMore,
    total: items.length,
  }
}

/**
 * A document service refusal (`DocumentIngestError`: a status, no code) as
 * the domain error the REST and MCP error paths classify: not found, refused,
 * a conflict, or a bad request. Anything else is returned as it is.
 */
export function asKnowledgeDomainError(err: unknown): unknown {
  if (!(err instanceof Error) || err instanceof DomainException) return err
  const status = (err as { statusCode?: unknown }).statusCode
  if (typeof status !== 'number') return err
  if (status === 404) return new NotFoundError('NOT_FOUND', err.message)
  if (status === 403) return new ForbiddenError('FORBIDDEN', err.message)
  if (status === 409) return new ConflictError('CONFLICT', err.message)
  if (status >= 400 && status < 500) return new ValidationError('VALIDATION_ERROR', err.message)
  return err
}
