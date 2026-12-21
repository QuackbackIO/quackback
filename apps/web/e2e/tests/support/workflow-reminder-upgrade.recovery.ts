import type { APIRequestContext, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { toUuid, type ConversationId } from '@quackback/ids'
import {
  attrChain,
  markerChain,
  fireWaitJobsNow,
  waitForRun,
  runEventKinds,
  waitJobsOf,
  messagesOf,
  doc,
  conversationRow,
  runsFor,
  setScopeAttribute,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type RunRow,
  type WorkflowSpec,
} from '../../support/automation'
import { crashAtClaim } from '../../support/timer-claim'
import { supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { supportEnv } from '../../support/env'
import { adminWrite } from '../../support/widget-portal'
import { RecoveryApp } from '../../support/recovery-app'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { fnOk } from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

const key = 'e2e_old_reminder'
function rule(marker: string, who: 'customer' | 'teammate', minutes: number): WorkflowSpec {
  return {
    name: marker,
    class: 'background',
    triggerType: `conversation.${who}_unresponsive`,
    triggerSettings: { inactivityMinutes: minutes },
    live: true,
    graph: attrChain(key, marker, [
      { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
    ]),
  }
}

function previousReminderWorker(claimed = false) {
  const previousWebRoot = claimed
    ? process.env.E2E_TIMER_CHECKPOINT_WEB
    : process.env.E2E_REMINDER_LEGACY_WEB
  if (previousWebRoot) {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: previousWebRoot,
      encoding: 'utf8',
    }).trim()
    expect([
      ...(claimed ? [] : ['ab5db47b844291ba7eb647041dc8fbdee107e4bf']),
      'a18e659096d6151a3be16cc838f99aa8d57a1cba',
    ]).toContain(revision)
    test.info().annotations.push({ type: 'upgrade', description: revision })
  }
  if (!previousWebRoot)
    test
      .info()
      .annotations.push({ type: 'fixture', description: 'current worker with count removed' })
  return previousWebRoot
}

function reviewReminder(...args: string[]) {
  return execFileSync('bun', ['--no-env-file', 'scripts/review-workflow-reminders.ts', ...args], {
    env: { PATH: process.env.PATH, DATABASE_URL: supportEnv().databaseUrl },
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim()
}

function heldReminder(chat: string) {
  const matches = reviewReminder('list')
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((item) => item.conversation === chat)
  expect(matches).toHaveLength(1)
  return matches[0]
}

for (const history of ['current', 'pruned', 'claimed and pruned'] as const) {
  test(`an ordinary timer survives an upgrade with ${history} history`, async ({
    page,
    request,
    marker,
  }) => {
    const claimed = history === 'claimed and pruned'
    const previousWebRoot = previousReminderWorker(claimed)
    await app.start(request, { previousWebRoot })
    const workflow: WorkflowSpec = {
      name: marker,
      class: 'background',
      triggerType: 'message.created',
      graph: markerChain(marker, [
        { id: 'timer', type: 'wait', seconds: 3600 },
        { id: 'next', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ]),
      live: true,
    }
    await withWorkflows([workflow], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await waitForRun(chat, id, 'waiting')
      await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
      const sql = supportDb()
      if (claimed) {
        const [timer] = await waitJobsOf(run.id)
        await crashAtClaim(app, run.id, id, timer.dedupe_key, null)
        await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
          WHERE dedupe_key=${timer.dedupe_key} AND status='running'`
      } else await app.crash()
      if (previousWebRoot) expect(run.cursor).not.toHaveProperty('reminderReview')
      else await sql`UPDATE workflow_runs SET cursor=cursor-'reminderReview' WHERE id=${run.id}`
      if (history !== 'current') {
        await sql`UPDATE workflows SET updated_at=clock_timestamp() WHERE id=${run.workflow_id}`
        await sql`DELETE FROM workflow_versions WHERE workflow_id=${run.workflow_id}`
        // Ordinary timers, unlike reminders, may act on a closed chat.
        await sql`UPDATE conversations SET status='closed' WHERE id=${toUuid(chat as ConversationId)}`
      }
      await app.start(request)
      if (!claimed) expect(await fireWaitJobsNow(run.id)).toBe(1)
      await expect
        .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
        .toBe('succeeded')
      if (history !== 'current') {
        expect((await conversationRow(chat)).priority).not.toBe('high')
        await app.crash()
        const row = heldReminder(chat)
        expect(row.verifyTrigger).toBe(true)
        expect(row.claimed).toBe(claimed)
        reviewReminder('release-ordinary', row.hold)
        await app.start(request)
        await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(90) })
        expect(await runEventKinds(run.id)).toContain('ordinary_timer_released')
      } else {
        expect(await runEventKinds(run.id)).not.toContain('reminder_review_required')
      }
      await waitForRun(chat, id, 'done')
      expect((await conversationRow(chat)).priority).toBe('high')
    })
  })
}

for (const scenario of [
  'answered',
  'quiet',
  'late reply',
  'edited trigger',
  'quiet after edit',
  'teammate',
  'reply while held',
  'close while held',
  'after an answer',
  'claimed then answered',
  'claimed then quiet',
  'claimed then late reply',
  'claimed then pruned',
] as const) {
  test(`upgrade checks a reminder with no reply count (${scenario})`, async ({
    page,
    request,
    newTeammate,
    playwright,
    marker,
  }) => {
    const claimed = scenario.startsWith('claimed')
    const previousWebRoot = previousReminderWorker(claimed)
    // Let the setup messages finish dispatching on the first worker.
    // An older delayed teammate event can itself interrupt a parked wait.
    await app.start(request, { previousWebRoot })
    const markerText = 'Do you still need help?'
    const notice = 'Closing the conversation due to inactivity.'
    const minutes = 18000
    const teammate = scenario === 'teammate'
    const original = teammate ? 1 : 2
    const quiet = scenario === 'quiet' || scenario === 'quiet after edit'
    const workflow = rule(marker, teammate ? 'teammate' : 'customer', minutes)
    workflow.graph = attrChain(key, marker, [
      { id: 'check', type: 'message', body: doc(markerText) },
      { id: 'later', type: 'wait', seconds: 172800 },
      { id: 'notice', type: 'message', body: doc(notice) },
      { id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } },
    ])
    const menu = scenario === 'after an answer'
    if (menu) {
      workflow.class = 'customer_facing'
      workflow.graph = attrChain(
        key,
        marker,
        [
          {
            id: 'question',
            type: 'reply_buttons',
            body: doc('Have you received your refund?'),
            allowTyping: false,
            options: [
              { key: 'yes', label: 'Yes, thank you' },
              { key: 'no', label: 'Still waiting' },
            ],
          },
          { id: 'later', type: 'wait', seconds: 172800 },
          { id: 'next', type: 'action', action: { type: 'set_priority', priority: 'high' } },
          { id: 'thanks', type: 'message', body: doc('Glad to hear it.') },
        ],
        [
          { from: 'question', to: 'later', branch: 'no' },
          { from: 'question', to: 'thanks', branch: 'yes' },
          { from: 'later', to: 'next' },
        ]
      )
    }
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    try {
      await withWorkflows([workflow], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await setScopeAttribute(chat, key, marker)
        const sql = supportDb()
        if (teammate) {
          await sql`UPDATE conversations SET waiting_since=${minutesFromNow(-minutes - 4)}
          WHERE id=${toUuid(chat as ConversationId)} AND waiting_since IS NOT NULL`
        } else {
          await adminWrite(admin, 'reply', chat, 'Did the refund arrive?')
          await sql`UPDATE conversations SET last_message_at=${minutesFromNow(-minutes - 4)}
          WHERE id=${toUuid(chat as ConversationId)} AND waiting_since IS NULL`
        }
        await expect
          .poll(
            async () => {
              const rows = await sql`SELECT e.id FROM events e JOIN job_queue j
            ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
            WHERE e.entity_id=${chat} AND e.type='message.created' AND j.status='succeeded'
              AND (NOT EXISTS (SELECT 1 FROM job_queue h WHERE h.queue='events'
                AND h.payload->>'hookType'='workflow' AND h.payload->'event'->>'id'=e.event_id)
              OR EXISTS (SELECT 1 FROM job_queue d WHERE d.queue='workflow-dispatch'
                AND d.payload->'event'->>'id'=e.event_id AND d.status='succeeded'))`
              return rows.length
            },
            { timeout: 15000 }
          )
          .toBe(original)
        await runSweep(request, 'workflow-sweep')
        const run = await waitForRun(chat, id, 'waiting')
        if (menu) {
          expect(run.cursor).toMatchObject({ waitKind: 'input', waitSeq: 1 })
          await page.getByRole('button', { name: 'Still waiting', exact: true }).click()
          await expect
            .poll(async () => (await runsFor(chat, id))[0]?.cursor, { timeout: 15000 })
            .toMatchObject({ waitKind: 'timer', waitSeq: 2 })
          await expect.poll(async () => runEventKinds(run.id)).toContain('block_engaged')
          await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
          await app.crash()
          if (!previousWebRoot)
            await sql`UPDATE workflow_runs SET cursor=cursor-'reminderReview' WHERE id=${run.id}`
          await app.start(request)
          expect(await fireWaitJobsNow(run.id)).toBe(1)
          await waitForRun(chat, id, 'done')
          expect((await conversationRow(chat)).priority).toBe('high')
          expect(await runEventKinds(run.id)).not.toContain('reminder_review_required')
          return
        }
        await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
        expect((await messagesOf(chat)).filter((m) => m.content === markerText)).toHaveLength(1)
        if (claimed) {
          await checkClaimedReminder({
            run,
            id,
            chat,
            scenario,
            page,
            request,
            notice,
            previousWebRoot,
            original,
          })
          return
        }
        if (previousWebRoot) expect(run.cursor).not.toHaveProperty('silenceReplies')
        else {
          // The normal suite models a pre-count wait after a real park.
          expect(run.cursor.silenceReplies).toBe(original)
          await sql`UPDATE workflow_runs SET cursor=cursor - 'silenceReplies' WHERE id=${run.id}`
        }
        await app.crash()
        await app.start(request, { pauseDispatch: true })
        const answer = scenario === 'answered' || scenario === 'edited trigger' || teammate
        if (teammate) await adminWrite(admin, 'reply', chat, 'I have tracked the package.')
        else if (answer) await widgetSend(page, 'It is still missing. ' + marker)
        const edited = scenario === 'edited trigger' || scenario === 'quiet after edit'
        if (edited) {
          // The live trigger can no longer identify the wait, and an old
          // workflow need not have any version history left.
          await sql`UPDATE workflows SET trigger_type='conversation.created', updated_at=now()
            WHERE id=${run.workflow_id}`
          await sql`DELETE FROM workflow_versions WHERE workflow_id=${run.workflow_id}`
          const [job] = await waitJobsOf(run.id)
          await sql`DELETE FROM job_queue WHERE dedupe_key=${job.dedupe_key} AND status='pending'`
          await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(3000) })
        } else expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
          .toBe('succeeded')

        // The original transcript length cannot be inferred even when this
        // happens to be a quiet conversation. Require a verified decision.
        expect.soft((await conversationRow(chat)).status).toBe('open')
        expect.soft((await messagesOf(chat)).filter((m) => m.content === notice)).toHaveLength(0)
        expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
        expect(await runEventKinds(run.id)).toContain('reminder_review_required')
        // A completed timer would ordinarily be replaced by this sweep.
        const advance = () => runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(6000) })
        const before = await runEventKinds(run.id)
        if (scenario === 'quiet') {
          // Redelivery after the hold committed but before acknowledgement.
          const [job] = await waitJobsOf(run.id)
          const retry =
            await sql`UPDATE job_queue SET status='pending', finished_at=NULL, run_at=now()
            WHERE dedupe_key=${job.dedupe_key} AND status='succeeded' AND attempts=1`
          expect(retry.count).toBe(1)
          await expect
            .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
            .toBe('succeeded')
        }
        await advance()
        expect(await runEventKinds(run.id)).toEqual(before)
        await app.crash()
        if (scenario === 'reply while held' || scenario === 'close while held') {
          const { hold } = heldReminder(chat)
          await app.start(request)
          if (scenario === 'reply while held') await widgetSend(page, 'I am still here. ' + marker)
          else
            await fnOk(admin, 'setConversationStatusFn', { conversationId: chat, status: 'closed' })
          await waitForRun(chat, id, 'interrupted')
          await app.crash()
          expect(() => reviewReminder('release', hold, String(original))).toThrow(/No such held/)
          expect((await messagesOf(chat)).filter((m) => m.content === notice)).toHaveLength(0)
          return
        }
        try {
          const { hold, verifyTrigger, repliesNow } = heldReminder(chat)
          expect(verifyTrigger).toBe(edited)
          expect(repliesNow).toBe(original + (answer ? 1 : 0))
          if (!edited)
            expect(() => reviewReminder('release-ordinary', hold)).toThrow(/inactivity rule/)
          expect(() => reviewReminder('release', hold, '0')).toThrow(/transcript/)
          if (answer) {
            expect(() => reviewReminder('release', hold, String(original))).toThrow(/transcript/)
            expect(() => reviewReminder('release', hold, String(repliesNow))).toThrow(/transcript/)
            reviewReminder('stop', hold)
          } else {
            reviewReminder('release', hold, String(original))
          }
          expect(() => reviewReminder('release', hold, '2')).toThrow(/No such held/)
        } finally {
          await app.start(request, { pauseDispatch: true })
        }
        if (scenario === 'late reply') await widgetSend(page, 'The refund never arrived. ' + marker)
        await advance()
        if (!answer) await waitForRun(chat, id, quiet ? 'done' : 'interrupted')
        expect((await conversationRow(chat)).status).toBe(quiet ? 'closed' : 'open')
        const kinds = await runEventKinds(run.id)
        expect(kinds).toContain(answer ? 'reminder_stopped' : 'reminder_released')
        if (scenario === 'late reply') expect(kinds).toContain('silence_ended')
        if (answer) expect((await runsFor(chat, id))[0].state).toBe('interrupted')
        const transcript = await messagesOf(chat)
        expect(transcript.filter((m) => m.content === markerText)).toHaveLength(1)
        expect(transcript.filter((m) => m.content === notice)).toHaveLength(quiet ? 1 : 0)
      })
    } finally {
      await admin.dispose()
    }
  })
}

async function checkClaimedReminder({
  run,
  id,
  chat,
  scenario,
  page,
  request,
  notice,
  previousWebRoot,
  original,
}: {
  run: RunRow
  id: string
  chat: string
  scenario: string
  page: Page
  request: APIRequestContext
  notice: string
  previousWebRoot?: string
  original: number
}) {
  const sql = supportDb()
  const [timer] = await waitJobsOf(run.id)
  const { jobId, firstCommit } = await crashAtClaim(app, run.id, id, timer.dedupe_key, null)
  expect(firstCommit).toMatchObject({ state: 'running', recoverable: true })
  if (!previousWebRoot) {
    // Model the earlier worker only after a genuine timer claim and crash.
    expect(run.cursor.silenceReplies).toBe(original)
    await sql`UPDATE workflow_runs SET cursor=cursor-'silenceReplies' WHERE id=${run.id}`
  }
  const readPlan = async () => {
    const [row] = await sql`SELECT cursor->'checkpoint'->'plan' AS plan,
      cursor->'checkpoint'->>'next' AS next, cursor->>'silenceReplies' AS count,
      cursor->>'resumedAt' AS resumed, cursor->>'reminderReview' AS review
      FROM workflow_runs WHERE id=${run.id}`
    return row
  }
  const claim = await readPlan()
  expect(claim).toMatchObject({
    next: '0',
    count: null,
    review: null,
    resumed: expect.any(String),
    plan: expect.any(Object),
  })
  const notices = async () => (await messagesOf(chat)).filter((m) => m.content === notice)
  expect(await notices()).toHaveLength(0)
  const answered = scenario === 'claimed then answered'
  const pruned = scenario === 'claimed then pruned'
  const late = scenario === 'claimed then late reply'
  await app.start(request, { pauseDispatch: true })
  if (answered) await widgetSend(page, 'It is still missing. Please keep this open. ' + run.id)
  await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute' WHERE job_id=${jobId}`
  const delivered = async () => {
    await expect
      .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 22000 })
      .toBe('succeeded')
  }
  await delivered()
  expect.soft((await conversationRow(chat)).status).toBe('open')
  expect.soft(await notices()).toHaveLength(0)
  expect(await runEventKinds(run.id)).toContain('reminder_review_required')
  // Neither stale-run cleanup nor a second delivery can consume the plan.
  const redeliver = scenario !== 'claimed then quiet'
  if (redeliver) {
    const retry = await sql`UPDATE job_queue SET status='pending', finished_at=NULL, run_at=now()
      WHERE job_id=${jobId} AND status='succeeded' AND attempts=2`
    expect(retry.count).toBe(1)
    await delivered()
  }
  await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(6000) })
  expect(await readPlan()).toMatchObject({ ...claim, review: 'held' })
  expect(
    (await runEventKinds(run.id)).filter((k) => k === 'reminder_review_required')
  ).toHaveLength(1)
  await app.crash()
  const { hold, claimed } = heldReminder(chat)
  expect(claimed).toBe(true)
  if (answered || pruned) {
    if (pruned) await sql`DELETE FROM job_queue WHERE job_id=${jobId}`
    expect(() => reviewReminder('release', hold, String(original))).toThrow(
      pruned ? /original timer/ : /transcript/
    )
    reviewReminder('stop', hold)
    expect(await runsFor(chat, id)).toMatchObject([{ state: 'interrupted' }])
    expect((await runsFor(chat, id))[0].cursor).not.toHaveProperty('checkpoint')
    expect(await runEventKinds(run.id)).toContain('reminder_stopped')
    expect(await notices()).toHaveLength(0)
    return
  }
  reviewReminder('release', hold, String(original))
  expect(await readPlan()).toEqual({ ...claim, count: String(original) })
  const [ready] = await sql`SELECT attempts,status FROM job_queue WHERE job_id=${jobId}`
  expect(ready).toMatchObject({ status: 'pending', attempts: redeliver ? 2 : 1 })
  if (late) {
    await app.start(request, { pauseDispatch: true, pauseWaits: true })
    // widgetSend waits by text. Verify the committed row is in this chat
    // before killing the process, even if another test uses similar text.
    const reply = 'The refund never arrived. ' + run.id
    await widgetSend(page, reply)
    expect((await messagesOf(chat)).filter((m) => m.content === reply)).toHaveLength(1)
    await app.crash()
  }
  await app.start(request, { pauseDispatch: true })
  await delivered()
  expect((await conversationRow(chat)).status).toBe(late ? 'open' : 'closed')
  expect(await notices()).toHaveLength(late ? 0 : 1)
  expect(await runsFor(chat, id)).toMatchObject([
    { id: run.id, state: late ? 'interrupted' : 'done' },
  ])
  expect(await runEventKinds(run.id)).toContain(late ? 'silence_ended' : 'completed')
}
