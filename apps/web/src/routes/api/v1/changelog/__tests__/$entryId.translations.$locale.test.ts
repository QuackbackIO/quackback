import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockWithApiKeyAuth = vi.fn()
const mockWriteChangelogTranslation = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/changelog/changelog-translation-api', () => ({
  parseChangelogLocale: (raw: string) => raw.toLowerCase(),
  readChangelogTranslation: vi.fn(),
  removeChangelogTranslation: vi.fn(),
  writeChangelogTranslation: (...args: unknown[]) => mockWriteChangelogTranslation(...args),
}))

import { Route } from '../$entryId.translations.$locale'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

type Params = { entryId: string; locale: string }
type Handlers = { PUT: (args: { request: Request; params: Params }) => Promise<Response> }
const { PUT } = (Route as unknown as { options: { server: { handlers: Handlers } } }).options.server
  .handlers

const ENTRY_ID = 'changelog_01h455vb4pex5vsknk084sn02q'

function put(body: Record<string, unknown>): Promise<Response> {
  return PUT({
    request: new Request(`http://t/api/v1/changelog/${ENTRY_ID}/translations/de`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { entryId: ENTRY_ID, locale: 'de' },
  })
}

describe('PUT /api/v1/changelog/:entryId/translations/:locale: content length', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWithApiKeyAuth.mockResolvedValue({ principalId: 'principal_x', role: 'team' })
    mockWriteChangelogTranslation.mockResolvedValue({ locale: 'de', title: 'Dunkelmodus' })
  })

  it('refuses content longer than the limit, and says how long it may be', async () => {
    const res = await put({ title: 'Dunkelmodus', content: 'a'.repeat(MAX_MARKDOWN_LENGTH + 1) })

    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain(MARKDOWN_TOO_LONG)
    expect(mockWriteChangelogTranslation).not.toHaveBeenCalled()
  })

  it('takes content as long as the limit', async () => {
    const content = 'a'.repeat(MAX_MARKDOWN_LENGTH)
    const res = await put({ title: 'Dunkelmodus', content })

    expect(res.status).toBe(200)
    expect(mockWriteChangelogTranslation.mock.calls[0]![2]).toMatchObject({ content })
  })
})
