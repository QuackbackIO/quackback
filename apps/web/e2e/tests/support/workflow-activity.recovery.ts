/** A subscriber can connect while several requests are still answering
 * the same customer. Check the widget after a full navigation so local
 * component state cannot stand in for a successful replay. */
import type { Page } from '@playwright/test'
import {
  doc,
  messagesOf,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { uuidOf } from '../../support/sla-csat'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(async ({ page }) => {
  await app.setup()
  await patchSettings({
    widget_config: { 'messenger.assistant.enabled': true, 'messenger.assistant.respond': true },
  })
  await page.setViewportSize({ width: 402, height: 822 })
})
test.afterEach(async () => {
  await app.teardown()
})

// A live menu defers the automatic answer to the worker. The email
// filter keeps the menu itself out of the widget conversation.
function emailOnly(marker: string): WorkflowSpec {
  return {
    name: 'Triage email ' + marker,
    class: 'customer_facing',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['email'] },
    live: true,
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'menu',
          type: 'reply_buttons',
          body: doc('Which team?'),
          allowTyping: false,
          options: [
            { key: 'billing', label: 'Billing' },
            { key: 'sales', label: 'Sales' },
          ],
        },
        { id: 'billing', type: 'message', body: doc('Billing support') },
        { id: 'sales', type: 'message', body: doc('Sales support') },
      ],
      edges: [
        { from: 'start', to: 'menu' },
        { from: 'menu', to: 'billing', branch: 'billing' },
        { from: 'menu', to: 'sales', branch: 'sales' },
      ],
    },
  }
}

function progress(page: Page) {
  return page.getByText(
    /^(Thinking|Searching the knowledge base|Reviewing the conversation)(…|\.\.\.)$/
  )
}

async function replies(chat: string) {
  return (await messagesOf(chat))
    .filter((m) => m.sender_type === 'agent' && !m.is_internal)
    .map((m) => m.content)
}

async function turns(chat: string, completed: number, running: number) {
  return pollFor(
    'the expected assistant requests to settle',
    async () => {
      const rows =
        await supportDb()`SELECT status FROM job_queue WHERE queue='workflow-assistant-turn'
      AND payload->>'conversationId'=${chat}`
      // A deferred check can finish before a replacement job answers.
      return rows.every((row) => row.status === 'succeeded' || row.status === 'running') &&
        rows.filter((row) => row.status === 'succeeded').length >= completed &&
        rows.filter((row) => row.status === 'running').length === running
        ? true
        : null
    },
    { timeoutMs: 25000 }
  )
}

for (const olderFinishes of [false, true]) {
  test(
    'reconnect while a new answer is pending (older request ' +
      (olderFinishes ? 'finished' : 'running') +
      ')',
    async ({ page, request, marker }) => {
      const reference = marker.slice(-8)
      const invoice = 'Where do I download invoice ' + reference + '?'
      const address = 'Can I change the address on ' + reference + '?'
      const vat = 'How can I change the VAT number on ' + reference + '?'
      const line = 'Open Billing, then choose Address.'
      const answer = 'Change the number in Tax Details.'
      try {
        await fakeAi.script({
          marker: invoice,
          reply: 'Choose Invoices in Billing.',
          holdAnswer: true,
        })
        await app.start(request)
        await withWorkflows([emailOnly(marker)], async () => {
          const chat = await widgetStartConversation(page, invoice)
          await fakeAi.waitForHeldAnswer(invoice)
          // A second answer supersedes the first, which is still in flight.
          await fakeAi.script({ marker: address, reply: line })
          await widgetSend(page, address)
          await expect(page.getByText(line, { exact: true }).first()).toBeVisible({
            timeout: 20000,
          })
          await turns(chat, 1, 1)

          await fakeAi.script({ marker: vat, reply: answer, holdAnswer: true })
          await widgetSend(page, vat)
          await fakeAi.waitForHeldAnswer(vat)
          await turns(chat, 1, 2)
          await expect(progress(page).first()).toBeVisible({ timeout: 10000 })
          if (olderFinishes) {
            await fakeAi.releaseAnswer(invoice)
            await turns(chat, 2, 1)
          }
          await expect(progress(page)).toHaveCount(1)
          expect(await replies(chat)).toEqual([line])
          await page.goto('/widget?c=' + encodeURIComponent(chat))
          await expect(page.getByText(line, { exact: true }).first()).toBeVisible({
            timeout: 15000,
          })
          await expect.soft(progress(page).first()).toBeVisible({ timeout: 5000 })

          await fakeAi.releaseAnswer(vat)
          await expect(page.getByText(answer, { exact: true }).first()).toBeVisible({
            timeout: 15000,
          })
          if (!olderFinishes) await fakeAi.releaseAnswer(invoice)
          await turns(chat, 3, 0)
          await expect(progress(page)).toHaveCount(0)
          expect(await replies(chat)).toEqual([line, answer])
          const sessions =
            await supportDb()`SELECT status FROM assistant_involvements WHERE conversation_id=${uuidOf(chat)}`
          expect(sessions.map((row) => row.status)).toEqual(['active'])
        })
      } finally {
        for (const prompt of [invoice, address, vat]) await fakeAi.clear(prompt)
      }
    }
  )
}
