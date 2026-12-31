/**
 * Real-DB coverage for the snippet service: create/list/update/delete, the
 * title/content length guards at both the service and DB layers, the
 * Agent/Copilot availability flags and the legacy audience written beside
 * them, and embed-on-write (create + content/title update) with the
 * embedding call mocked so no real AI provider is hit. A generation failure
 * must not block the CRUD write — the row is still created/updated with a
 * null embedding.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantSnippets } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

vi.mock('@/lib/server/domains/ai/models', () => ({
  getEmbeddingModel: () => 'text-embedding-3-small',
}))

import { createSnippet, listSnippets, updateSnippet, deleteSnippet } from '../snippet.service'

const AGENT = { agent: true, copilot: false }
const COPILOT = { agent: false, copilot: true }
const BOTH = { agent: true, copilot: true }
const NEITHER = { agent: false, copilot: false }

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantSnippets.id }).from(assistantSnippets).limit(0)
  },
})

/** The embedding column is a fixed pgvector(1536); pad a short seed vector out
 *  to that width so real-DB writes don't fail the dimension check. */
function fakeVector(seed = 0.1): number[] {
  return Array.from({ length: 1536 }, () => seed)
}

describe.skipIf(!fixture.available)('snippet.service (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    mockGenerateEmbedding.mockResolvedValue(fakeVector())
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('creates a snippet and lists it back, with its availability', async () => {
    const snippet = await createSnippet({
      title: 'Refund window',
      content: 'Refunds within 30 days.',
      availability: COPILOT,
    })
    expect(snippet.enabled).toBe(true)
    expect(snippet.availability).toEqual(COPILOT)

    const rows = await listSnippets()
    expect(rows.map((r) => [r.id, r.availability])).toEqual([[snippet.id, COPILOT]])
  })

  it('creates a snippet with explicit availability and enabled flag', async () => {
    const snippet = await createSnippet({
      title: 'Public fact',
      content: 'This is public.',
      availability: BOTH,
      enabled: false,
    })
    expect(snippet).toMatchObject({ availableToAgent: true, availableToCopilot: true })
    expect(snippet.enabled).toBe(false)
  })

  it.each([
    [BOTH, 'public'],
    [COPILOT, 'team'],
    [AGENT, 'internal'],
    [NEITHER, 'internal'],
  ] as const)(
    'writes a legacy audience never wider than the flags (%o => %s)',
    async (availability, audience) => {
      const snippet = await createSnippet({ title: 'T', content: 'C', availability })
      expect(snippet.audience).toBe(audience)
    }
  )

  it('reads a legacy row (no flags) from its audience', async () => {
    await testDb.insert(assistantSnippets).values([
      { title: 'public', content: 'x', audience: 'public' },
      { title: 'team', content: 'x', audience: 'team' },
      { title: 'internal', content: 'x', audience: 'internal' },
    ])
    const byTitle = new Map((await listSnippets()).map((r) => [r.title, r.availability]))
    expect(byTitle.get('public')).toEqual(BOTH)
    expect(byTitle.get('team')).toEqual(COPILOT)
    expect(byTitle.get('internal')).toEqual(NEITHER)
  })

  it('authorize sees the current availability under the lock and can refuse', async () => {
    const snippet = await createSnippet({ title: 'Locked', content: 'Body.', availability: AGENT })
    const seen: unknown[] = []
    await expect(
      updateSnippet(snippet.id, { availability: BOTH }, (current) => {
        seen.push(current)
        throw new Error('refused')
      })
    ).rejects.toThrow('refused')
    expect(seen).toEqual([AGENT])
    expect((await listSnippets())[0].availability).toEqual(AGENT)

    await expect(
      deleteSnippet(snippet.id, () => {
        throw new Error('refused')
      })
    ).rejects.toThrow('refused')
    expect(await listSnippets()).toHaveLength(1)
  })

  it('generates and stores an embedding on create', async () => {
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.4))
    const snippet = await createSnippet({
      title: 'Embed me',
      content: 'Some content.',
      availability: BOTH,
    })

    expect(mockGenerateEmbedding).toHaveBeenCalledWith(
      'Embed me\nSome content.',
      expect.objectContaining({ pipelineStep: expect.any(String) })
    )
    expect(snippet.embedding).not.toBeNull()
    expect(snippet.embeddingModel).toBe('text-embedding-3-small')
    expect(snippet.embeddingUpdatedAt).not.toBeNull()
  })

  it('does not block the create when embedding generation fails', async () => {
    mockGenerateEmbedding.mockRejectedValue(new Error('provider down'))
    const snippet = await createSnippet({
      title: 'No embed',
      content: 'Still saved.',
      availability: BOTH,
    })

    expect(snippet.id).toBeDefined()
    expect(snippet.embedding).toBeNull()
    expect(snippet.embeddingModel).toBeNull()

    const rows = await listSnippets()
    expect(rows.map((r) => r.id)).toContain(snippet.id)
  })

  it('does not block the create when the embedding call returns null', async () => {
    mockGenerateEmbedding.mockResolvedValue(null)
    const snippet = await createSnippet({
      title: 'No provider',
      content: 'Still saved.',
      availability: BOTH,
    })
    expect(snippet.embedding).toBeNull()
  })

  it('re-embeds on a content update', async () => {
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.1))
    const snippet = await createSnippet({
      title: 'Original',
      content: 'Original body.',
      availability: BOTH,
    })
    mockGenerateEmbedding.mockClear()
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.9))

    const updated = await updateSnippet(snippet.id, { content: 'Updated body.' })

    expect(mockGenerateEmbedding).toHaveBeenCalledWith(
      'Original\nUpdated body.',
      expect.objectContaining({ pipelineStep: expect.any(String) })
    )
    expect(updated?.content).toBe('Updated body.')
  })

  it('re-embeds on a title update', async () => {
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.1))
    const snippet = await createSnippet({
      title: 'Old title',
      content: 'Body text.',
      availability: BOTH,
    })
    mockGenerateEmbedding.mockClear()
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.9))

    await updateSnippet(snippet.id, { title: 'New title' })

    expect(mockGenerateEmbedding).toHaveBeenCalledWith(
      'New title\nBody text.',
      expect.objectContaining({ pipelineStep: expect.any(String) })
    )
  })

  it('does not re-embed when only enabled/availability change', async () => {
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.1))
    const snippet = await createSnippet({
      title: 'Stable',
      content: 'Body text.',
      availability: BOTH,
    })
    mockGenerateEmbedding.mockClear()

    const updated = await updateSnippet(snippet.id, { enabled: false, availability: NEITHER })

    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
    expect(updated?.enabled).toBe(false)
    expect(updated?.availability).toEqual(NEITHER)
    expect(updated?.audience).toBe('internal')
  })

  it('does not re-embed when the dialog resends the same words with new availability', async () => {
    mockGenerateEmbedding.mockResolvedValue(fakeVector(0.1))
    const snippet = await createSnippet({
      title: 'Stable',
      content: 'Body text.',
      availability: BOTH,
    })
    mockGenerateEmbedding.mockClear()

    await updateSnippet(snippet.id, {
      title: 'Stable',
      content: 'Body text.',
      availability: NEITHER,
    })

    expect(mockGenerateEmbedding).not.toHaveBeenCalled()
  })

  it('deletes a snippet', async () => {
    const snippet = await createSnippet({
      title: 'Temp',
      content: 'Delete me.',
      availability: BOTH,
    })
    await deleteSnippet(snippet.id)
    expect(await listSnippets()).toHaveLength(0)
  })

  it('rejects a title over 120 characters at the service layer', async () => {
    await expect(
      createSnippet({ title: 'x'.repeat(121), content: 'Fine.', availability: BOTH })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('rejects content over 2000 characters at the service layer', async () => {
    await expect(
      createSnippet({ title: 'Too long', content: 'x'.repeat(2001), availability: BOTH })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('DB CHECK constraint rejects an over-length title inserted directly', async () => {
    await expect(
      testDb.insert(assistantSnippets).values({ title: 'x'.repeat(121), content: 'Body' })
    ).rejects.toThrow()
  })

  it('DB CHECK constraint rejects an unknown audience inserted directly', async () => {
    await expect(
      testDb
        .insert(assistantSnippets)
        .values({ title: 'Bypass service', content: 'Body', audience: 'nope' as never })
    ).rejects.toThrow()
  })
})
