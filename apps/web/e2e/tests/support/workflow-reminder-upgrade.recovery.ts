import type { APIRequestContext, Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { fromUuid, toUuid, type ConversationId } from '@quackback/ids'
import {
  attrChain,
  markerChain,
  fireWaitJobsNow,
  waitForRun,
  waitForDispatch,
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
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { fnOk } from '../../support/sla-csat'
import { expect, test } from '../../support/fixtures'
import { supportEnv } from '../../support/env'
import { adminWrite } from '../../support/widget-portal'
import { apiFor } from '../../support/api-client'
import { agentReply, personalKeyFor } from '../../support/email-journeys'
import { RecoveryApp } from '../../support/recovery-app'
import { minutesFromNow, runSweep } from '../../support/sweeps'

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

const v019 = '8b8177a1024b3ffcbdc9c48408d21a92b4266a9d'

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
      v019,
    ]).toContain(revision)
    test.info().annotations.push({ type: 'upgrade', description: revision })
    return { previousWebRoot, revision }
  }
  test.info().annotations.push({ type: 'fixture', description: 'current worker' })
  return { previousWebRoot, revision: undefined }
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

for (const history of [
  'current',
  'pruned',
  'claimed and pruned',
  'claimed and pruned with no job',
] as const) {
  test(`upgrade checks an ordinary timer (${history})`, async ({ page, request, marker }) => {
    const claimed = history.startsWith('claimed')
    const { previousWebRoot } = previousReminderWorker(claimed)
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
        await sql`UPDATE workflow_runs SET cursor=cursor-'messageFacts' WHERE id=${run.id}`
        await sql`DELETE FROM workflow_versions WHERE workflow_id=${run.workflow_id}`
        await sql`UPDATE job_queue SET payload=payload-'progress'
          WHERE queue='workflow-dispatch' AND payload #> '{progress,runs}' ? ${fromUuid('workflow_run', run.id)}`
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
        expect(row.reason).toBe('unknown_trigger')
        expect(row.claimed).toBe(claimed)
        if (history === 'claimed and pruned with no job') {
          const [timer] = await waitJobsOf(run.id)
          await sql`DELETE FROM job_queue WHERE queue='workflow-wait' AND dedupe_key=${timer.dedupe_key}`
          expect(() => reviewReminder('release-ordinary', row.hold)).toThrow(
            'Cannot recover the original timer'
          )
          expect(heldReminder(chat)).toEqual(row)
          reviewReminder('stop', row.hold)
          expect(await runEventKinds(run.id)).toContain('reminder_stopped')
          expect((await conversationRow(chat)).priority).not.toBe('high')
          return
        }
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
  'customer before upgrade',
  'teammate before upgrade',
  'personal key before upgrade',
  'personal key after upgrade',
  'quiet after a personal key',
  'answered',
  'quiet',
  'edited trigger',
  'quiet after edit',
  'teammate',
  'after an answer',
  'claimed then answered',
  'claimed then quiet',
] as const) {
  test(`upgrade checks an inactivity reminder (${scenario})`, async ({
    page,
    request,
    newTeammate,
    baseURL,
    playwright,
    marker,
  }) => {
    const claimed = scenario.startsWith('claimed')
    const { previousWebRoot, revision } = previousReminderWorker(claimed)
    // Let the setup messages finish dispatching on the first worker.
    // An older delayed teammate event can itself interrupt a parked wait.
    await app.start(request, { previousWebRoot })
    const markerText = 'Do you still need help?'
    const minutes = 18000
    const before = scenario.endsWith('before upgrade')
    const personal = scenario.includes('personal key')
    const teammate = scenario.startsWith('teammate') || scenario.startsWith('personal key')
    const notice = personal
      ? 'Can we help with anything else?'
      : 'Closing the conversation due to inactivity.'
    const original = teammate ? 1 : 2
    const quiet = scenario.startsWith('quiet')
    const workflow = rule(marker, teammate ? 'teammate' : 'customer', minutes)
    workflow.graph = attrChain(key, marker, [
      { id: 'check', type: 'message', body: doc(markerText) },
      { id: 'later', type: 'wait', seconds: 172800 },
      { id: 'notice', type: 'message', body: doc(notice) },
      ...(personal
        ? []
        : [{ id: 'close', type: 'action', action: { type: 'close', lifecycle: 'auto_closed' } }]),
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
    const mate = await newTeammate({ roleKey: 'admin' })
    const admin = personal
      ? await apiFor(playwright, baseURL, personalKeyFor(mate.email))
      : await mate.api(playwright)
    function reply(chat: string, content: string) {
      return personal ? agentReply(admin, chat, content) : adminWrite(admin, 'reply', chat, content)
    }
    try {
      await withWorkflows([workflow], async ([id]) => {
        const chat = await widgetStartConversation(page, marker)
        await setScopeAttribute(chat, key, marker)
        const sql = supportDb()
        // A reply and the silence clock share one instant in every release.
        const silentSince = minutesFromNow(-minutes - 4)
        if (teammate) {
          await sql`UPDATE conversations SET waiting_since=${silentSince}
          WHERE id=${toUuid(chat as ConversationId)} AND waiting_since IS NOT NULL`
        } else {
          await reply(chat, 'Did the refund arrive?')
          await sql`UPDATE conversations SET last_message_at=${silentSince}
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
        // Age the transcript as well as the conversation's silence clock.
        await sql`UPDATE conversation_messages SET created_at=${silentSince}
          WHERE conversation_id=${toUuid(chat as ConversationId)}`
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
        // v0.19.0 counted visitors and non-service agents, even when a
        // personal key sent the last public message before the timer.
        const count = personal && quiet ? 1 : original
        if (revision === v019) {
          expect(run.cursor.silenceReplies).toBe(count)
          expect(run.cursor).not.toHaveProperty('silenceReplyVersion')
        } else if (previousWebRoot) expect(run.cursor).not.toHaveProperty('silenceReplies')
        else expect(run.cursor).toMatchObject({ silenceReplies: original, silenceReplyVersion: 2 })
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
            expectedCount: revision === v019 ? count : null,
          })
          return
        }
        await app.crash()
        if (!previousWebRoot) {
          // Model the released count for personal keys and the earlier
          // count-free cursor for the original recovery cases.
          if (personal)
            await sql`UPDATE workflow_runs SET cursor=jsonb_set(cursor-'silenceReplyVersion',
              '{silenceReplies}', to_jsonb(${count}::int)) WHERE id=${run.id}`
          else
            await sql`UPDATE workflow_runs SET cursor=cursor-'silenceReplies'-'silenceReplyVersion' WHERE id=${run.id}`
        }
        await app.start(request, {
          previousWebRoot: before ? previousWebRoot : undefined,
          pauseDispatch: true,
        })
        if (!quiet) {
          const answer = teammate ? 'I have tracked the package.' : 'It is still missing. ' + marker
          if (teammate) await reply(chat, answer)
          else await widgetSend(page, answer)
          expect((await messagesOf(chat)).filter((m) => m.content === answer)).toHaveLength(1)
        }
        if (before) {
          await app.crash()
          expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'waiting' }])
          await app.start(request, { pauseDispatch: true })
        }
        const edited = scenario === 'edited trigger' || scenario === 'quiet after edit'
        if (edited) {
          // The revision at start still identifies the timer.
          await sql`UPDATE workflows SET trigger_type='conversation.created', updated_at=now()
            WHERE id=${run.workflow_id}`
          const [job] = await waitJobsOf(run.id)
          await sql`DELETE FROM job_queue WHERE dedupe_key=${job.dedupe_key} AND status='pending'`
          await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(3000) })
        } else expect(await fireWaitJobsNow(run.id)).toBe(1)
        await expect
          .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 15000 })
          .toBe('succeeded')

        await waitForRun(chat, id, quiet ? 'done' : 'interrupted')
        const autoClosed = quiet && !personal
        expect((await conversationRow(chat)).status).toBe(autoClosed ? 'closed' : 'open')
        const closes = await sql`SELECT id FROM events WHERE entity_id=${chat}
          AND type='conversation.status_changed'`
        expect(closes).toHaveLength(autoClosed ? 1 : 0)
        const kinds = await runEventKinds(run.id)
        expect(kinds).toContain(quiet ? 'completed' : 'silence_ended')
        expect(kinds).not.toContain('reminder_review_required')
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
  expectedCount,
}: {
  run: RunRow
  id: string
  chat: string
  scenario: string
  page: Page
  request: APIRequestContext
  notice: string
  previousWebRoot?: string
  expectedCount: number | null
}) {
  const sql = supportDb()
  const [timer] = await waitJobsOf(run.id)
  const { jobId, firstCommit } = await crashAtClaim(app, run.id, id, timer.dedupe_key, null)
  expect(firstCommit).toMatchObject({ state: 'running', recoverable: true })
  if (!previousWebRoot) {
    // Model the earlier worker only after a genuine timer claim and crash.
    await sql`UPDATE workflow_runs SET cursor=cursor-'silenceReplies'-'silenceReplyVersion' WHERE id=${run.id}`
  }
  const [claim] = await sql`SELECT cursor->'checkpoint'->'plan' AS plan,
      cursor->'checkpoint'->>'jobId' AS job, cursor->'checkpoint'->>'token' AS token,
      cursor->'checkpoint'->>'next' AS next, cursor->'silenceReplies' AS count,
      cursor->>'silenceReplyVersion' AS version,
      cursor->>'resumedAt' AS resumed, cursor->>'reminderReview' AS review
      FROM workflow_runs WHERE id=${run.id}`
  expect(claim).toMatchObject({
    next: '0',
    job: expect.any(String),
    token: expect.any(String),
    count: expectedCount,
    version: null,
    review: null,
    resumed: expect.any(String),
    plan: expect.any(Object),
  })
  const notices = async () => (await messagesOf(chat)).filter((m) => m.content === notice)
  expect(await notices()).toHaveLength(0)
  const answered = scenario === 'claimed then answered'
  await app.start(request, { pauseDispatch: true })
  if (answered) await widgetSend(page, 'It is still missing. Please keep this open. ' + run.id)
  await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute' WHERE job_id=${jobId}`
  await expect
    .poll(async () => (await waitJobsOf(run.id))[0]?.status, { timeout: 22000 })
    .toBe('succeeded')
  expect((await conversationRow(chat)).status).toBe(answered ? 'open' : 'closed')
  expect(await notices()).toHaveLength(answered ? 0 : 1)
  expect(await runsFor(chat, id)).toMatchObject([
    { id: run.id, state: answered ? 'interrupted' : 'done' },
  ])
  expect(await runEventKinds(run.id)).toContain(answered ? 'silence_ended' : 'completed')
}

test('upgrade resumes a waiting rating', async ({
  page,
  request,
  playwright,
  newTeammate,
  marker,
}) => {
  const { previousWebRoot } = previousReminderWorker()
  await app.start(request, { previousWebRoot })
  const survey: WorkflowSpec = {
    name: marker,
    class: 'customer_facing',
    triggerType: 'assistant.handed_off',
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'rate',
          type: 'request_csat',
          body: doc('How did we do?'),
          allowTypingInterrupt: false,
        },
        { id: 'urgent', type: 'action', action: { type: 'set_priority', priority: 'urgent' } },
      ],
      edges: [
        { from: 'start', to: 'rate' },
        { from: 'rate', to: 'urgent', branch: '2' },
      ],
    },
  }
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    await withWorkflows([survey], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      await waitForDispatch(chat, 'message.created')
      await supportDb()`UPDATE conversations SET status='closed',resolved_at=now()
        WHERE id=${toUuid(chat as ConversationId)}`
      await fnOk(admin, 'runWorkflowManuallyFn', { conversationId: chat, workflowId: id })
      const run = await waitForRun(chat, id, 'waiting')
      expect(run.cursor).toMatchObject({ waitKind: 'input', blockKind: 'csat' })
      const face = page.getByRole('button', { name: 'Bad', exact: true })
      await expect(face).toBeVisible({ timeout: 20000 })
      await app.crash()
      await app.start(request)
      await face.click()
      await waitForDispatch(chat, 'conversation.csat_submitted')
      await waitForRun(chat, id, 'done')
      expect(await conversationRow(chat)).toMatchObject({ csat_rating: 2, priority: 'urgent' })
      expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
    })
  } finally {
    await admin.dispose()
  }
})

test('upgrade resumes a waiting AI handoff', async ({
  page,
  request,
  playwright,
  newTeammate,
  marker,
}) => {
  const { previousWebRoot } = previousReminderWorker()
  await app.start(request, { previousWebRoot, pauseDispatch: true })
  const triage: WorkflowSpec = {
    name: marker,
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['messenger'] },
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'answer', type: 'let_assistant_answer' },
        { id: 'resolved', type: 'action', action: { type: 'set_priority', priority: 'low' } },
        { id: 'escalated', type: 'action', action: { type: 'set_priority', priority: 'high' } },
      ],
      edges: [
        { from: 'start', to: 'answer' },
        { from: 'answer', to: 'resolved' },
        { from: 'answer', to: 'escalated', branch: 'escalated' },
      ],
    },
  }
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    await fnOk(admin, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
    await fakeAi.script({ marker, status: 400 })
    await withWorkflows([triage], async ([id]) => {
      const chat = await widgetStartConversation(page, 'Where is my refund? ' + marker)
      await waitForDispatch(chat, 'conversation.created', 'pending')
      await waitForDispatch(chat, 'message.created', 'pending')
      await app.crash()
      // Let the assistant hand off, but leave delivery to the new worker.
      await app.start(request, { previousWebRoot, pauseHooks: true })
      await pollFor(
        'queued handoff',
        async () => {
          const [job] = await supportDb()`SELECT job_id FROM job_queue
          WHERE queue='events' AND status='pending' AND payload->>'hookType'='workflow'
            AND payload#>>'{event,type}'='assistant.handed_off'
            AND payload#>>'{event,data,conversationId}'=${chat}`
          return job
        },
        { timeoutMs: 45000 }
      )
      const run = await waitForRun(chat, id, 'waiting')
      expect(run.cursor.waitKind).toBe('assistant')
      await app.crash()
      await app.start(request)
      await waitForDispatch(chat, 'assistant.handed_off')
      await waitForRun(chat, id, 'done')
      expect((await conversationRow(chat)).priority).toBe('high')
      expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
    })
  } finally {
    await fakeAi.clear(marker)
    await admin.dispose()
  }
})
