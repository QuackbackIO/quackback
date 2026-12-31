import { fromUuid } from '@quackback/ids'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import {
  attributeOf,
  createAttributeDefinition,
  doc,
  emailConversation,
  identifiedWidgetConversation,
  markerChain,
  waitForRun,
  withWorkflows,
} from '../../support/automation'
import {
  deliver,
  header,
  mailText,
  principalForUserEmail,
  seedConversation,
  waitForMailMatching,
  waitForVisitorPresence,
} from '../../support/email-journeys'
import { getMailHeaders, mailTo } from '../../support/mailpit'
import { fnOk } from '../../support/sla-csat'

test.describe.configure({ timeout: 120_000 })

async function deliverNow(runUuid: string) {
  const sql = supportDb()
  const rows = await sql`UPDATE job_queue SET run_at = now()
    WHERE queue = 'workflow-email' AND status = 'pending'
    AND payload ->> 'runId' = ${fromUuid('workflow_run', runUuid)} RETURNING job_id`
  expect(rows).toHaveLength(1)
  await pollFor('workflow email job to finish', async () => {
    const [row] = await sql`SELECT status FROM job_queue WHERE job_id = ${rows[0].job_id}`
    return row.status === 'succeeded' ? true : null
  })
}

test(
  'workflow mail skips messages read in Messenger and delivers unread messages offline',
  { tag: '@core' },
  async ({ browser, playwright, newTeammate, marker, customerEmail }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const context = await browser.newContext()
    const page = await context.newPage()
    // The first message can start the workflow before the stream has a conversation id.
    let connect!: () => void
    const ready = new Promise<void>((resolve) => {
      connect = resolve
    })
    await page.route('**/api/chat/stream?**', async (route) => {
      await ready
      await route.continue()
    })
    try {
      await withWorkflows(
        [
          {
            name: 'Directions ' + marker,
            class: 'customer_facing',
            live: true,
            triggerType: 'conversation.created',
            triggerSettings: {
              audience: {
                field: 'person.email',
                op: 'eq',
                value: customerEmail,
              },
            },
            graph: {
              nodes: [
                { id: 'start', type: 'trigger' },
                { id: 'hello', type: 'message', body: doc('Welcome ' + marker) },
                { id: 'ask', type: 'message', body: doc('Where to? ' + marker) },
              ],
              edges: [
                { from: 'start', to: 'hello' },
                { from: 'hello', to: 'ask' },
              ],
            },
          },
        ],
        async ([workflowId]) => {
          const { widget, conversationId } = await identifiedWidgetConversation(
            page,
            { id: marker, email: customerEmail, name: 'Visitor' },
            marker
          )
          const visitor = await principalForUserEmail(customerEmail)
          const run = await waitForRun(conversationId, workflowId, 'done')
          await waitForVisitorPresence(visitor, false)
          connect()
          await waitForVisitorPresence(visitor, true)
          await expect(widget.getByText('Where to? ' + marker)).toBeVisible()
          await pollFor('Messenger to mark the workflow messages read', async () => {
            const [row] = await supportDb()`SELECT c.visitor_last_read_at >= m.created_at AS read
              FROM conversation_messages m JOIN conversations c ON c.id = m.conversation_id
              WHERE m.metadata->'block'->>'runId' = ${fromUuid('workflow_run', run.id)}
              ORDER BY m.created_at DESC LIMIT 1`
            return row?.read ? true : null
          })
          await deliverNow(run.id)
          expect(await mailTo(customerEmail)).toHaveLength(0)
          await context.close()
          await waitForVisitorPresence(visitor, false)
          const offline = await seedConversation({
            visitorPrincipalUuid: visitor,
            subject: 'Travel ' + marker,
          })
          await fnOk(admin, 'runWorkflowManuallyFn', { workflowId, conversationId: offline.id })
          await deliverNow((await waitForRun(offline.id, workflowId, 'done')).id)
          const mail = await waitForMailMatching({ to: customerEmail, body: 'Where to? ' + marker })
          expect(mailText(mail)).toMatch(/Welcome .*Where to\?/)
          expect(mail.HTML).toContain(offline.id)
          expect(await mailTo(customerEmail)).toHaveLength(1)
        }
      )
    } finally {
      connect()
      await context.close()
      await admin.dispose()
    }
  }
)

test(
  'an email customer gets the question and their reply reaches the team',
  { tag: '@core' },
  async ({ request, customerEmail, marker }) => {
    const key = await createAttributeDefinition({
      key: 'destination_' + Date.now().toString(36),
      label: 'Destination ' + marker,
      fieldType: 'text',
    })
    const prompt = 'Where to? ' + marker
    await withWorkflows(
      [
        {
          name: 'Collect destination ' + marker,
          class: 'customer_facing',
          live: true,
          triggerType: 'message.created',
          graph: markerChain(marker, [
            { id: 'ask', type: 'collect_reply', body: doc(prompt), attributeKey: key },
            { id: 'thanks', type: 'message', body: doc('Safe travels ' + marker) },
          ]),
        },
      ],
      async ([workflowId]) => {
        const chat = await emailConversation(request, customerEmail, 'Travel ' + marker)
        await waitForRun(chat, workflowId, 'waiting')
        const question = await waitForMailMatching({ to: customerEmail, body: prompt })
        expect(question.HTML).toContain(chat)
        expect(mailText(question)).toContain('Reply to this email')
        const headers = await getMailHeaders(question.ID)
        expect(header(headers, 'Auto-Submitted')).toBe('auto-replied')
        expect(header(headers, 'Message-ID')).toBeTruthy()
        const reply = await deliver(request, {
          from: customerEmail,
          to: header(headers, 'Reply-To')!,
          subject: question.Subject,
          inReplyTo: header(headers, 'Message-ID'),
          text: 'Hilltop\n-- \nVisitor\nOn Tuesday someone wrote:\n> ' + prompt,
        })
        expect(reply.status).toBe('ingested')
        await waitForRun(chat, workflowId, 'interrupted')
        expect(await attributeOf(chat, key)).toBeUndefined()
      }
    )
  }
)
