/**
 * Reporter snapshot: a person's user attributes copied onto a conversation or
 * a widget post when it is created, so staff later see where the person was
 * at that moment, not where they are now (user attributes keep only the
 * latest value).
 *
 * Which keys: a user attribute (Settings → People) is snapshotted when a
 * conversation attribute (Settings → Conversation data) with the same key
 * exists and is not archived. With no such pair nothing is copied, so the
 * feature is off until a workspace defines matching keys.
 *
 * Written once at creation, never refreshed, never backfilled.
 */
import {
  db,
  eq,
  isNull,
  posts,
  principal,
  user,
  userAttributeDefinitions,
  conversationAttributeDefinitions,
  type ConversationAttributeOption,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import type { PostId, PrincipalId } from '@quackback/ids'
import { parseUserAttributes } from '@/lib/server/domains/users/user.attributes'
import type { ConversationAttributeEnvelope } from '@/lib/shared/conversation/attribute-values'
import type { JsonValue } from '@/lib/shared/json'
import { validateAttributeValue } from '@/lib/server/domains/conversation-attributes/set-attribute.service'

type Executor = Database | Transaction

/** A conversation attribute definition as the snapshot needs it. */
export interface SnapshotTarget {
  key: string
  fieldType: string
  options: ConversationAttributeOption[] | null
}

/** The keys a snapshot may carry: user attribute keys that have a live conversation attribute. */
export async function loadSnapshotTargets(executor: Executor = db): Promise<SnapshotTarget[]> {
  const rows = await executor
    .select({
      key: conversationAttributeDefinitions.key,
      fieldType: conversationAttributeDefinitions.fieldType,
      options: conversationAttributeDefinitions.options,
    })
    .from(conversationAttributeDefinitions)
    .innerJoin(
      userAttributeDefinitions,
      eq(userAttributeDefinitions.key, conversationAttributeDefinitions.key)
    )
    .where(isNull(conversationAttributeDefinitions.archivedAt))
  return rows as SnapshotTarget[]
}

/** The raw user.metadata of the user behind a principal (null for none). */
export async function loadPrincipalMetadata(
  principalId: PrincipalId,
  executor: Executor = db
): Promise<string | null> {
  const [row] = await executor
    .select({ metadata: user.metadata })
    .from(principal)
    .innerJoin(user, eq(principal.userId, user.id))
    .where(eq(principal.id, principalId))
    .limit(1)
  return row?.metadata ?? null
}

/** A user attribute value in the shape a conversation attribute of this type accepts. */
function toAttributeInput(target: SnapshotTarget, value: unknown): unknown {
  switch (target.fieldType) {
    case 'text':
      return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
    case 'number':
      return typeof value === 'number' ? value : Number(value)
    case 'checkbox':
      return value === true || value === 'true'
        ? true
        : value === false || value === 'false'
          ? false
          : value
    default:
      return value
  }
}

/**
 * The `custom_attributes` entries to write on a new conversation: one
 * `{ v, src: 'workflow', at }` envelope per target key the person has a valid
 * value for. Pure.
 */
export function conversationSnapshotAttributes(
  metadata: string | null,
  targets: readonly SnapshotTarget[],
  at: Date = new Date()
): Record<string, JsonValue> {
  const values = parseUserAttributes(metadata)
  const out: Record<string, JsonValue> = {}
  for (const target of targets) {
    if (!Object.prototype.hasOwnProperty.call(values, target.key)) continue
    let normalized: unknown
    try {
      normalized = validateAttributeValue(target, toAttributeInput(target, values[target.key]))
    } catch {
      continue // a value the conversation attribute cannot hold is skipped, not an error
    }
    if (normalized === null) continue
    out[target.key] = {
      v: normalized,
      src: 'workflow',
      at: at.toISOString(),
    } satisfies ConversationAttributeEnvelope as unknown as JsonValue
  }
  return out
}

/**
 * Widget post metadata with the snapshot applied: every target key the
 * client sent is dropped (it cannot be forged), then the person's own values
 * are added as strings. Pure.
 */
export function postSnapshotMetadata(
  clientMetadata: Record<string, string> | undefined,
  metadata: string | null,
  targets: readonly SnapshotTarget[]
): Record<string, string> | undefined {
  if (targets.length === 0) return clientMetadata
  const keys = new Set(targets.map((t) => t.key))
  const values = parseUserAttributes(metadata)
  const snapshot: Record<string, string> = {}
  for (const key of keys) {
    const value = values[key]
    if (value === null || value === undefined || value === '') continue
    snapshot[key] = typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
  const rest: Record<string, string> = {}
  for (const [key, value] of Object.entries(clientMetadata ?? {})) {
    if (!keys.has(key)) rest[key] = value
  }
  const merged = { ...snapshot, ...rest }
  return Object.keys(merged).length > 0 || clientMetadata ? merged : undefined
}

/**
 * The snapshot keys of a post's widget metadata, for team views. Only keys
 * that are snapshot targets now are returned (other widget metadata is
 * client-supplied and is not shown as the author's context). Pure.
 */
export function pickPostSnapshot(
  widgetMetadata: Record<string, string> | null | undefined,
  targets: readonly SnapshotTarget[]
): Record<string, string> | null {
  if (!widgetMetadata) return null
  const out: Record<string, string> = {}
  for (const t of targets) {
    const value = widgetMetadata[t.key]
    if (typeof value === 'string' && value !== '') out[t.key] = value
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * Filter a post's already-loaded `widgetMetadata` to live snapshot target keys.
 * Skips the target-definition query when the post carries no widget metadata,
 * so opening ordinary posts adds zero database queries.
 */
export async function resolvePostSnapshot(
  widgetMetadata: Record<string, string> | null | undefined,
  executor: Executor = db
): Promise<Record<string, string> | null> {
  if (!widgetMetadata || Object.keys(widgetMetadata).length === 0) return null
  const targets = await loadSnapshotTargets(executor)
  if (targets.length === 0) return null
  return pickPostSnapshot(widgetMetadata, targets)
}

/** A post's reporter snapshot (team views only; null when there is none). */
export async function loadPostSnapshot(
  postId: PostId,
  executor: Executor = db
): Promise<Record<string, string> | null> {
  const [row] = await executor
    .select({ widgetMetadata: posts.widgetMetadata })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1)
  return resolvePostSnapshot(row?.widgetMetadata, executor)
}

/** Load and build a new conversation's snapshot attributes (empty when nothing applies). */
export async function loadConversationSnapshot(
  principalId: PrincipalId,
  executor: Executor = db
): Promise<Record<string, JsonValue>> {
  const targets = await loadSnapshotTargets(executor)
  if (targets.length === 0) return {}
  return conversationSnapshotAttributes(await loadPrincipalMetadata(principalId, executor), targets)
}
