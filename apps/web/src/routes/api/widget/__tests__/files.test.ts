/**
 * A file sent from the widget is a customer's file, identified or anonymous:
 * the route names the `visitor` source, which is what gives it the customer
 * type policy in `storeFile`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/server/functions/widget-auth', () => ({ getWidgetSession: vi.fn() }))
vi.mock('@/lib/server/functions/workspace', () => ({
  getSettings: vi.fn(async () => ({ id: 'workspace_1' })),
}))
vi.mock('@/lib/server/widget/public-endpoint', () => ({
  enforceWidgetQuota: vi.fn(async () => null),
  widgetJsonError: (status: number, code: string, message: string) =>
    Response.json({ code, message }, { status }),
}))
vi.mock('@/lib/server/domains/files/files.upload', () => ({
  handleFileUploadRequest: vi.fn(async () => Response.json({}, { status: 201 })),
}))

import { getWidgetSession } from '@/lib/server/functions/widget-auth'
import { handleFileUploadRequest } from '@/lib/server/domains/files/files.upload'
import { handleWidgetFileUpload } from '../files'

const request = () =>
  new Request('https://app.example.com/api/widget/files?name=a.txt', { method: 'POST', body: 'x' })

beforeEach(() => vi.mocked(handleFileUploadRequest).mockClear())

describe('POST /api/widget/files', () => {
  it.each(['user', 'anonymous'])('sends a %s visitor through the visitor source', async (type) => {
    vi.mocked(getWidgetSession).mockResolvedValue({
      principal: { id: 'principal_1', type },
    } as never)

    const res = await handleWidgetFileUpload({ request: request() })

    expect(res.status).toBe(201)
    expect(handleFileUploadRequest).toHaveBeenCalledWith(expect.any(Request), {
      source: 'visitor',
      uploadedById: 'principal_1',
    })
  })

  it('refuses a request with no widget session', async () => {
    vi.mocked(getWidgetSession).mockResolvedValue(null as never)
    const res = await handleWidgetFileUpload({ request: request() })
    expect(res.status).toBe(401)
    expect(handleFileUploadRequest).not.toHaveBeenCalled()
  })
})
