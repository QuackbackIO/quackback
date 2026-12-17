import { createHash } from 'node:crypto'
import type { PostId, PostCommentId, PrincipalId } from '@quackback/ids'
import type { Transaction } from '@/lib/server/db'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'

export interface FeedbackReceipt<Id extends string> {
  savedId?: Id
  remember?: (tx: Transaction, id: Id) => Promise<void>
}

type FeedbackIds = { post: PostId; comment: PostCommentId }

/**
 * A draft gets one attempt ID until it succeeds or is discarded. Bind it to
 * the author and the validated submission as well, so an edit after failure
 * is a different write. The receipt holds the digest and row ID, never the submission.
 *
 * The service checks the caller's access on fresh writes and retries alike.
 * It records the ID in the row's transaction. A competing insert that loses
 * the receipt race must roll back, including counters and attachment claims,
 * before we look up the winning row. It never reaches event dispatch.
 */
export async function withFeedbackReceipt<K extends keyof FeedbackIds, Result>(
  kind: K,
  author: PrincipalId,
  input: { attemptId?: string },
  run: (receipt?: FeedbackReceipt<FeedbackIds[K]>) => Promise<Result>
): Promise<Result> {
  if (!input.attemptId) return run()
  const digest = createHash('sha256')
    .update(JSON.stringify([author, input]))
    .digest('hex')
  const key = 'feedback:' + kind + ':' + digest
  const savedId = await kvGet<FeedbackIds[K]>(key)
  if (savedId) return run({ savedId })

  // Two overlapping requests can both miss the read. Claim the attempt in
  // the row's transaction, so the loser waits for the winner and rolls back.
  let recorded: FeedbackIds[K] | undefined
  const duplicate = new Error('Feedback already saved')
  try {
    return await run({
      async remember(tx, id) {
        if (!(await kvSetNx(key, id, 24 * 60 * 60, { executor: tx }))) throw duplicate
        recorded = id
      },
    })
  } catch (err) {
    // A competitor can also commit after the read above but before we check
    // files or limits, and its attachment is then already taken. Recheck the
    // receipt on any failed write, preserving the original refusal if absent.
    const winner = await kvGet<FeedbackIds[K]>(key).catch(() => null)
    // A failure after our own commit (for example, subscribing the author)
    // must still reach the caller. A later retry can read that saved row.
    if (!winner || winner === recorded) throw err
    return run({ savedId: winner })
  }
}
