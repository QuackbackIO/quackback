/**
 * Real-DB coverage for the single-item reads and the one-transaction update
 * the REST and MCP knowledge surfaces use: a document read by id (with the
 * list's own status rules), a snippet read by id, and a rename plus
 * availability change that a refusal under the row lock leaves untouched.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { assistantDocuments, assistantSnippets, eq } from '@/lib/server/db'
import { createId, type AssistantDocumentId, type AssistantSnippetId } from '@quackback/ids'
import { listAssistantDocuments } from '../document.service'
import { updateAssistantDocument } from '../document-availability'
import { getSnippet } from '../snippet.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ a: assistantDocuments.availableToAgent }).from(assistantDocuments).limit(0)
  },
})

async function insertDocument(title: string, agent: boolean, copilot: boolean) {
  const [row] = await testDb
    .insert(assistantDocuments)
    .values({
      title,
      fileName: `${title}.pdf`,
      mimeType: 'application/pdf',
      content: 'text',
      status: 'ready',
      availableToAgent: agent,
      availableToCopilot: copilot,
    })
    .returning({ id: assistantDocuments.id })
  return row.id as AssistantDocumentId
}

describe.skipIf(!fixture.available)('knowledge single-item reads and update', () => {
  beforeEach(async () => {
    await fixture.begin()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('reads one document by id, and nothing for a deleted or unknown one', async () => {
    const a = await insertDocument('a', true, false)
    await insertDocument('b', false, true)
    const gone = await insertDocument('gone', true, true)
    await testDb
      .update(assistantDocuments)
      .set({ deletedAt: new Date() })
      .where(eq(assistantDocuments.id, gone))

    const [doc, ...rest] = await listAssistantDocuments(new Date(), a)
    expect(rest).toEqual([])
    expect(doc).toMatchObject({ id: a, title: 'a', availability: { agent: true, copilot: false } })
    expect(await listAssistantDocuments(new Date(), gone)).toEqual([])
    expect(await listAssistantDocuments(new Date(), createId('assistant_document'))).toEqual([])
    expect((await listAssistantDocuments()).length).toBe(2)
  })

  it('renames and sets availability in one write', async () => {
    const id = await insertDocument('old', false, true)
    await updateAssistantDocument(id, {
      title: ' New ',
      availability: { agent: true, copilot: true },
    })
    const [row] = await testDb
      .select()
      .from(assistantDocuments)
      .where(eq(assistantDocuments.id, id))
    expect(row).toMatchObject({ title: 'New', availableToAgent: true, availableToCopilot: true })
  })

  it('a refusal under the row lock leaves both halves unchanged', async () => {
    const id = await insertDocument('old', true, false)
    await expect(
      updateAssistantDocument(
        id,
        { title: 'New', availability: { agent: false, copilot: false } },
        (current) => {
          expect(current).toEqual({ agent: true, copilot: false })
          throw new Error('refused')
        }
      )
    ).rejects.toThrow('refused')
    const [row] = await testDb
      .select()
      .from(assistantDocuments)
      .where(eq(assistantDocuments.id, id))
    expect(row).toMatchObject({ title: 'old', availableToAgent: true, availableToCopilot: false })
  })

  it('reads one snippet by id with its availability', async () => {
    const [row] = await testDb
      .insert(assistantSnippets)
      .values({
        title: 'Hours',
        content: 'Open 9 to 5.',
        audience: 'public',
        availableToAgent: false,
        availableToCopilot: true,
      })
      .returning({ id: assistantSnippets.id })
    expect(await getSnippet(row.id as AssistantSnippetId)).toMatchObject({
      id: row.id,
      title: 'Hours',
      availability: { agent: false, copilot: true },
    })
    expect(await getSnippet(createId('assistant_snippet'))).toBeNull()
  })
})
