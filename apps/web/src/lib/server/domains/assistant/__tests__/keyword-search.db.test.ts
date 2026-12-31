/**
 * Real-DB coverage for the assistant's word search, the keyword arm every
 * knowledge source uses with no embedding model (`../keyword-search`).
 *
 * The embedding provider returns null throughout, as on a self-hosted
 * workspace with no embedding model, so every query here runs on the keyword
 * path alone. The words are invented so no other row in the test database
 * can match them.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: vi.fn().mockResolvedValue(null),
}))

import {
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantSnippets,
  assistantWebSources,
  changelogEntries,
} from '@/lib/server/db'
import type { AssistantDocumentId } from '@quackback/ids'
import { retrieveAssistantDocuments } from '../documents-retrieval'
import { KEYWORD_PASSAGE_SHORTLIST } from '../keyword-search'
import { retrieveWebSources } from '../web-sources-retrieval'
import { retrieveSnippets } from '../snippets-retrieval'
import { retrieveChangelogEntries } from '../changelog-retrieval'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

/** A ready document with one passage; returns its id. */
async function document(
  title: string,
  passage: string,
  flags: { agent: boolean; copilot: boolean } = { agent: true, copilot: true }
): Promise<string> {
  const [doc] = await testDb
    .insert(assistantDocuments)
    .values({
      title,
      fileName: 'manual.pdf',
      mimeType: 'application/pdf',
      content: passage,
      availableToAgent: flags.agent,
      availableToCopilot: flags.copilot,
    })
    .returning({ id: assistantDocuments.id })
  await testDb
    .insert(assistantKnowledgeChunks)
    .values({ documentId: doc.id, ordinal: 0, content: passage })
  return doc.id
}

/** An enabled web page with one passage; returns its id. */
async function webPage(
  title: string,
  passage: string,
  flags: { agent: boolean; copilot: boolean } = { agent: true, copilot: true }
): Promise<string> {
  const [page] = await testDb
    .insert(assistantWebSources)
    .values({
      url: `https://example.com/${encodeURIComponent(title)}`,
      title,
      content: passage,
      fetchedAt: new Date(),
      availableToAgent: flags.agent,
      availableToCopilot: flags.copilot,
    })
    .returning({ id: assistantWebSources.id })
  await testDb
    .insert(assistantKnowledgeChunks)
    .values({ webSourceId: page.id, ordinal: 0, content: passage })
  return page.id
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

const ROUTER_FACT =
  'To restart the zephyrine router, hold its quorbit button for thirty seconds until the lamp blinks.'

describe.skipIf(!fixture.available)('word search with no embedding model', () => {
  beforeEach(async () => {
    await fixture.begin()
  })
  afterEach(async () => {
    await fixture.rollback()
  })
  afterAll(async () => {
    await fixture.close()
  })

  describe('knowledge documents', () => {
    it('finds a passage whose words are scattered, not the question verbatim', async () => {
      const id = await document('Hardware manual', ROUTER_FACT)

      const rows = await retrieveAssistantDocuments(
        'How long do I hold the quorbit button on my zephyrine router?',
        'public'
      )

      expect(ids(rows)).toEqual([id])
      expect(rows[0].score).toBeGreaterThan(0)
      expect(rows[0].excerpt).toContain('quorbit button')
    })

    it('ranks the passage with more of the question words first', async () => {
      const one = await document('Lamp notes', 'The zephyrine lamp is green when idle.')
      const three = await document('Restart notes', ROUTER_FACT)
      const two = await document('Button notes', 'The zephyrine quorbit button is on the back.')

      const rows = await retrieveAssistantDocuments('zephyrine quorbit restart', 'public')

      expect(ids(rows)).toEqual([three, two, one])
      expect(rows[0].score).toBeGreaterThan(rows[1].score)
      expect(rows[1].score).toBeGreaterThan(rows[2].score)
    })

    it('a long manual whose every passage has more of the words never crowds out another document', async () => {
      const manual = await document('Zephyrine manual', 'The zephyrine quorbit restart, part 0.')
      await testDb.insert(assistantKnowledgeChunks).values(
        Array.from({ length: KEYWORD_PASSAGE_SHORTLIST + 10 }, (_, i) => ({
          documentId: manual as AssistantDocumentId,
          ordinal: i + 1,
          content: `The zephyrine quorbit restart, part ${i + 1}.`,
        }))
      )
      const other = await document('Lamp notes', 'The zephyrine quorbit lamp is green.')

      const rows = await retrieveAssistantDocuments('zephyrine quorbit restart', 'public')

      expect(ids(rows)).toEqual([manual, other])
    })

    it('matches a word as a prefix: restart finds restarting', async () => {
      const id = await document('Lifecycle', 'Restarting the zephyrine takes a minute.')
      expect(ids(await retrieveAssistantDocuments('restart', 'public'))).toEqual([id])
    })

    it('ignores common words, and one incidental word of a longer question', async () => {
      await document('Garden', 'Where is the garden hose in winter?')
      await document('Lamp', 'The zephyrine lamp is green.')

      // Only common words match the garden passage; one of five words matches the lamp.
      const rows = await retrieveAssistantDocuments(
        'where is the quorbit kalibrator manual for zephyrine routers',
        'public'
      )
      expect(rows).toEqual([])
    })

    it('never reads % or _ in the question as a wildcard', async () => {
      await document('Billing', 'Every invoice lists the billing period.')

      // As LIKE patterns each of these matches the passage; as words, no word
      // left is in it.
      expect(await retrieveAssistantDocuments('%illing', 'public')).toEqual([])
      expect(await retrieveAssistantDocuments('b_lling', 'public')).toEqual([])
      expect(await retrieveAssistantDocuments('%', 'public')).toEqual([])
      expect(await retrieveAssistantDocuments('_', 'public')).toEqual([])
    })

    it('reads tsquery operators and quotes in the question as plain separators', async () => {
      const id = await document('Hardware manual', ROUTER_FACT)
      await document('Unrelated', 'Where the garden hose goes in winter.')

      const plain = ids(await retrieveAssistantDocuments('zephyrine', 'public'))
      expect(plain).toEqual([id])
      for (const noisy of [
        `zephyrine & | ! : ' " ( ) <-> * \\`,
        `!zephyrine`,
        `zephyrine:*`,
        `'zephyrine'`,
        `"zephyrine`,
        `zephyrine') OR 1=1 --`,
        `zephyrine & !`,
      ]) {
        expect(ids(await retrieveAssistantDocuments(noisy, 'public'))).toEqual(plain)
      }
      // A question with no words at all matches nothing, and does not throw.
      expect(await retrieveAssistantDocuments(`& | ! : ' " ( )`, 'public')).toEqual([])
    })

    it('never returns a Copilot-only passage to the Agent', async () => {
      const copilotOnly = await document('Internal runbook', ROUTER_FACT, {
        agent: false,
        copilot: true,
      })
      const agentOnly = await document('Public manual', 'The zephyrine quorbit is blue.', {
        agent: true,
        copilot: false,
      })

      const agent = await retrieveAssistantDocuments('zephyrine quorbit', 'public')
      expect(ids(agent)).toEqual([agentOnly])

      const copilot = await retrieveAssistantDocuments('zephyrine quorbit', 'team')
      expect(ids(copilot)).toEqual([copilotOnly])
    })

    it('matches a word in the document title', async () => {
      const id = await document('Zephyrine handbook', 'Chapter one covers the basics.')
      expect(ids(await retrieveAssistantDocuments('zephyrine', 'public'))).toEqual([id])
    })

    it('finds a document with no passages yet, whole-row', async () => {
      const [doc] = await testDb
        .insert(assistantDocuments)
        .values({
          title: 'Old upload',
          fileName: 'old.pdf',
          mimeType: 'application/pdf',
          content: ROUTER_FACT,
        })
        .returning({ id: assistantDocuments.id })
      const rows = await retrieveAssistantDocuments('quorbit zephyrine lamp', 'public')
      expect(ids(rows)).toEqual([doc.id])
      expect(rows[0].score).toBeGreaterThan(0)
    })
  })

  describe('web pages', () => {
    it('finds and ranks scattered words, and keeps Copilot-only pages from the Agent', async () => {
      const best = await webPage('Router help', ROUTER_FACT)
      const weaker = await webPage('Lamp help', 'The zephyrine lamp is green.')
      const hidden = await webPage('Internal router help', ROUTER_FACT, {
        agent: false,
        copilot: true,
      })

      const agent = await retrieveWebSources('how do I restart the zephyrine router', 'public')
      expect(ids(agent)).toEqual([best, weaker])
      expect(agent[0].score).toBeGreaterThan(agent[1].score)

      const team = await retrieveWebSources('how do I restart the zephyrine router', 'team')
      expect(ids(team)).toContain(hidden)

      expect(await retrieveWebSources('%ephyrine', 'public')).toEqual([])
    })
  })

  describe('Q&A snippets', () => {
    it('finds scattered words, ranks by them, and keeps Copilot-only snippets from the Agent', async () => {
      const [best] = await testDb
        .insert(assistantSnippets)
        .values({
          title: 'Restarting the router',
          content: ROUTER_FACT,
          availableToAgent: true,
          availableToCopilot: true,
        })
        .returning({ id: assistantSnippets.id })
      const [weaker] = await testDb
        .insert(assistantSnippets)
        .values({
          title: 'Lamp colours',
          content: 'The zephyrine lamp is green.',
          availableToAgent: true,
          availableToCopilot: true,
        })
        .returning({ id: assistantSnippets.id })
      const [hidden] = await testDb
        .insert(assistantSnippets)
        .values({
          title: 'Internal',
          content: ROUTER_FACT,
          availableToAgent: false,
          availableToCopilot: true,
        })
        .returning({ id: assistantSnippets.id })

      const agent = await retrieveSnippets('how do I restart the zephyrine router', 'public')
      expect(ids(agent)).toEqual([best.id, weaker.id])
      expect(agent[0].score).toBeGreaterThan(agent[1].score)

      const team = await retrieveSnippets('how do I restart the zephyrine router', 'team')
      expect(ids(team)).toContain(hidden.id)

      expect(await retrieveSnippets('_ephyrine', 'team')).toEqual([])
    })
  })

  describe('changelog', () => {
    it('finds and ranks an entry by scattered words', async () => {
      const [best] = await testDb
        .insert(changelogEntries)
        .values({ title: 'Router restarts', content: ROUTER_FACT })
        .returning({ id: changelogEntries.id })
      const [weaker] = await testDb
        .insert(changelogEntries)
        .values({ title: 'Lamp', content: 'The zephyrine lamp is now green.' })
        .returning({ id: changelogEntries.id })

      const rows = await retrieveChangelogEntries('can I restart the zephyrine router', 'team')
      expect(ids(rows)).toEqual([best.id, weaker.id])
      expect(rows[0].score).toBeGreaterThan(rows[1].score)

      expect(await retrieveChangelogEntries('%ephyrine', 'team')).toEqual([])
    })
  })

  describe('languages written without spaces', () => {
    // Each passage holds the question's words mid-sentence, run together
    // with the rest of the text as these languages are written.
    const cases = [
      {
        language: 'Chinese',
        question: '如何申请退款？',
        passage: '如果您需要退款请在设置页面提交退款申请我们会在三天内处理。',
      },
      {
        language: 'Japanese',
        question: 'パスワードをリセットする方法',
        passage: 'アカウントのパスワードは設定画面からリセットできます。',
      },
      {
        language: 'Thai',
        question: 'รีเซ็ตรหัสผ่านบัญชี',
        passage: 'คุณสามารถรีเซ็ตรหัสผ่านได้จากหน้าการตั้งค่าบัญชี',
      },
    ]

    for (const { language, question, passage } of cases) {
      it(`finds a ${language} answer in every knowledge source`, async () => {
        const doc = await document('Manual', passage)
        const page = await webPage('Help', passage)
        const [snippet] = await testDb
          .insert(assistantSnippets)
          .values({
            title: 'Answer',
            content: passage,
            availableToAgent: true,
            availableToCopilot: true,
          })
          .returning({ id: assistantSnippets.id })
        const [entry] = await testDb
          .insert(changelogEntries)
          .values({ title: 'Update', content: passage })
          .returning({ id: changelogEntries.id })

        expect(ids(await retrieveAssistantDocuments(question, 'public'))).toEqual([doc])
        expect(ids(await retrieveWebSources(question, 'public'))).toEqual([page])
        expect(ids(await retrieveSnippets(question, 'public'))).toEqual([snippet.id])
        expect(ids(await retrieveChangelogEntries(question, 'team'))).toEqual([entry.id])
      })
    }

    it('finds a document with no passages yet by its Chinese words, whole-row', async () => {
      const [doc] = await testDb
        .insert(assistantDocuments)
        .values({
          title: '退款说明',
          fileName: 'refunds.pdf',
          mimeType: 'application/pdf',
          content: cases[0].passage,
        })
        .returning({ id: assistantDocuments.id })
      expect(ids(await retrieveAssistantDocuments(cases[0].question, 'public'))).toEqual([doc.id])
    })

    it('finds passages by either kind of word in a mixed Latin and Chinese question', async () => {
      const latinDoc = await document('Exports', 'Export every zephyrine record as CSV.')
      const chineseDoc = await document('导出', '您可以在设置页面导出文件。')
      const latinPage = await webPage('Exports', 'Export every zephyrine record as CSV.')
      const chinesePage = await webPage('导出', '您可以在设置页面导出文件。')
      const question = 'export CSV 如何导出文件'

      expect(ids(await retrieveAssistantDocuments(question, 'public')).sort()).toEqual(
        [latinDoc, chineseDoc].sort()
      )
      expect(ids(await retrieveWebSources(question, 'public')).sort()).toEqual(
        [latinPage, chinesePage].sort()
      )
    })

    it('matches a Chinese word in the document or page title', async () => {
      const doc = await document('退款政策说明', 'Chapter one covers the basics.')
      const page = await webPage('退款政策说明', 'Chapter one covers the basics.')
      expect(ids(await retrieveAssistantDocuments('退款', 'public'))).toEqual([doc])
      expect(ids(await retrieveWebSources('退款', 'public'))).toEqual([page])
    })

    it('ranks the passage with more of the words first', async () => {
      const one = await document('Rules', 'パスワードは八文字以上です。')
      const three = await document(
        'Reset',
        'アカウントのパスワードは設定画面からリセットできます。'
      )

      const rows = await retrieveAssistantDocuments('アカウントのパスワードをリセット', 'public')

      expect(ids(rows)).toEqual([three, one])
      expect(rows[0].score).toBeGreaterThan(rows[1].score)
    })

    it('a passage sharing only particles with the question is not a hit', async () => {
      await document('Other', 'それをする時です。')
      expect(await retrieveAssistantDocuments('パスワードをリセットする', 'public')).toEqual([])
      expect(await retrieveAssistantDocuments('これはそれです', 'public')).toEqual([])
    })
  })
})
