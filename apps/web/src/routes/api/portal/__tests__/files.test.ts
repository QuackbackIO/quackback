/**
 * A file sent from the portal is a customer's file whoever is signed in: the
 * route names the `portal` source, which is what gives it the customer type
 * policy in `storeFile`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/server/auth', () => ({ auth: { api: { getSession: vi.fn() } } }))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { query: { principal: { findFirst: vi.fn() } } },
  eq: vi.fn(),
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: vi.fn().mockResolvedValue({ count: 1 }),
  bucketRetryAfter: vi.fn().mockResolvedValue(60),
}))
vi.mock('@/lib/server/domains/files/files.upload', () => ({
  handleFileUploadRequest: vi.fn(async () => Response.json({}, { status: 201 })),
}))

import { auth } from '@/lib/server/auth'
import { db } from '@/lib/server/db'
import { handleFileUploadRequest } from '@/lib/server/domains/files/files.upload'
import { handlePortalFileUpload } from '../files'

const request = () =>
  new Request('https://app.example.com/api/portal/files?name=a.txt', { method: 'POST', body: 'x' })

beforeEach(() => vi.mocked(handleFileUploadRequest).mockClear())

describe('POST /api/portal/files', () => {
  it.each([
    { type: 'user', role: 'user' },
    { type: 'user', role: 'admin' },
    { type: 'anonymous', role: 'user' },
  ])('sends a $role $type principal through the portal source', async (who) => {
    vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id: 'user_1' } } as never)
    vi.mocked(db.query.principal.findFirst).mockResolvedValue({
      id: 'principal_1',
      ...who,
    } as never)

    const res = await handlePortalFileUpload({ request: request() })

    expect(res.status).toBe(201)
    expect(handleFileUploadRequest).toHaveBeenCalledWith(expect.any(Request), {
      source: 'portal',
      uploadedById: 'principal_1',
    })
  })

  it('refuses a request with no session', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never)
    const res = await handlePortalFileUpload({ request: request() })
    expect(res.status).toBe(401)
    expect(handleFileUploadRequest).not.toHaveBeenCalled()
  })
})
