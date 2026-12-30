/**
 * Offline cutover only. Before timer claims and Pause were committed
 * together, accepting and refusing a timer could leave identical plans.
 * See deploy/self-hosted/README.md. Never infer permission from the plan.
 */
import postgres from 'postgres'
import { fromUuid } from '@quackback/ids'

// A finite instant still works with queue readers that decode JS Dates.
const heldUntil = '9999-01-01T00:00:00Z'

async function review(db: postgres.Sql, args: string[]) {
  const [action = 'list', key, cutoff, ...extra] = args
  const before = cutoff ? Date.parse(cutoff) : NaN
  if (
    extra.length ||
    !(
      (action === 'list' && !key) ||
      (action === 'hold' && key && cutoff?.endsWith('Z') && before <= Date.now()) ||
      ((action === 'release' || action === 'stop') && key && !cutoff)
    )
  ) {
    throw new Error(
      'Use list, hold <claim token> <cutover UTC>, release <job ID> or stop <job ID>.'
    )
  }

  await db.begin(async (tx) => {
    if (action === 'list') await tx`SET TRANSACTION READ ONLY`
    await tx`SET LOCAL lock_timeout = '2s'`
    const resolving = action === 'stop' || action === 'release'
    // List and stop held jobs even if a reply has since interrupted the
    // run and cleared its checkpoint. Never release such a job.
    if (action !== 'hold') {
      const held = await tx`
        SELECT job_id, payload->>'runId' AS run FROM job_queue
        WHERE queue='workflow-wait' AND status='pending' AND run_at=${heldUntil}::timestamptz
          ${resolving ? tx`AND job_id=${key!} FOR UPDATE` : tx``}`
      if (resolving && held.length !== 1) throw new Error('No such held timer.')
      if (action === 'stop') {
        // As for an exhausted retry, the normal stale-run sweep will settle
        // a still-running claim. A reply may already have settled it.
        await tx`UPDATE job_queue SET status='failed', finished_at=now(), updated_at=now(),
          last_error='Unverified timer stopped during upgrade' WHERE job_id=${key!}`
        return
      }
      if (action === 'list') console.log(JSON.stringify({ held }))
    }

    const candidates = await tx`
      SELECT r.id, r.cursor #>> '{checkpoint,token}' AS token,
        r.cursor->>'resumedAt' AS claimed_at, j.job_id, j.payload->>'runId' AS target,
        j.locked_until, j.locked_until > now() AS leased, j.run_at = ${heldUntil}::timestamptz AS held,
        w.id AS workflow_id, w.updated_at AS workflow_updated_at,
        w.status AS workflow, c.id AS chat, c.status,
        greatest(c.last_message_at, c.updated_at) > (r.cursor->>'resumedAt')::timestamptz AS changed
      FROM workflow_runs r JOIN job_queue j ON j.id = (r.cursor #>> '{checkpoint,jobId}')::bigint
      JOIN workflows w ON w.id=r.workflow_id JOIN conversations c ON c.id=r.conversation_id
      WHERE r.state='running' AND r.cursor ? 'resumedAt'
        AND coalesce(r.cursor->>'waitKind','timer')='timer'
        AND r.cursor #>> '{checkpoint,next}'='0'
        AND r.cursor #>> '{checkpoint,inFlight}' IS NULL
        AND (r.cursor #>> '{checkpoint,effectsStarted}') IS DISTINCT FROM 'true'
        AND j.queue='workflow-wait' AND j.status IN ('running','pending')
        AND j.attempts < j.max_attempts
        AND j.payload->>'waitSeq' IS NOT DISTINCT FROM r.cursor->>'waitSeq'
        ${
          action === 'hold'
            ? tx`AND r.cursor #>> '{checkpoint,token}'=${key!}
          AND (r.cursor->>'resumedAt')::timestamptz < ${new Date(before)}`
            : tx``
        }
        ${resolving ? tx`AND j.job_id=${key!}` : tx``}
        ${action === 'list' ? tx`` : tx`FOR UPDATE OF r,j,w,c`}`
    if (action === 'list') {
      for (const {
        id,
        chat,
        workflow_id,
        workflow_updated_at,
        target: _target,
        ...facts
      } of candidates) {
        console.log(
          JSON.stringify({
            ...facts,
            run: fromUuid('workflow_run', id),
            workflowId: fromUuid('workflow', workflow_id),
            workflowUpdatedAt: workflow_updated_at,
            conversation: fromUuid('conversation', chat),
          })
        )
      }
      return
    }

    const [row] = candidates
    if (candidates.length !== 1 || row.target !== fromUuid('workflow_run', row.id)) {
      throw new Error('No current timer claim matches. Check the inventory again.')
    }
    if (row.leased) throw new Error('Active lease. Stop workers and wait for expiry.')
    if (action === 'release') {
      if (!row.held || row.workflow !== 'live' || row.status !== 'open' || row.changed) {
        throw new Error(
          'The workflow or chat is no longer eligible. Review before stopping the job.'
        )
      }
      await tx`UPDATE job_queue SET run_at=now(), updated_at=now() WHERE job_id=${row.job_id}`
    } else if (!row.held) {
      // Fence the expired worker. Keep the original job, retry budget,
      // checkpoint and dedupe key. The sweep respects pending jobs.
      await tx`UPDATE job_queue SET status='pending', lease_token=NULL, locked_until=NULL,
        locked_by=NULL, updated_at=now(), run_at=${heldUntil}::timestamptz WHERE job_id=${row.job_id}`
    }
  })
}

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL for the workspace to review.')
const db = postgres(process.env.DATABASE_URL, { max: 1 })
try {
  await review(db, process.argv.slice(2))
} finally {
  await db.end()
}
