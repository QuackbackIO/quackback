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
import type { Browser, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import {
  ISOLATED,
  ISOLATED_SKIP,
  enableAssistantRespond,
  widgetStartConversation,
} from '../../support/automation'

test.describe.configure({ timeout: 120_000 })

const DOCUMENTS = '/admin/settings/ai/knowledge?view=documents'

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
  test.beforeAll(async () => {
    if (ISOLATED) await enableAssistantRespond()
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
})
