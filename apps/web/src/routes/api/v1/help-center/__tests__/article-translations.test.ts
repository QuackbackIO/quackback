import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockWithApiKeyAuth = vi.fn()
const mockWriteArticleTranslation = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: vi.fn().mockResolvedValue(true),
}))
vi.mock('@/lib/server/domains/help-center/help-center-translation-api', () => ({
  parseTranslationLocale: (raw: string) => raw.toLowerCase(),
  removeArticleTranslation: vi.fn(),
  writeArticleTranslation: (...args: unknown[]) => mockWriteArticleTranslation(...args),
}))

import { Route } from '../articles/$articleId.translations.$locale'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

type Params = { articleId: string; locale: string }
type Handlers = { PUT: (args: { request: Request; params: Params }) => Promise<Response> }
const { PUT } = (Route as unknown as { options: { server: { handlers: Handlers } } }).options.server
  .handlers

const ARTICLE_ID = 'article_01h455vb4pex5vsknk084sn02q'

function put(body: Record<string, unknown>): Promise<Response> {
  return PUT({
    request: new Request(`http://t/api/v1/help-center/articles/${ARTICLE_ID}/translations/de`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { articleId: ARTICLE_ID, locale: 'de' },
  })
}

describe('PUT /api/v1/help-center/articles/:articleId/translations/:locale: content length', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWithApiKeyAuth.mockResolvedValue({ principalId: 'principal_x', role: 'team' })
    mockWriteArticleTranslation.mockResolvedValue({ locale: 'de', title: 'Konto einrichten' })
  })

  it('refuses content longer than the limit, and says how long it may be', async () => {
    const res = await put({
      title: 'Konto einrichten',
      content: 'a'.repeat(MAX_MARKDOWN_LENGTH + 1),
    })

    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).toContain(MARKDOWN_TOO_LONG)
    expect(mockWriteArticleTranslation).not.toHaveBeenCalled()
  })

  it('takes content as long as the limit', async () => {
    const content = 'a'.repeat(MAX_MARKDOWN_LENGTH)
    const res = await put({ title: 'Konto einrichten', content })

    expect(res.status).toBe(200)
    expect(mockWriteArticleTranslation.mock.calls[0]![2]).toMatchObject({ content })
  })
})
