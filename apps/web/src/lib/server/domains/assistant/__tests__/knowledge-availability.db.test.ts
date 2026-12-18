/**
 * Real-DB coverage for per-item availability in retrieval: which documents,
 * web pages and snippets each assistant surface can read.
 *
 * Every surface's ceiling comes from `resolveContentAudience`, exactly as a
 * turn gets it, and every source is queried on its keyword path (no query
 * embedding) and its semantic path (a query embedding that matches every row
 * equally). Each row is on the Agent, Copilot, both or neither; snippets also
 * carry legacy rows written before the flags, which must read exactly as
 * their audience did: 'public' everywhere, 'team' on teammate surfaces only,
 * 'internal' nowhere.
 *
 * The assertions are exact sets: a row on Copilot only that reached a widget,
 * email or workflow-step turn would show up here.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

import {
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantSnippets,
  assistantWebSources,
  eq,
} from '@/lib/server/db'
import { ASSISTANT_SURFACES, type AssistantSurface } from '@/lib/shared/assistant/surfaces'
import { resolveContentAudience } from '../audience'
import { sideForCeiling } from '../knowledge-availability'
import { snippetsKnowledgeSource } from '../snippets-retrieval'
import { documentsKnowledgeSource } from '../documents-retrieval'
import { webpageKnowledgeSource } from '../web-sources-retrieval'
import { retrieveKnowledge, type KnowledgeSource } from '../retrieval-sources'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ a: assistantDocuments.availableToAgent, s: assistantSnippets.availableToAgent })
      .from(assistantDocuments)
      .leftJoin(assistantSnippets, sql`false`)
      .limit(0)
  },
})

const QUERY = 'zebrafish'
const VECTOR = (() => {
  const v = new Array<number>(1536).fill(0)
  v[0] = 1
  return v
})()
const vectorSql = sql`${`[${VECTOR.join(',')}]`}::vector` as unknown as number[]

type Shape = 'both' | 'agent' | 'copilot' | 'neither'
const SHAPES: Record<Shape, { agent: boolean; copilot: boolean }> = {
  both: { agent: true, copilot: true },
  agent: { agent: true, copilot: false },
  copilot: { agent: false, copilot: true },
  neither: { agent: false, copilot: false },
}

const CUSTOMER_SURFACES = ['widget', 'email', 'workflow_step'] as const
const TEAM_SURFACES = ['copilot', 'slack', 'workspace'] as const

/** Seed every shape for every source; returns title -> id. */
async function seed(): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const [shape, flags] of Object.entries(SHAPES)) {
    const [snippet] = await testDb
      .insert(assistantSnippets)
      .values({
        title: `snippet ${shape}`,
        content: `About the ${QUERY}.`,
        // The legacy column says 'public' on purpose: the flags must win.
        audience: 'public',
        availableToAgent: flags.agent,
        availableToCopilot: flags.copilot,
        embedding: vectorSql,
      })
      .returning({ id: assistantSnippets.id })
    ids.set(`snippet ${shape}`, snippet.id)

    for (const chunked of [true, false]) {
      const title = `document ${shape} ${chunked ? 'passages' : 'whole'}`
      const [doc] = await testDb
        .insert(assistantDocuments)
        .values({
          title,
          fileName: 'f.pdf',
          mimeType: 'application/pdf',
          content: `All about the ${QUERY}.`,
          embedding: vectorSql,
          availableToAgent: flags.agent,
          availableToCopilot: flags.copilot,
        })
        .returning({ id: assistantDocuments.id })
      ids.set(title, doc.id)
      if (chunked) {
        await testDb.insert(assistantKnowledgeChunks).values({
          documentId: doc.id,
          ordinal: 0,
          content: `All about the ${QUERY}.`,
          embedding: vectorSql,
        })
      }

      const pageTitle = `page ${shape} ${chunked ? 'passages' : 'whole'}`
      const [page] = await testDb
        .insert(assistantWebSources)
        .values({
          url: `https://example.com/${encodeURIComponent(pageTitle)}`,
          title: pageTitle,
          content: `All about the ${QUERY}.`,
          fetchedAt: new Date(),
          availableToAgent: flags.agent,
          availableToCopilot: flags.copilot,
        })
        .returning({ id: assistantWebSources.id })
      ids.set(pageTitle, page.id)
      if (chunked) {
        await testDb.insert(assistantKnowledgeChunks).values({
          webSourceId: page.id,
          ordinal: 0,
          content: `All about the ${QUERY}.`,
          embedding: vectorSql,
        })
      }
    }
  }
  // Snippets from before the flags: only the legacy audience.
  for (const audience of ['public', 'team', 'internal'] as const) {
    const [legacy] = await testDb
      .insert(assistantSnippets)
      .values({
        title: `snippet legacy ${audience}`,
        content: `About the ${QUERY}.`,
        audience,
        embedding: vectorSql,
      })
      .returning({ id: assistantSnippets.id })
    ids.set(`snippet legacy ${audience}`, legacy.id)
  }
  return ids
}

async function titlesFrom(source: KnowledgeSource, surface: AssistantSurface) {
  const items = await source.retrieve(QUERY, resolveContentAudience(surface), { topK: 50 })
  return new Set(items.map((item) => item.title))
}

const EXPECTED = {
  customer: {
    snippet: ['snippet both', 'snippet agent', 'snippet legacy public'],
    document: [
      'document both passages',
      'document both whole',
      'document agent passages',
      'document agent whole',
    ],
    webpage: ['page both passages', 'page both whole', 'page agent passages', 'page agent whole'],
  },
  team: {
    snippet: ['snippet both', 'snippet copilot', 'snippet legacy public', 'snippet legacy team'],
    document: [
      'document both passages',
      'document both whole',
      'document copilot passages',
      'document copilot whole',
    ],
    webpage: [
      'page both passages',
      'page both whole',
      'page copilot passages',
      'page copilot whole',
    ],
  },
}

const SOURCES = {
  snippet: snippetsKnowledgeSource,
  document: documentsKnowledgeSource,
  webpage: webpageKnowledgeSource,
} as const

describe('the ceiling each surface reads', () => {
  it('customer surfaces read the Agent flag, teammate surfaces the Copilot flag', () => {
    // Every surface is covered: a new one fails here until it is mapped.
    expect([...CUSTOMER_SURFACES, ...TEAM_SURFACES].sort()).toEqual([...ASSISTANT_SURFACES].sort())
    for (const surface of CUSTOMER_SURFACES)
      expect(sideForCeiling(resolveContentAudience(surface))).toBe('agent')
    for (const surface of TEAM_SURFACES)
      expect(sideForCeiling(resolveContentAudience(surface))).toBe('copilot')
  })
})

describe.skipIf(!fixture.available)('retrieval reads only rows available to the surface', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  for (const path of ['keyword', 'semantic'] as const) {
    describe(`${path} path`, () => {
      beforeEach(() => {
        mockGenerateEmbedding.mockResolvedValue(path === 'semantic' ? VECTOR : null)
      })

      for (const [name, source] of Object.entries(SOURCES)) {
        const kind = name as keyof typeof SOURCES
        for (const surface of CUSTOMER_SURFACES) {
          it(`${kind}: a ${surface} turn reads only Agent rows`, async () => {
            await seed()
            expect(await titlesFrom(source, surface)).toEqual(new Set(EXPECTED.customer[kind]))
          })
        }
        for (const surface of TEAM_SURFACES) {
          it(`${kind}: a ${surface} turn reads only Copilot rows`, async () => {
            await seed()
            expect(await titlesFrom(source, surface)).toEqual(new Set(EXPECTED.team[kind]))
          })
        }
      }
    })
  }

  it('on a teammate surface, a row the Agent may not use is flagged internal for the leak gate', async () => {
    mockGenerateEmbedding.mockResolvedValue(null)
    await seed()
    for (const source of Object.values(SOURCES)) {
      const items = await source.retrieve(QUERY, 'team', { topK: 50 })
      for (const item of items) {
        const customerSafe =
          item.title.includes(' both') ||
          item.title.includes(' agent') ||
          item.title === 'snippet legacy public'
        expect([item.title, item.citation.internal === true]).toEqual([item.title, !customerSafe])
      }
    }
  })

  it('a legacy-only edit from an older replica wins over flags the backfill set', async () => {
    mockGenerateEmbedding.mockResolvedValue(null)
    const [row] = await testDb
      .insert(assistantSnippets)
      .values({
        title: 'snippet moved by an old replica',
        content: `About the ${QUERY}.`,
        audience: 'public',
        availableToAgent: true,
        availableToCopilot: true,
      })
      .returning({ id: assistantSnippets.id })
    const widget = async () =>
      (
        await snippetsKnowledgeSource.retrieve(QUERY, resolveContentAudience('widget'), {
          topK: 50,
        })
      ).map((item) => item.title)
    expect(await widget()).toContain('snippet moved by an old replica')

    // The build before the flags writes only the audience.
    await testDb
      .update(assistantSnippets)
      .set({ audience: 'team' })
      .where(eq(assistantSnippets.id, row.id))
    expect(await widget()).not.toContain('snippet moved by an old replica')
    const copilot = await snippetsKnowledgeSource.retrieve(QUERY, 'team', { topK: 50 })
    expect(copilot.map((item) => item.title)).toContain('snippet moved by an old replica')
  })

  it('a write from this build (flags and audience together) keeps its flags', async () => {
    const [row] = await testDb
      .insert(assistantSnippets)
      .values({
        title: 'snippet written by this build',
        content: 'x',
        audience: 'public',
        availableToAgent: true,
        availableToCopilot: true,
      })
      .returning({ id: assistantSnippets.id })
    await testDb.execute(sql`
      UPDATE assistant_snippets SET audience = 'internal', available_to_agent = true, available_to_copilot = false
      WHERE title = 'snippet written by this build'`)
    const [after] = await testDb
      .select({
        agent: assistantSnippets.availableToAgent,
        copilot: assistantSnippets.availableToCopilot,
      })
      .from(assistantSnippets)
      .where(eq(assistantSnippets.id, row.id))
    expect(after).toEqual({ agent: true, copilot: false })
  })

  it('end to end: a widget turn never grounds on a Copilot-only row, a copilot turn never on an Agent-only one', async () => {
    mockGenerateEmbedding.mockResolvedValue(VECTOR)
    await seed()
    const enabledSources = new Set(['snippet', 'document', 'webpage'] as const)
    const widget = await retrieveKnowledge(QUERY, resolveContentAudience('widget'), {
      topK: 50,
      enabledSources,
    })
    const copilot = await retrieveKnowledge(QUERY, resolveContentAudience('copilot'), {
      topK: 50,
      enabledSources,
    })
    const widgetTitles = widget.map((item) => item.title)
    const copilotTitles = copilot.map((item) => item.title)
    expect(widgetTitles.some((t) => / copilot|neither|legacy team|legacy internal/.test(t))).toBe(
      false
    )
    expect(copilotTitles.some((t) => / agent|neither|legacy internal/.test(t))).toBe(false)
    expect(widgetTitles.length).toBeGreaterThan(0)
    expect(copilotTitles.length).toBeGreaterThan(0)
  })
})
