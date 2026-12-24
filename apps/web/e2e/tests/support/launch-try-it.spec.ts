/**
 * "Try it" for Support in the launch plan: the owner sends a test Messenger
 * message as their test customer, watches the AI agent answer it, and
 * replies from the inbox. The AI step finishes on that real answer, the
 * Messenger step on the owner's reply, and neither is the module's first
 * customer.
 *
 * Journey: INT-ON-28 (the other modules: tests/platform/launch-try-it.spec.ts).
 *
 * `@isolated`: it turns the AI agent's answers on, rewrites the setup state
 * (withSetupState, always put back) and keeps the workspace's own customer
 * conversations out of sight while it runs, so Support still waits on its
 * first customer.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { ISOLATED, ISOLATED_SKIP, replyInInbox } from '../../support/automation'
import { isolatedSettingsBaseline, withSettings } from '../../support/isolated-settings'
import { SUPPORT_PEOPLE } from '../../support/people'
import { withSetupState } from '../../product/platform'
import { waitForHydration } from '../../utils/helpers'

test.describe.configure({ timeout: 120_000 })

const baseline = isolatedSettingsBaseline()
test.beforeEach(async () => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
  await baseline.apply()
})
test.afterEach(() => baseline.restore())

/** Screens for a person to look over: TRY_IT_SHOTS=<dir> saves each one there. */
async function shot(page: Page, name: string) {
  const dir = process.env.TRY_IT_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` })
}

const TEST_MESSAGE = 'I’m new here. How do I get started?'

async function stamps(): Promise<Record<string, string>> {
  const [row] = await supportDb()<
    { setup_state: string }[]
  >`SELECT setup_state FROM settings LIMIT 1`
  return JSON.parse(row?.setup_state ?? '{}').activationMilestones?.tried ?? {}
}

/**
 * Run `body` with the workspace's customer conversations marked as test data,
 * which no first customer counts, and unmark exactly those afterwards.
 */
async function withoutCustomerConversations<T>(body: () => Promise<T>): Promise<T> {
  const sql = supportDb()
  const hidden = await sql<{ id: string }[]>`
    UPDATE conversations
    SET custom_attributes = COALESCE(custom_attributes, '{}'::jsonb) || '{"test": "true"}'::jsonb
    WHERE COALESCE(custom_attributes ->> 'test', 'false') <> 'true'
    RETURNING id`
  try {
    return await body()
  } finally {
    await sql`UPDATE conversations SET custom_attributes = custom_attributes - 'test'
      WHERE id = ANY(${hidden.map((row) => row.id)}::uuid[])`
  }
}

/** The admin's test customer's conversations go, as Delete test conversations does. */
async function removeTestConversations() {
  const sql = supportDb()
  await sql`
    DELETE FROM conversations WHERE visitor_principal_id IN (
      SELECT p.id FROM principal p
      JOIN principal o ON o.id = p.test_owner_principal_id
      JOIN "user" u ON u.id = o.user_id
      WHERE u.email = ${SUPPORT_PEOPLE.admin.email})`
}

const card = (page: Page) => page.getByTestId('launch-plan-card')
const row = (page: Page, step: string) => card(page).locator(`li[data-step="${step}"]`)

async function openSupportTab(page: Page) {
  await page.goto('/admin')
  await expect(card(page)).toBeVisible()
  await waitForHydration(card(page).getByRole('tab').first())
  await card(page)
    .getByRole('tab', { name: /Support/ })
    .click()
}

test(
  'INT-ON-28 a test message gets the AI agent’s answer and the owner’s reply, and is never the first customer',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson, marker }) => {
    await fakeAi.script({ marker: TEST_MESSAGE, reply: `Welcome aboard! Start here ${marker}` })
    try {
      await withSettings(
        {
          widget_config: {
            'messenger.assistant.enabled': true,
            'messenger.assistant.respond': true,
          },
        },
        () =>
          withSetupState(
            (state) => ({
              ...state,
              goals: ['customer_support'],
              useCase: 'customer_support',
              taskResolutions: {},
              activationMilestones: {},
            }),
            () =>
              withoutCustomerConversations(async () => {
                const admin = await asPerson('admin')
                await openSupportTab(admin)
                // Trying it comes first: nothing to install, nothing to wait for.
                const tryRow = row(admin, 'try-messenger')
                await expect(tryRow).toHaveAttribute('data-state', 'current')
                await expect(tryRow).toContainText('Tests never count as a real customer')
                await expect(row(admin, 'set-up-quinn')).toContainText('See the AI agent answer')
                await shot(admin, '11-support-try')

                await tryRow.getByRole('button', { name: 'Send a test message' }).click()
                await expect(admin).toHaveURL(/\/admin\/inbox\?.*view=test/)
                const conversationId = new URL(admin.url()).searchParams.get('i')!
                expect(conversationId).toMatch(/^conversation_/)
                await expect(admin.getByText(TEST_MESSAGE).first()).toBeVisible()
                // The AI agent answers the test customer, live.
                await expect(
                  admin.getByText(`Welcome aboard! Start here ${marker}`).first()
                ).toBeVisible({
                  timeout: 45_000,
                })
                await shot(admin, '12-support-answered')
                await pollFor(
                  'the AI answer stamp',
                  async () => (await stamps()).agentAnswered ?? null
                )

                await openSupportTab(admin)
                await expect(row(admin, 'set-up-quinn')).toHaveAttribute('data-state', 'done')
                const replyRow = row(admin, 'try-messenger')
                await expect(replyRow).toContainText('Reply to your test message')
                await shot(admin, '13-support-sent')

                // The step finishes on the owner's own reply.
                await replyInInbox(admin, conversationId, `Thanks for trying us ${marker}`)
                await pollFor(
                  'the reply stamp',
                  async () => (await stamps()).supportReplied ?? null
                )
                await shot(admin, '14-support-replied')
                await openSupportTab(admin)
                await expect(row(admin, 'try-messenger')).toHaveAttribute('data-state', 'done')
                await expect(row(admin, 'first-win')).not.toHaveAttribute('data-state', 'done')
                await shot(admin, '15-support-done')
              })
          )
      )
    } finally {
      await removeTestConversations()
      await fakeAi.clear(TEST_MESSAGE)
    }
  }
)
