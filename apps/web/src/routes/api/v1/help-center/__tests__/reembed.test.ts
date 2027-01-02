import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth: vi.fn() }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({ isFeatureEnabled: vi.fn() }))
vi.mock('@/lib/server/domains/help-center/help-center-reembed', () => ({
  queueArticleReembed: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

import { createId } from '@quackback/ids'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import { queueArticleReembed } from '@/lib/server/domains/help-center/help-center-reembed'
import { ForbiddenError } from '@/lib/shared/errors'
import { Route } from '../reembed'

type Handler = (ctx: { request: Request }) => Promise<Response>
const post = (Route as unknown as { options: { server: { handlers: { POST: Handler } } } }).options
  .server.handlers.POST

const call = (body?: string) =>
  post({
    request: new Request('http://localhost/api/v1/help-center/reembed', { method: 'POST', body }),
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(isFeatureEnabled).mockResolvedValue(true)
  vi.mocked(withApiKeyAuth).mockResolvedValue({} as never)
  vi.mocked(queueArticleReembed).mockResolvedValue({ queued: 3 })
})

describe('POST /api/v1/help-center/reembed', () => {
  it('queues all articles when there is no body and answers 202', async () => {
    const response = await call()

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ data: { queued: 3 } })
    expect(queueArticleReembed).toHaveBeenCalledWith({})
    expect(withApiKeyAuth).toHaveBeenCalledWith(expect.any(Request), {
      permission: 'help_center.manage',
    })
  })

  it('passes scope and article ids on', async () => {
    const id = createId('kb_article')

    await call(JSON.stringify({ scope: 'missing', articleIds: [id] }))

    expect(queueArticleReembed).toHaveBeenCalledWith({ scope: 'missing', articleIds: [id] })
  })

  it.each([
    ['an unknown scope', '{"scope":"some"}'],
    ['an empty id list', '{"articleIds":[]}'],
    ['an id of another kind', '{"articleIds":["post_01h455vb4pex5vsknk084sn02q"]}'],
    ['invalid JSON', '{'],
  ])('answers 400 for %s', async (_name, body) => {
    const response = await call(body)

    expect(response.status).toBe(400)
    expect(queueArticleReembed).not.toHaveBeenCalled()
  })

  it('queues nothing for a key without the permission', async () => {
    vi.mocked(withApiKeyAuth).mockRejectedValue(new ForbiddenError('FORBIDDEN', 'No'))

    const response = await call()

    expect(response.status).toBe(403)
    expect(queueArticleReembed).not.toHaveBeenCalled()
  })

  it('answers 404 when the help center is off', async () => {
    vi.mocked(isFeatureEnabled).mockResolvedValue(false)

    expect((await call()).status).toBe(404)
  })
})
