import { expect, test } from '../../support/fixtures'
import {
  attributeOf,
  createAttributeDefinition,
  doc,
  emailConversation,
  identifiedWidgetConversation,
  markerChain,
  runEventKinds,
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

test(
  'workflow messages reach the mailbox only after the customer leaves Messenger',
  { tag: '@core' },
  async ({ browser, playwright, newTeammate, marker, customerEmail }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const context = await browser.newContext()
    try {
      const { widget, conversationId } = await identifiedWidgetConversation(
        await context.newPage(),
        { id: marker, email: customerEmail, name: 'Visitor' },
        marker
      )
      const visitor = await principalForUserEmail(customerEmail)
      await waitForVisitorPresence(visitor, true)
      await withWorkflows(
        [
          {
            name: 'Directions ' + marker,
            class: 'customer_facing',
            live: true,
            triggerType: 'conversation.priority_changed',
            triggerSettings: {
              audience: {
                field: 'person.email',
                op: 'eq',
                value: 'unused-' + marker + '@example.test',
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
          await fnOk(admin, 'runWorkflowManuallyFn', { workflowId, conversationId })
          await waitForRun(conversationId, workflowId, 'done')
          await expect(widget.getByText('Where to? ' + marker)).toBeVisible()
          expect(await mailTo(customerEmail)).toHaveLength(0)
          await context.close()
          await waitForVisitorPresence(visitor, false)
          const offline = await seedConversation({
            visitorPrincipalUuid: visitor,
            subject: 'Travel ' + marker,
          })
          await fnOk(admin, 'runWorkflowManuallyFn', { workflowId, conversationId: offline.id })
          await waitForRun(offline.id, workflowId, 'done')
          const mail = await waitForMailMatching({ to: customerEmail, body: 'Where to? ' + marker })
          expect(mailText(mail)).toMatch(/Welcome .*Where to\?/)
          expect(mail.HTML).toContain(offline.id)
          expect(await mailTo(customerEmail)).toHaveLength(1)
        }
      )
    } finally {
      await context.close()
      await admin.dispose()
    }
  }
)

test(
  'a customer answers the current workflow question by email',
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
        const run = await waitForRun(chat, workflowId, 'done')
        await waitForMailMatching({ to: customerEmail, body: 'Safe travels ' + marker })
        expect(await attributeOf(chat, key)).toMatchObject({ v: 'Hilltop', src: 'customer' })
        expect(
          (await runEventKinds(run.id)).filter((kind) => kind === 'block_engaged')
        ).toHaveLength(1)
      }
    )
  }
)
