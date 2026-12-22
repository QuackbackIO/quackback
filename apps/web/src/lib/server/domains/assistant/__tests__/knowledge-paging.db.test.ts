// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantDocuments, assistantSnippets, desc, sql } from '@/lib/server/db'
import { pageOf } from '@/lib/server/domains/api/ai-knowledge'
import { listAssistantDocuments } from '../document-list'
import { listSnippets } from '../snippet.service'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const fixture = await createDbTestFixture()

async function walk(
  list: () => Promise<{ id: string }[]>,
  prefix: 'assistant_document' | 'assistant_snippet',
  expected: { id: string }[]
) {
  const ids = expected.map(({ id }) => id)
  const result: string[] = []
  let cursor: string | undefined
  // Each page makes a new query, as the API does, with a change in page
  // size on resume. Compare the exact database order down to microseconds.
  for (const limit of [7, 23, 19, 53, 100]) {
    const page = pageOf(await list(), cursor, limit, prefix)
    expect(page.total).toBe(ids.length)
    result.push(...page.items.map(({ id }) => id))
    expect(page.hasMore).toBe(result.length < ids.length)
    if (!page.hasMore) break
    expect(page.cursor).toBe(result.at(-1))
    cursor = page.cursor ?? undefined
  }
  expect(result).toEqual(ids)
}

describe.skipIf(!fixture.available)('knowledge cursors with tied creation times', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('walks every live document once, newest then descending ID', async () => {
    await testDb.execute(sql`
      INSERT INTO assistant_documents (id, title, file_name, mime_type, content, created_at)
      SELECT ('018c0000-0000-7201-8abc-' || lpad(i::text, 12, '0'))::uuid,
        'Document ' || i, 'guide.pdf', 'application/pdf', 'Text',
        timestamptz '2025-04-06 01:30:00+10:30' + (i % 3) * interval '1 microsecond'
      FROM generate_series(1, 137) i`)
    const expected = await testDb
      .select({ id: assistantDocuments.id })
      .from(assistantDocuments)
      .where(sql`${assistantDocuments.deletedAt} IS NULL`)
      .orderBy(desc(assistantDocuments.createdAt), desc(assistantDocuments.id))
    expect(expected.length).toBeGreaterThanOrEqual(137)
    await walk(() => listAssistantDocuments(), 'assistant_document', expected)
  })

  it('walks every snippet once when a batch shares a timestamp', async () => {
    await testDb.execute(sql`
      INSERT INTO assistant_snippets (id, title, content, created_at)
      SELECT ('018c0000-0000-7301-8abc-' || lpad(i::text, 12, '0'))::uuid,
        'Snippet ' || i, 'Text', timestamptz '2025-01-01 00:00+05:45'
      FROM generate_series(1, 137) i`)
    const expected = await testDb
      .select({ id: assistantSnippets.id })
      .from(assistantSnippets)
      .orderBy(desc(assistantSnippets.createdAt), desc(assistantSnippets.id))
    expect(expected.length).toBeGreaterThanOrEqual(137)
    await walk(listSnippets, 'assistant_snippet', expected)
  })
})
