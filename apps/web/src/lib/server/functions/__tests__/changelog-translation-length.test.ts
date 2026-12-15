/**
 * The changelog editor saves a translation through a server function. Its
 * body has the same longest length as every other document a team writes,
 * and the function is run with what its schema let through.
 */
import { describe, expect, it, vi } from 'vitest'

const validators: unknown[] = []
const mockUpsert = vi.fn()

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain = {
      validator(schema: unknown) {
        validators.push(schema)
        return chain
      },
      handler<T>(fn: T) {
        return fn
      },
    }
    return chain
  },
}))
vi.mock('../auth-helpers', () => ({
  requireAuth: async () => ({ principal: { id: 'principal_x' } }),
}))
vi.mock('@/lib/server/domains/changelog/changelog-translations.service', () => ({
  upsertChangelogTranslation: (...args: unknown[]) => mockUpsert(...args),
}))

const { saveChangelogTranslationFn, saveChangelogTranslationSchema } =
  await import('../changelog-translations')
const { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } = await import('@/lib/shared/markdown-length')

const save = (content: string) => ({
  entryId: 'changelog_01h455vb4pex5vsknk084sn02q',
  locale: 'de',
  title: 'Dunkelmodus',
  content,
})

describe('saving a changelog translation from the editor', () => {
  it('is checked against the schema that holds the limit', () => {
    expect(validators).toContain(saveChangelogTranslationSchema)
  })

  it('refuses content longer than the limit, and says how long it may be', () => {
    const result = saveChangelogTranslationSchema.safeParse(
      save('a'.repeat(MAX_MARKDOWN_LENGTH + 1))
    )
    expect(result.success).toBe(false)
    expect(JSON.stringify(result.error?.issues)).toContain(MARKDOWN_TOO_LONG)
  })

  it('takes content as long as the limit, and saves it', async () => {
    const content = 'a'.repeat(MAX_MARKDOWN_LENGTH)
    const result = saveChangelogTranslationSchema.safeParse(save(content))
    expect(result.success).toBe(true)

    mockUpsert.mockResolvedValue({
      locale: 'de',
      title: 'Dunkelmodus',
      content,
      contentJson: null,
      status: 'draft',
      sourceRevision: 1,
      checkResult: null,
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    })
    const fn = saveChangelogTranslationFn as unknown as (args: {
      data: unknown
    }) => Promise<{ content: string }>
    expect((await fn({ data: result.data })).content).toBe(content)
    expect(mockUpsert.mock.calls[0]![1]).toMatchObject({ content })
  })
})
