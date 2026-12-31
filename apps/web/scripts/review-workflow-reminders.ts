/**
 * Resolve holds from older timers. Stop writers first.
 * See deploy/self-hosted/README.md. Only release a verified ordinary timer.
 */
import { fromUuid, generateId, normalizeToUuid, toUuid } from '@quackback/ids'
import postgres from 'postgres'

async function review(db: postgres.Sql, args: string[]) {
  const [action = 'list', key] = args
  if (!(
    (action === 'list' && !key) ||
    ((action === 'stop' || action === 'release-ordinary') && key && args.length === 2)
  )) {
    throw new Error('Use list, stop <hold> or release-ordinary <hold>.')
  }

  await db.begin(async (tx) => {
    if (action === 'list') await tx`SET TRANSACTION READ ONLY`
    await tx`SET LOCAL lock_timeout = '2s'`
    const rows = await tx`
      SELECT e.id AS hold, r.id, r.conversation_id, r.workflow_id, r.subject_principal_id,
        r.started_at, e.at AS held_at, w.status AS workflow_status, w.deleted_at,
        r.state='running' AS claimed, r.cursor #>> '{checkpoint,jobId}' AS timer_id,
        r.cursor->>'waitSeq' AS wait_seq, r.cursor->>'reminderHoldReason' AS reason
      FROM workflow_runs r
      JOIN workflow_run_events e ON e.run_id=r.id AND e.kind='reminder_review_required'
      JOIN conversations c ON c.id=r.conversation_id
      JOIN workflows w ON w.id=r.workflow_id
      WHERE r.state IN ('waiting','running') AND r.cursor->>'reminderReview' IN ('held','verify_trigger')
        AND r.cursor->>'reminderHoldReason' IS NOT NULL
        AND coalesce(r.cursor->>'waitKind','timer')='timer'
        ${key ? tx`AND e.id=${normalizeToUuid(key, 'workflow_run_event')} FOR UPDATE OF c,r,w` : tx``}`
    if (action === 'list') {
      for (const row of rows) {
        process.stdout.write(
          JSON.stringify({
            hold: fromUuid('workflow_run_event', row.hold),
            run: fromUuid('workflow_run', row.id),
            conversation: fromUuid('conversation', row.conversation_id),
            workflow: fromUuid('workflow', row.workflow_id),
            startedAt: row.started_at,
            heldAt: row.held_at,
            claimed: row.claimed,
            reason: row.reason,
          }) + '\n'
        )
      }
      return
    }
    const [held] = rows
    if (!held || rows.length !== 1) throw new Error('No such held reminder.')
    if (action === 'stop') {
      await tx`UPDATE workflow_runs SET state='interrupted', ended_at=now(), cursor=cursor-'reminderReview'-'reminderHoldReason'-'checkpoint'
        WHERE id=${held.id}`
    } else {
      if (held.reason !== 'unknown_trigger') throw new Error('Cannot release this timer.')
      if (held.workflow_status !== 'live' || held.deleted_at) {
        throw new Error('The workflow is no longer live.')
      }
      await tx`UPDATE workflow_runs SET cursor=(cursor-'reminderHoldReason') || '{"reminderReview":"unnecessary"}'::jsonb
        WHERE id=${held.id}`
      if (held.claimed) {
        // The sweep can re-arm a parked wait, but a running plan belongs
        // to one exact job. Return the attempt that placed it on hold.
        // Its next claim must still be a retry to resume the saved plan.
        const job = await tx`UPDATE job_queue SET status='pending', run_at=now(), updated_at=now(),
            attempts=attempts-1, finished_at=NULL, last_error=NULL, locked_by=NULL,
            locked_until=NULL, lease_token=NULL
          WHERE id=${held.timer_id}::bigint AND queue='workflow-wait'
            AND payload->>'runId'=${fromUuid('workflow_run', held.id)}
            AND payload->>'waitSeq' IS NOT DISTINCT FROM ${held.wait_seq}::text
            AND status='succeeded' AND attempts BETWEEN 2 AND max_attempts`
        if (job.count !== 1) {
          throw new Error('Cannot recover the original timer. Leave it on hold or stop the run.')
        }
      }
    }
    await tx`INSERT INTO workflow_run_events (id,run_id,workflow_id,subject_principal_id,kind)
      VALUES (${toUuid(generateId('workflow_run_event'))},${held.id},${held.workflow_id},
        ${held.subject_principal_id},${action === 'stop' ? 'reminder_stopped' : 'ordinary_timer_released'})`
  })
}

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL for the workspace to review.')
const db = postgres(process.env.DATABASE_URL, { max: 1 })
try {
  await review(db, process.argv.slice(2))
} finally {
  await db.end()
}
