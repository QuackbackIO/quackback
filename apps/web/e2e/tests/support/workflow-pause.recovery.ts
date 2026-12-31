/** Pause and reactivate through the service, with the real dispatch and timer workers. */
import { execFileSync } from 'node:child_process'
import { toUuid, type WorkflowId } from '@quackback/ids'
import {
  conversationRow,
  doc,
  emailConversation,
  fireWaitJobsNow,
  markerChain,
  messagesOf,
  runsFor,
  setWorkflowStatus,
  waitForRun,
  waitJobsOf,
  widgetStartConversation,
  widgetSend,
  withWorkflows,
  type GraphNode,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import { minutesFromNow, runSweep } from '../../support/sweeps'
import { crashAtClaim } from '../../support/timer-claim'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(() => app.setup())
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

const timer = { id: 'delay', type: 'wait', seconds: 3600 }
const close = { id: 'close', type: 'action', action: { type: 'close' } }

function delayed(marker: string, ...steps: GraphNode[]): WorkflowSpec {
  return {
    name: marker,
    class: 'customer_facing',
    triggerType: 'message.created',
    graph: markerChain(marker, [timer, ...steps]),
    live: true,
  }
}

// An outbox event may have no workflow hook at all. Wait for the resolver's
// decision and drain just the jobs it actually created for this message.
async function processed(chat: string, index: number) {
  const sql = supportDb()
  const event = await pollFor('the visitor event to fan out', async () => {
    const [row] = await sql`SELECT e.event_id FROM events e JOIN job_queue j
      ON j.queue='event-dispatch' AND j.payload->>'eventId'=e.event_id
      WHERE e.type='message.created' AND e.entity_id=${chat}
      AND e.payload->'message'->>'senderType'='visitor' AND j.status='succeeded'
      ORDER BY e.id OFFSET ${index} LIMIT 1`
    return row?.event_id as string | undefined
  })
  const hooks = await sql`SELECT job_id FROM job_queue WHERE queue='events'
    AND payload->>'hookType'='workflow' AND payload->'event'->>'id'=${event}`
  if (hooks.length) {
    await pollFor('the workflow dispatch to finish', async () => {
      const [row] = await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
        AND payload->'event'->>'id'=${event} AND status='succeeded'`
      return row?.job_id
    })
  }
  return hooks.length
}

async function parked(chat: string, id: string) {
  const run = await waitForRun(chat, id, 'waiting', 15_000)
  await expect.poll(() => waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
  await processed(chat, 0)
  return run
}

async function delivered(runId: string) {
  await expect
    .poll(async () => (await waitJobsOf(runId))[0]?.status, { timeout: 15_000 })
    .toBe('succeeded')
}

async function transcript(chat: string) {
  return (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
}

test.describe('pause and edit', () => {
  test('a reply still cancels the last live timer while paused', async ({
    page,
    marker,
    request,
  }) => {
    await withWorkflows([delayed(marker, close)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await parked(chat, id)
      // Start with cold resolver caches, as on a different event worker.
      await app.crash()
      setWorkflowStatus(id, 'paused')
      expect(
        await supportDb()`SELECT id FROM workflows WHERE status='live' AND deleted_at IS NULL`
      ).toHaveLength(0)
      await app.start(request)
      const question = 'I still need help ' + marker
      await widgetSend(page, question)
      const hooks = await processed(chat, 1)
      expect.soft(hooks).toBe(1)
      expect.soft(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
      setWorkflowStatus(id, 'live')
      expect(await fireWaitJobsNow(run.id)).toBe(1)
      await delivered(run.id)
      expect.soft((await conversationRow(chat)).status).toBe('open')
      expect(await transcript(chat)).toEqual([marker, question])
    })
  })

  for (const edit of [false, true]) {
    test(`an inbound rule respects a later human assignment${edit ? ' after editing the audience' : ''}`, async ({
      request,
      marker,
      customerEmail,
    }) => {
      const sql = supportDb()
      const route = await createTeam(marker)
      const human = await createTeam(marker, 'Billing ' + marker.slice(-12))
      const assigned = toUuid(human.id as `team_${string}`)
      const wf: WorkflowSpec = {
        name: marker,
        class: 'background',
        triggerType: 'conversation.created',
        live: true,
        triggerSettings: {
          channels: ['email'],
          audience: { field: 'conversation.inbound_address', op: 'is_set' },
        },
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            timer,
            { id: 'route', type: 'action', action: { type: 'assign_team', teamId: route.id } },
          ],
          edges: [
            { from: 'start', to: 'delay' },
            { from: 'delay', to: 'route' },
          ],
        },
      }
      try {
        await withWorkflows([wf], async ([id]) => {
          const chat = await emailConversation(request, customerEmail, marker)
          const run = await parked(chat, id)
          expect((await conversationRow(chat)).inbound_address).toBeTruthy()
          setWorkflowStatus(id, 'paused')
          // Model a teammate taking ownership before the original timer fires.
          await sql`UPDATE conversations SET assigned_team_id=${assigned} WHERE id=${toUuid(chat as `conversation_${string}`)}`
          if (edit) {
            await sql`UPDATE workflows SET trigger_settings=trigger_settings-'audience'
              WHERE id=${toUuid(id as WorkflowId)}`
          }
          setWorkflowStatus(id, 'live')
          expect(await fireWaitJobsNow(run.id)).toBe(1)
          await delivered(run.id)
          expect((await conversationRow(chat)).assigned_team_id).toBe(assigned)
        })
      } finally {
        await sql`UPDATE teams SET deleted_at=now() WHERE id IN (${assigned},${toUuid(route.id as `team_${string}`)})`
      }
    })
  }
})

test('a quiet timer first checked after reactivation can finish once', async ({
  page,
  marker,
  request,
}) => {
  await withWorkflows([delayed(marker, close)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parked(chat, id)
    await app.crash()
    setWorkflowStatus(id, 'paused')
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    expect(await waitJobsOf(run.id)).toMatchObject([{ status: 'pending' }])
    setWorkflowStatus(id, 'live')
    await app.start(request)
    await delivered(run.id)
    expect((await conversationRow(chat)).status).toBe('closed')
    expect(await transcript(chat)).toEqual([marker, 'Conversation ended'])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'done' }])
  })
})

test('a reply sent while paused stops the old timer even when its dispatch lags', async ({
  page,
  marker,
  request,
}) => {
  await withWorkflows([delayed(marker, close)], async ([id]) => {
    const chat = await widgetStartConversation(page, marker)
    const run = await parked(chat, id)
    await app.crash()
    setWorkflowStatus(id, 'paused')
    await app.start(request, { pauseDispatch: true })
    const text = 'Please keep this open ' + marker
    await widgetSend(page, text)
    setWorkflowStatus(id, 'live')
    expect(await fireWaitJobsNow(run.id)).toBe(1)
    await delivered(run.id)
    expect((await conversationRow(chat)).status).toBe('open')
    expect(await transcript(chat)).toEqual([marker, text])
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
    // The late event belongs to the pause. It must not start a new run.
    await app.crash()
    await app.start(request)
    await processed(chat, 1)
    expect(await runsFor(chat, id)).toMatchObject([{ id: run.id, state: 'interrupted' }])
  })
})

for (const [title, pause, reply, retryPaused] of [
  [
    'a timer refused during its claim stays stopped after restart and a reply',
    'during',
    true,
    false,
  ],
  ['a timer refused during its claim stays stopped on a quiet chat', 'during', false, false],
  ['a timer authorised before Pause can finish once after reactivation', 'after', false, false],
  ['a timer authorised before Pause stops if the retry runs during Pause', 'after', false, true],
] as const) {
  test(title, async ({ marker, page, request }) => {
    const text = 'Closing this chat due to inactivity.'
    const notice = { id: 'notice', type: 'message', body: doc(text) }
    await withWorkflows([delayed(marker, notice, close)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await parked(chat, id)
      const [job] = await waitJobsOf(run.id)
      const { jobId, firstCommit } = await crashAtClaim(app, run.id, id, job.dedupe_key, pause)
      expect(await transcript(chat)).toEqual([marker])
      const refused = pause === 'during'
      expect.soft(firstCommit).toMatchObject({
        state: refused ? 'interrupted' : 'running',
        recoverable: !refused,
      })
      await app.start(request, { pauseDispatch: reply })
      const question = 'Please keep this open ' + marker
      if (reply) {
        await page.goto('/widget')
        await page.getByRole('button', { name: 'Messages', exact: true }).click({ timeout: 15_000 })
        await page.getByText(marker).first().click()
        await widgetSend(page, question)
        await expect.poll(() => transcript(chat)).toEqual([marker, question])
      }
      if (!retryPaused) setWorkflowStatus(id, 'live')
      const sql = supportDb()
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
      WHERE queue='workflow-wait' AND job_id=${jobId} AND status='running' AND attempts=1 RETURNING id`
      expect(expired).toHaveLength(1)
      await delivered(run.id)
      const [receipt] = await sql`SELECT attempts FROM job_queue WHERE job_id=${jobId}`
      expect(receipt.attempts).toBe(2)
      if (retryPaused) {
        expect((await runsFor(chat, id))[0].state).toBe('interrupted')
        setWorkflowStatus(id, 'live')
        await app.crash()
        await app.start(request)
        await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(90) })
        expect(await waitJobsOf(run.id)).toMatchObject([{ status: 'succeeded' }])
      }
      const stopped = refused || retryPaused
      if (stopped) {
        expect.soft((await conversationRow(chat)).status).toBe('open')
        expect.soft(await transcript(chat)).toEqual(reply ? [marker, question] : [marker])
      }
      if (reply) {
        await app.crash()
        await app.start(request)
        await processed(chat, 1)
        expect.soft((await conversationRow(chat)).status).toBe('open')
      }
      if (!stopped) {
        expect((await conversationRow(chat)).status).toBe('closed')
        expect(await transcript(chat)).toEqual([marker, text, 'Conversation ended'])
      }
      expect(await runsFor(chat, id)).toMatchObject([
        { id: run.id, state: stopped ? 'interrupted' : 'done' },
      ])
    })
  })
}

function review(...args: string[]) {
  return execFileSync('bun', ['--no-env-file', 'scripts/review-workflow-timers.ts', ...args], {
    env: { PATH: process.env.PATH, DATABASE_URL: supportEnv().databaseUrl },
    encoding: 'utf8',
    stdio: 'pipe',
  })
}

// Model the two historical claim shapes using a real interrupted lease.
// Current workers already settle a refused timer in the claim transaction.
for (const outcome of ['no checkpoint', 'release', 'stop', 'customer reply'] as const) {
  test(`upgrade holds an unverified timer claim (${outcome})`, async ({
    marker,
    page,
    request,
  }) => {
    const held = outcome !== 'no checkpoint'
    const previousWebRoot = held
      ? process.env.E2E_TIMER_CHECKPOINT_WEB
      : process.env.E2E_TIMER_LEGACY_WEB
    const pause = previousWebRoot && outcome !== 'release' ? 'during' : 'after'
    if (previousWebRoot) {
      const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: previousWebRoot,
        encoding: 'utf8',
      }).trim()
      expect(revision).toBe(
        held
          ? 'a18e659096d6151a3be16cc838f99aa8d57a1cba'
          : 'ab5db47b844291ba7eb647041dc8fbdee107e4bf'
      )
      test
        .info()
        .annotations.push({ type: 'upgrade', description: `${revision} · Pause ${pause} claim` })
      await app.crash()
      await app.start(request, { previousWebRoot })
    }
    await withWorkflows([delayed(marker, close)], async ([id]) => {
      const chat = await widgetStartConversation(page, marker)
      const run = await parked(chat, id)
      const [job] = await waitJobsOf(run.id)
      const { jobId, firstCommit } = await crashAtClaim(app, run.id, id, job.dedupe_key, pause)
      expect(firstCommit).toMatchObject({ state: 'running', recoverable: held || !previousWebRoot })
      const sql = supportDb()
      const before = new Date().toISOString()
      const [claim] = await sql`SELECT cursor #>> '{checkpoint,token}' AS token
        FROM workflow_runs WHERE id=${run.id}`
      if (!held) {
        if (previousWebRoot) expect(claim.token).toBeNull()
        else await sql`UPDATE workflow_runs SET cursor=cursor - 'checkpoint' WHERE id=${run.id}`
      } else {
        const inventory = review()
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
        const candidate = inventory.find((row) => row.token === claim.token)
        expect(candidate).toMatchObject({ workflowId: id, conversation: chat, leased: true })
        expect(Number.isFinite(Date.parse(candidate.workflowUpdatedAt))).toBe(true)
        expect(Number.isFinite(Date.parse(candidate.locked_until))).toBe(true)
        expect(() => review('hold', claim.token, before)).toThrow(/Active lease/)
      }
      await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute' WHERE job_id=${jobId}`
      if (held) {
        expect(() => review('hold', claim.token, '2000-01-01T00:00:00Z')).toThrow(
          /No current timer/
        )
        expect(() => review('release', jobId)).toThrow(/No such held timer/)
        review('hold', claim.token, before)
        review('hold', claim.token, before)
        expect(review()).toContain('"held":true')
        expect(() => review('release', jobId)).toThrow(/no longer eligible/)
      }
      setWorkflowStatus(id, 'live')
      await app.start(request)
      // A different chat must still be able to run the same timer.
      const other = await widgetStartConversation(page, marker + ' next')
      const control = await parked(other, id)
      expect(await fireWaitJobsNow(control.id)).toBe(1)
      await delivered(control.id)
      expect((await conversationRow(other)).status).toBe('closed')
      if (!held) await delivered(run.id)
      await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(90) })
      expect((await conversationRow(chat)).status).toBe('open')
      expect(await transcript(chat)).toEqual([marker])
      expect(await runsFor(chat, id)).toMatchObject([
        { id: run.id, state: held ? 'running' : 'interrupted' },
      ])
      if (!held) return

      if (outcome === 'customer reply') {
        await page.goto('/widget')
        await page.getByRole('button', { name: 'Messages', exact: true }).click()
        await page.getByText(marker, { exact: true }).first().click()
        await widgetSend(page, 'I still need help')
        await processed(chat, 1)
        await waitForRun(chat, id, 'interrupted')
      }
      await app.crash()
      if (outcome === 'release') {
        review('release', jobId)
        await app.start(request)
        await delivered(run.id)
        expect((await conversationRow(chat)).status).toBe('closed')
        expect(await transcript(chat)).toEqual([marker, 'Conversation ended'])
      } else {
        if (outcome === 'customer reply') {
          expect(() => review('release', jobId)).toThrow(/No current timer/)
        }
        expect(review()).toContain(jobId)
        review('stop', jobId)
        expect(await waitJobsOf(run.id)).toMatchObject([{ status: 'failed' }])
        await app.start(request)
        await runSweep(request, 'workflow-sweep', { asOf: minutesFromNow(90) })
        expect((await conversationRow(chat)).status).toBe('open')
        await waitForRun(chat, id, 'interrupted')
      }
      expect(() => review('release', jobId)).toThrow(/No such held timer/)
    })
  })
}
