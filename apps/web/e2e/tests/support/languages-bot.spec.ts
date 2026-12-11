/**
 * Workflow messages in the customer's language (area LANG-BOT): a workflow
 * sends its messages and buttons in the visitor's language while Conversations
 * are translated and the language is supported, keeps each button's branch,
 * shows teammates the original, falls back to the original when the AI
 * fails, puts a person's chosen language before the Messenger's, and keeps
 * the Messenger's variant (zh-tw, pt-br) when detection names only the
 * language.
 *
 * The fake AI answers each block's translation by a word only that block
 * carries (`ask-<marker>`, `bill-<marker>`). The workspace's main language is
 * English.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import type { FrameLocator, Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { fakeAi } from '../../support/fake-ai-client'
import { supportDb } from '../../support/db'
import {
  ISOLATED,
  conversationRow,
  conversationWithMessage,
  doc,
  markerChain,
  messagesOf,
  openInboxThread,
  waitForRun,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { WIDGET_BASELINE, withSettings } from '../../support/isolated-settings'
import { catalogue, snap } from '../../support/languages'
import { mintCustomer, openWidget, signSsoToken, widgetSecret } from '../../support/widget-portal'
import { setPersonLanguage } from '../../support/languages-people'

/** Ask with two buttons, then one message per button. */
function welcome(marker: string): WorkflowSpec {
  return {
    name: `Welcome ${marker}`,
    class: 'customer_facing',
    triggerType: 'message.created',
    live: true,
    graph: markerChain(
      marker,
      [
        {
          id: 'ask',
          type: 'reply_buttons',
          body: doc(`How can we help ask-${marker}?`),
          options: [
            { key: 'billing', label: 'Billing' },
            { key: 'bug', label: 'Something broke' },
          ],
          allowTyping: false,
        },
        { id: 'billing', type: 'message', body: doc(`The billing team is on it bill-${marker}`) },
        { id: 'bug', type: 'message', body: doc(`The engineers are on it bug-${marker}`) },
      ],
      [
        { from: 'ask', to: 'billing', branch: 'billing' },
        { from: 'ask', to: 'bug', branch: 'bug' },
      ]
    ),
  }
}

/**
 * Runs with the welcome workflow live, and Conversations translated or not.
 * Quackback AI does not answer: the fake AI would answer it with a block's
 * translation, which is not a message of the workflow.
 */
function withWelcome<T>(
  marker: string,
  run: (workflowIds: string[]) => Promise<T>,
  { translate = true } = {}
): Promise<T> {
  return withSettings(
    {
      language_config: { mainLanguage: 'en', translateConversations: translate },
      help_center_config: {
        'locales.default': 'en',
        'locales.additional': ['fr', 'de', 'zh-tw', 'pt-br'],
      },
      widget_config: WIDGET_BASELINE,
    },
    () => withWorkflows([welcome(marker)], run)
  )
}

/** The messages the workflow sent. */
async function workflowMessages(conversationId: string, marker: string) {
  const messages = await messagesOf(conversationId)
  return messages.filter(
    (m) =>
      m.sender_type === 'agent' && /(?:ask|bill)-/.test(m.content) && m.content.includes(marker)
  )
}

/** Script the French (or German) answers for both blocks the billing path sends. */
async function scriptTranslations(marker: string, locale: 'fr' | 'de'): Promise<void> {
  const words =
    locale === 'fr'
      ? {
          ask: `Comment pouvons-nous vous aider ask-${marker} ?`,
          labels: ['Facturation', 'Quelque chose ne marche plus'],
          bill: `L'équipe facturation s'en occupe bill-${marker}`,
        }
      : {
          ask: `Wie können wir helfen ask-${marker}?`,
          labels: ['Abrechnung', 'Etwas ist kaputt'],
          bill: `Das Abrechnungsteam kümmert sich darum bill-${marker}`,
        }
  await fakeAi.script({ marker: `ask-${marker}`, json: { body: words.ask, labels: words.labels } })
  await fakeAi.script({ marker: `bill-${marker}`, json: { body: words.bill, labels: [] } })
}

/** Start a conversation in a widget whose words are in `locale`. */
async function startInWidget(widget: FrameLocator, locale: string, text: string): Promise<string> {
  const w = catalogue(locale)
  await widget
    .getByRole('button', { name: new RegExp(`^(?:\\d+ \\S+ )?${w['widget.shell.tab.messages']}$`) })
    .click()
  await widget
    .getByRole('button', { name: new RegExp(w['widget.messages.ask']) })
    .first()
    .click()
  const composer = widget.locator('.ProseMirror[contenteditable="true"]')
  await expect(composer).toBeVisible({ timeout: 15_000 })
  await composer.click()
  await composer.fill(text)
  await expect(async () => {
    if ((await composer.innerText()).includes(text)) {
      await widget
        .getByRole('button', { name: w['widget.messenger.send'], exact: true })
        .click({ timeout: 2_000 })
    }
    await conversationWithMessage(text, 4_000)
  }).toPass({ timeout: 30_000 })
  return conversationWithMessage(text)
}

async function blockTranslationRows(workflowId: string) {
  const rows = await supportDb()`SELECT locale, check_ok FROM workflow_block_translations
    WHERE workflow_id = ${toUuid(workflowId as `workflow_${string}`)} ORDER BY node_id`
  return rows.map((r) => ({ locale: r.locale as string, check_ok: r.check_ok as boolean }))
}

async function inboxShowsOriginal(page: Page, conversationId: string, original: string) {
  await openInboxThread(page, conversationId)
  const toggle = page.getByRole('button', { name: 'Translated to French · Show original' }).first()
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  await toggle.click()
  await expect(page.getByText(original).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Show translation' }).first()).toBeVisible()
}

/** A visitor whose Messenger speaks a variant, and the bare language detection names. */
const VARIANT_VISITORS = [
  {
    locale: 'zh-tw',
    detected: 'zh',
    says: '你好，我想問一下我這個月的帳單',
    ask: '我們可以怎麼幫您',
    labels: ['帳單', '有東西壞了'],
    bill: '帳單團隊正在處理',
  },
  {
    locale: 'pt-br',
    detected: 'pt',
    says: 'Olá, tenho uma dúvida sobre a minha fatura deste mês',
    ask: 'Como podemos ajudar',
    labels: ['Cobrança', 'Algo quebrou'],
    bill: 'A equipe de cobrança está cuidando disso',
  },
] as const

test.describe('LANG-BOT workflow messages in the customer language', () => {
  test.skip(!ISOLATED, 'changes the language settings; runs in support-isolated')
  test.describe.configure({ timeout: 180_000 })

  test(
    'LANG-BOT-1 a French visitor gets the message and buttons in French, a tap follows its branch, and the inbox shows the original',
    { tag: ['@isolated', '@core'] },
    async ({ page, asPerson, marker }) => {
      await scriptTranslations(marker, 'fr')
      await withWelcome(marker, async ([workflowId]) => {
        // The host page asks for French; the visitor writes too little to detect.
        const widget = await openWidget(page, { locale: 'fr' })
        const conversationId = await startInWidget(widget, 'fr', `Salut ${marker}`)

        await expect(
          widget.getByText(`Comment pouvons-nous vous aider ask-${marker} ?`).first()
        ).toBeVisible({ timeout: 30_000 })
        await expect(widget.getByRole('button', { name: 'Facturation', exact: true })).toBeVisible()
        await expect(
          widget.getByRole('button', { name: 'Quelque chose ne marche plus', exact: true })
        ).toBeVisible()
        await snap(page, 'lang-bot-1-widget-french')
        expect((await conversationRow(conversationId)).visitor_locale).toBe('fr')

        // A teammate has the thread open while the run waits on its buttons.
        const admin = await asPerson('admin')
        await openInboxThread(admin, conversationId)
        const toggles = admin.getByRole('button', { name: 'Translated to French · Show original' })
        await expect(toggles).toHaveCount(1, { timeout: 15_000 })

        await widget.getByRole('button', { name: 'Facturation', exact: true }).click()
        await expect(
          widget.getByText(`L'équipe facturation s'en occupe bill-${marker}`).first()
        ).toBeVisible({ timeout: 30_000 })
        await waitForRun(conversationId, workflowId, 'done')

        // The message the tap sent arrives live in the open thread, original included.
        await expect(toggles).toHaveCount(2, { timeout: 15_000 })
        await toggles.last().click()
        await expect(
          admin.getByText(`The billing team is on it bill-${marker}`).first()
        ).toBeVisible({ timeout: 10_000 })

        const messages = await messagesOf(conversationId)
        // The tap is stored as its key, echoed in French; the other branch never ran.
        const tap = messages.find((m) => m.sender_type === 'visitor' && m.content === 'Facturation')
        expect(tap?.metadata).toMatchObject({
          blockReply: { kind: 'buttons', buttonKey: 'billing' },
        })
        expect(messages.some((m) => m.content.includes(`bug-${marker}`))).toBe(false)
        const ask = messages.find((m) => m.content.includes(`ask-${marker}`))
        expect(ask?.metadata).toMatchObject({
          block: {
            kind: 'buttons',
            options: [
              { key: 'billing', label: 'Facturation' },
              { key: 'bug', label: 'Quelque chose ne marche plus' },
            ],
          },
          translatedFrom: {
            originalContent: `How can we help ask-${marker}?\n[Billing] [Something broke]`,
            sourceLocale: 'en',
            targetLocale: 'fr',
          },
        })
        // One translation per block, kept for the next French visitor.
        expect(await blockTranslationRows(workflowId)).toEqual([
          { locale: 'fr', check_ok: true },
          { locale: 'fr', check_ok: true },
        ])

        await inboxShowsOriginal(admin, conversationId, `How can we help ask-${marker}?`)
        await snap(admin, 'lang-bot-1-inbox-original')
      })
    }
  )

  test(
    'LANG-BOT-2 with the switch off a French visitor gets the main language and nothing is translated',
    { tag: ['@isolated', '@core'] },
    async ({ page, marker }) => {
      await scriptTranslations(marker, 'fr')
      await withWelcome(
        marker,
        async ([workflowId]) => {
          const widget = await openWidget(page, { locale: 'fr' })
          const conversationId = await startInWidget(widget, 'fr', `Salut ${marker}`)
          await expect(widget.getByText(`How can we help ask-${marker}?`).first()).toBeVisible({
            timeout: 30_000,
          })
          await expect(widget.getByRole('button', { name: 'Billing', exact: true })).toBeVisible()
          await waitForRun(conversationId, workflowId, 'waiting')
          expect(await fakeAi.requests({ contains: `ask-${marker}` })).toEqual([])
          expect(await blockTranslationRows(workflowId)).toEqual([])
        },
        { translate: false }
      )
    }
  )

  test(
    'LANG-BOT-3 when the AI fails the original is sent and the run continues',
    { tag: ['@isolated', '@core'] },
    async ({ page, marker }) => {
      await fakeAi.script({ marker: `ask-${marker}`, status: 500, error: 'provider down' })
      await fakeAi.script({ marker: `bill-${marker}`, status: 500, error: 'provider down' })
      await withWelcome(marker, async ([workflowId]) => {
        const widget = await openWidget(page, { locale: 'fr' })
        const conversationId = await startInWidget(widget, 'fr', `Salut ${marker}`)
        await expect(widget.getByText(`How can we help ask-${marker}?`).first()).toBeVisible({
          timeout: 45_000,
        })
        await fakeAi.waitForRequests({ contains: `ask-${marker}` })

        await widget.getByRole('button', { name: 'Billing', exact: true }).click()
        await expect(
          widget.getByText(`The billing team is on it bill-${marker}`).first()
        ).toBeVisible({ timeout: 45_000 })
        await waitForRun(conversationId, workflowId, 'done')
        await snap(page, 'lang-bot-3-original-on-failure')

        const sent = await workflowMessages(conversationId, marker)
        expect(sent).toHaveLength(2)
        for (const m of sent) expect(m.metadata?.translatedFrom).toBeUndefined()
        // A failed call is not kept: the next send tries again.
        expect(await blockTranslationRows(workflowId)).toEqual([])
      })
    }
  )

  test(
    "LANG-BOT-4 a person's chosen language wins over the Messenger's",
    { tag: ['@isolated', '@core'] },
    async ({ page, request, marker, customerEmail }) => {
      // The question goes out in French; the person then chooses German, and
      // the run's next message, resolved when it resumes, is in German.
      await fakeAi.script({
        marker: `ask-${marker}`,
        json: {
          body: `Comment pouvons-nous vous aider ask-${marker} ?`,
          labels: ['Facturation', 'Quelque chose ne marche plus'],
        },
      })
      await fakeAi.script({
        marker: `bill-${marker}`,
        json: { body: `Das Abrechnungsteam kümmert sich darum bill-${marker}`, labels: [] },
      })
      const customer = await mintCustomer({ email: customerEmail })
      const ssoToken = signSsoToken(
        { id: customer.email, email: customer.email },
        await widgetSecret(request)
      )
      await withWelcome(marker, async ([workflowId]) => {
        // The host page asks for French, so the Messenger speaks French.
        const widget = await openWidget(page, { ssoToken, locale: 'fr' })
        const conversationId = await startInWidget(widget, 'fr', `Salut ${marker}`)
        expect((await conversationRow(conversationId)).visitor_locale).toBe('fr')
        await expect(
          widget.getByText(`Comment pouvons-nous vous aider ask-${marker} ?`).first()
        ).toBeVisible({ timeout: 30_000 })
        await waitForRun(conversationId, workflowId, 'waiting')

        await setPersonLanguage(customer.userUuid, { chosen: 'de' })
        await widget.getByRole('button', { name: 'Facturation', exact: true }).click()
        await expect(
          widget.getByText(`Das Abrechnungsteam kümmert sich darum bill-${marker}`).first()
        ).toBeVisible({ timeout: 30_000 })
        await waitForRun(conversationId, workflowId, 'done')
        await snap(page, 'lang-bot-4-chosen-german')
        expect((await blockTranslationRows(workflowId)).map((r) => r.locale)).toEqual(['fr', 'de'])
      })
    }
  )
  for (const v of VARIANT_VISITORS) {
    test(
      `LANG-BOT-5 a ${v.locale} Messenger visitor whose writing is detected as ${v.detected} keeps getting ${v.locale}`,
      { tag: ['@isolated', '@core'] },
      async ({ page, marker }) => {
        // Detection reads the visitor's writing and names only the language.
        await fakeAi.script({ marker: `says-${marker}`, json: { language: v.detected } })
        await fakeAi.script({
          marker: `ask-${marker}`,
          json: { body: `${v.ask} ask-${marker}`, labels: [...v.labels] },
        })
        await fakeAi.script({
          marker: `bill-${marker}`,
          json: { body: `${v.bill} bill-${marker}`, labels: [] },
        })
        await withWelcome(marker, async ([workflowId]) => {
          const widget = await openWidget(page, { locale: v.locale })
          // Enough writing for detection to run before the first message.
          const conversationId = await startInWidget(widget, v.locale, `${v.says} says-${marker}`)
          await expect(widget.getByText(`${v.ask} ask-${marker}`).first()).toBeVisible({
            timeout: 30_000,
          })
          const row = await conversationRow(conversationId)
          expect(row.visitor_locale).toBe(v.locale)
          expect(row.detected_customer_language).toBe(v.detected)

          // The next message, resolved when the run resumes, stays in the variant.
          await widget.getByRole('button', { name: v.labels[0], exact: true }).click()
          await expect(widget.getByText(`${v.bill} bill-${marker}`).first()).toBeVisible({
            timeout: 30_000,
          })
          await waitForRun(conversationId, workflowId, 'done')
          await snap(page, `lang-bot-5-${v.locale}`)

          expect((await blockTranslationRows(workflowId)).map((r) => r.locale)).toEqual([
            v.locale,
            v.locale,
          ])
          const sent = await workflowMessages(conversationId, marker)
          expect(sent.map((m) => m.metadata?.translatedFrom?.targetLocale)).toEqual([
            v.locale,
            v.locale,
          ])
        })
      }
    )
  }
})
