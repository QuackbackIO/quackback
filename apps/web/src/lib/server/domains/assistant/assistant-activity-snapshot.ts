import type { ConversationId } from '@quackback/ids'
import { getAssistantPrincipal } from './assistant.principal'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { mayPreview, type TurnAudience } from './assistant.turn-state'
import { cacheGet } from '@/lib/server/cache'
import { db, sql } from '@/lib/server/db'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import type { ConversationStreamEvent } from '@/lib/shared/conversation/types'

/** Bound the lifetime of activity left behind by a stopped process. */
export const ASSISTANT_ACTIVITY_SNAPSHOT_TTL_SECONDS = 30

type Activity = Extract<ConversationStreamEvent, { kind: 'assistant_activity' }>
type Owner = TurnAudience & { requestId: string; startedAt: string }
type Snapshot = Owner & { event: Activity }

function activitySnapshotKey(conversationId: ConversationId): string {
  // Older readers forward the entire value. They must not read the wrapper.
  return `assistant:activity:v2:${conversationId}`
}

/** A reconnect can miss the first live frame. Remember only the latest
 * activity status. Order requests by their database start, not when a
 * possibly delayed write reaches the cache. On conflict, Postgres checks
 * the current row even if this statement waited for another writer. */
export async function writeActivitySnapshot(
  conversationId: ConversationId,
  event: Activity,
  owner: Owner
): Promise<void> {
  const snapshot: Snapshot = { ...owner, event }
  await db.execute(sql`
    INSERT INTO kv_store (workspace_key,key,value,expires_at)
    VALUES (${currentWorkspaceNamespace()}, ${activitySnapshotKey(conversationId)},
      ${JSON.stringify(snapshot)}::jsonb,
      statement_timestamp() + make_interval(secs => ${ASSISTANT_ACTIVITY_SNAPSHOT_TTL_SECONDS}))
    ON CONFLICT (workspace_key,key) DO UPDATE
    SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
    WHERE kv_store.expires_at <= statement_timestamp()
       OR kv_store.value->>'requestId' = EXCLUDED.value->>'requestId'
       OR (kv_store.value->>'startedAt')::bigint < (EXCLUDED.value->>'startedAt')::bigint
  `)
}

/** An older request can finish after the next one starts. Even identical
 * "Thinking" frames belong to different requests. */
export async function clearActivitySnapshot(
  conversationId: ConversationId,
  requestId: string
): Promise<void> {
  await db.execute(sql`
    DELETE FROM kv_store
    WHERE workspace_key = ${currentWorkspaceNamespace()}
      AND key = ${activitySnapshotKey(conversationId)}
      AND value->>'requestId' = ${requestId}
  `)
}

/** Never put ownership details on the conversation stream. */
export async function readActivitySnapshot(
  conversationId: ConversationId
): Promise<Activity | null> {
  const key = activitySnapshotKey(conversationId)
  const snapshot = await cacheGet<Snapshot>(key)
  // Entries from a rolling upgrade might lack the takeover checkpoint.
  if (!snapshot || !Array.isArray(snapshot.team) || !Number.isInteger(snapshot.handoffs))
    return null
  const allowed = mayPreview(conversationId, (await getAssistantPrincipal())?.id ?? null, snapshot)
  // Recheck ownership and expiry together with the transcript. The turn
  // may have ended (or been replaced) during the identity lookup.
  const result = await db.execute(sql`
    select value->'event' as event from kv_store
    where workspace_key=${currentWorkspaceNamespace()} and key=${key}
      and value->>'requestId'=${snapshot.requestId}
      and expires_at>statement_timestamp() and ${allowed}
  `)
  return getExecuteRows<{ event: Activity }>(result)[0]?.event ?? null
}
