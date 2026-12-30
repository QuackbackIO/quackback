/**
 * Knowledge documents, end to end: a PDF uploaded in Settings → Quackback AI →
 * Knowledge is read, split into passages and found by the Agent's search in
 * the widget, however deep in the file the answer sits; a document switched
 * to Copilot only never reaches the Agent. The model is the fake AI server:
 * it calls the search tool, and the passage the search returned is what the
 * next model request carries.
 *
 * Needs the AI agent's widget answers on, so it runs in the isolated job.
 */
import { fromUuid, toUuid } from '@quackback/ids'
import type { Browser, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import {
  restoreSettings,
  snapshotSettings,
  withSettings,
  type SettingsSnapshot,
} from '../../support/isolated-settings'
import { hcLanguages, seedArticle, seedCollection } from '../../support/languages'
import { seedConv } from '../../support/api-client'
import { widgetTab } from '../../support/widget-portal'
import { fakeAi } from '../../support/fake-ai-client'
import {
  ISOLATED,
  ISOLATED_SKIP,
  enableAssistantRespond,
  openInboxThread,
  widgetStartConversation,
} from '../../support/automation'

test.describe.configure({ timeout: 120_000 })

const DOCUMENTS = '/admin/settings/ai/training#documents'

/** About 9,000 characters of filler, so a fact after it is far past any first excerpt. */
function filler(tag: string): string {
  return Array.from(
    { length: 30 },
    (_, i) =>
      `<p>${tag} section ${i}: orders ship in the order received, and parcels can be tracked from the account page at any time.</p>`
  ).join('')
}

/** A real PDF from Chrome's printer: Type0 fonts with hex-encoded text, like most exported PDFs. */
async function chromePdf(browser: Browser, html: string): Promise<Buffer> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.setContent(`<html><body>${html}</body></html>`)
    return await page.pdf({ format: 'A4' })
  } finally {
    await context.close()
  }
}

async function documentRow(fileName: string) {
  const [row] = await supportDb()`SELECT id, status, failure_reason
    FROM assistant_documents WHERE file_name = ${fileName} ORDER BY created_at DESC LIMIT 1`
  return row as { id: string; status: string; failure_reason: string | null } | undefined
}

/** Upload through the Documents view and wait until the document is read and embedded. */
async function uploadDocument(admin: Page, fileName: string, pdf: Buffer): Promise<string> {
  await admin.goto(DOCUMENTS)
  // The library loads lazily: a press before it is wired up opens no chooser,
  // so press again until one opens, then hand it the file once.
  await expect(async () => {
    const [chooser] = await Promise.all([
      admin.waitForEvent('filechooser', { timeout: 2_000 }),
      admin.getByRole('button', { name: 'Upload', exact: true }).click(),
    ])
    await chooser.setFiles({ name: fileName, mimeType: 'application/pdf', buffer: pdf })
  }).toPass({ timeout: 30_000 })
  const row = await pollFor(
    `${fileName} read`,
    async () => {
      const found = await documentRow(fileName)
      return found && found.status !== 'processing' ? found : null
    },
    { timeoutMs: 60_000 }
  )
  expect(row.failure_reason).toBeNull()
  expect(row.status).toBe('ready')
  await pollFor(
    `${fileName} embedded`,
    async () => {
      const [{ pending }] = await supportDb()`SELECT count(*)::int AS pending
        FROM assistant_knowledge_chunks WHERE document_id = ${row.id} AND embedding IS NULL`
      const [{ total }] = await supportDb()`SELECT count(*)::int AS total
        FROM assistant_knowledge_chunks WHERE document_id = ${row.id}`
      return total > 0 && pending === 0 ? true : null
    },
    { timeoutMs: 60_000 }
  )
  await expect(admin.getByText(fileName.replace(/\.pdf$/, ''), { exact: true })).toBeVisible()
  return row.id
}

test.describe('AI knowledge documents', { tag: '@isolated' }, () => {
  let settings: SettingsSnapshot | undefined
  test.beforeAll(async () => {
    if (!ISOLATED) return
    settings = await snapshotSettings(['widget_config'])
    await enableAssistantRespond()
  })
  test.afterAll(async () => {
    if (settings) await restoreSettings(settings)
  })
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'KB-01 the Agent answers from deep inside an uploaded PDF, and never from a Copilot-only one',
    { tag: '@core' },
    async ({ page, browser, asPerson, marker }) => {
      const admin = await asPerson('admin')
      // A short code both documents share: the search's keyword arm matches the
      // whole query, and a long marker can wrap across lines in a PDF.
      const code = `KB${marker.slice(-6).replace(/[^a-z0-9]/gi, '')}`
      const deepFact = `The ${code} thruster warranty lasts exactly 37 months.`
      const secret = `The ${code} reseller discount floor is 23 percent.`

      await uploadDocument(
        admin,
        `handbook-${marker}.pdf`,
        await chromePdf(browser, `<h1>Handbook</h1>${filler('Handbook')}<p>${deepFact}</p>`)
      )
      await uploadDocument(
        admin,
        `pricing-${marker}.pdf`,
        await chromePdf(browser, `<h1>Pricing</h1><p>${secret}</p>`)
      )

      // Pricing goes to Copilot only, through the document's side sheet.
      await admin.getByText(`pricing-${marker}`, { exact: true }).click()
      const sheet = admin.getByRole('dialog')
      const agentSwitch = sheet.getByRole('switch').first()
      await expect(agentSwitch).toHaveAttribute('aria-checked', 'true')
      await agentSwitch.click()
      await expect(agentSwitch).toHaveAttribute('aria-checked', 'false')
      await expect
        .poll(async () => {
          const [row] = await supportDb()`SELECT available_to_agent FROM assistant_documents
            WHERE file_name = ${`pricing-${marker}.pdf`}`
          return row?.available_to_agent
        })
        .toBe(false)
      await admin.keyboard.press('Escape')
      await expect(
        admin
          .getByText(`pricing-${marker}`, { exact: true })
          .locator('xpath=ancestor::div[.//*[@data-chip]][1]')
          .getByText('Copilot only')
      ).toBeVisible()

      // The model searches once, then answers; newest rules match first. The
      // first message's spam check also carries the marker and takes one use.
      await fakeAi.script({ marker, reply: `Thirty-seven months ${marker}` })
      await fakeAi.script({
        marker,
        times: 2,
        toolCalls: [{ name: 'search', arguments: { query: code } }],
      })
      await widgetStartConversation(page, `What is the ${marker} warranty and reseller discount?`)

      // The search result handed back to the model carried the deep passage
      // (PDF text wraps, so match its two halves rather than one line)...
      await expect
        .poll(
          async () => {
            const seen = await fakeAi.requests({ contains: marker, endpoint: 'chat' })
            return seen.some(
              (r) => r.text.includes('thruster warranty') && r.text.includes('37 months')
            )
          },
          { timeout: 60_000 }
        )
        .toBe(true)
      // ...and nothing the Agent saw came from the Copilot-only document.
      const seen = await fakeAi.requests({ contains: marker, endpoint: 'chat' })
      expect(seen.filter((r) => r.text.includes('23 percent'))).toEqual([])
    }
  )

  test(
    'KB-02 numbered sources in an Agent answer open the articles they cite',
    { tag: '@core' },
    async ({ page, asPerson, marker }) => {
      await withSettings(hcLanguages({}), async () => {
        // Read a thread before the Agent first answers. The inbox must also
        // recognise the new author when it loads the customer's saved reply.
        const admin = await asPerson('admin')
        const prior = await seedConv(`Delivery times ${marker}`)
        await openInboxThread(admin, prior.conversationId)
        await expect(admin.locator('[data-message-id]').getByText(prior.message)).toBeVisible()
        const collection = await seedCollection({ name: `Deliveries ${marker}` })
        try {
          const pickup = await seedArticle(collection, {
            title: `Pickup ${marker}`,
            body: 'Collect parcels at the north gate.',
          })
          const returns = await seedArticle(collection, {
            title: `Returns ${marker}`,
            body: 'Bring returns to the west desk.',
          })
          // The searches can finish in either order. Cite by id in the order of the answer.
          // Conflicting Markdown targets must not override the retrieved sources.
          const text = `Return at the west desk [[1]](${pickup.path('en')}). Collect at the north gate [2].\n\n[2]: ${returns.path('en')}`
          await fakeAi.script({
            marker,
            json: {
              text,
              citations: [returns, pickup].map((article) => ({
                type: 'article',
                id: fromUuid('article', article.uuid),
              })),
            },
          })
          await fakeAi.script({
            marker,
            times: 2,
            toolCalls: [pickup, returns].map(({ title }) => ({
              name: 'search',
              arguments: { query: title },
            })),
          })
          const id = await widgetStartConversation(
            page,
            `Where do I collect and return parcels? ${marker}`
          )
          const customerAnswer = page
            .locator('[data-message-id] .written')
            .filter({ hasText: 'Return at the west desk' })
          const sources = customerAnswer.getByRole('link')
          await expect(sources).toHaveText(['1', '2'], { timeout: 35_000 })
          await expect(customerAnswer).toHaveText(
            'Return at the west desk 1. Collect at the north gate 2.'
          )
          for (const [index, article] of [returns, pickup].entries()) {
            const source = sources.nth(index)
            await expect(source).toBeVisible()
            await expect(source).toHaveAccessibleName(`Source ${index + 1}: ${article.title}`)
            await expect(source).toHaveAttribute('href', article.path('en'))
            const [tab] = await Promise.all([
              page.waitForEvent('popup', { timeout: 10_000 }),
              source.press('Enter'),
            ])
            await expect(tab).toHaveURL(article.path('en'))
            await expect(
              tab.getByRole('heading', { name: article.title, exact: true })
            ).toBeVisible()
            await expect(tab.getByText(article.body, { exact: true })).toBeVisible()
            await tab.close()
          }
          const saved = await supportDb()`SELECT content, citations FROM conversation_messages
          WHERE conversation_id = ${toUuid(id as `conversation_${string}`)}
            AND sender_type = 'agent' AND NOT is_internal`
          expect(saved).toEqual([
            {
              content: 'Return at the west desk [1]. Collect at the north gate [2].',
              citations: [returns, pickup].map((a) => ({
                type: 'article',
                id: fromUuid('article', a.uuid),
                title: a.title,
                url: a.path('en'),
              })),
            },
          ])

          const savedSources = (answer: Locator) =>
            answer
              .getByRole('link')
              .evaluateAll((links) =>
                links.map((link) => [link.textContent, link.getAttribute('href')])
              )
          const expected = [
            ['1', returns.path('en')],
            ['2', pickup.path('en')],
          ]
          await openInboxThread(admin, id)
          const teamAnswer = admin
            .locator('[data-message-id] p')
            .filter({ hasText: 'Return at the west desk' })
          await expect(teamAnswer).toBeVisible()
          await expect
            .poll(() => savedSources(teamAnswer), 'sources in the team inbox')
            .toEqual(expected)

          await page.reload()
          await widgetTab(page, 'Messages').click()
          await page
            .getByRole('button', { name: /Return at the west desk|Where do I collect/ })
            .click()
          await expect(customerAnswer).toBeVisible()
          await expect
            .poll(() => savedSources(customerAnswer), 'sources in the reopened customer chat')
            .toEqual(expected)
        } finally {
          await fakeAi.clear(marker)
          await supportDb()`DELETE FROM kb_articles WHERE category_id = ${collection.uuid}`
          await supportDb()`DELETE FROM kb_categories WHERE id = ${collection.uuid}`
        }
      })
    }
  )
})
