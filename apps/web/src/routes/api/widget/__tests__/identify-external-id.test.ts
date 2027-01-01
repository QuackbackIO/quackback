/**
 * External-identity resolution on POST /api/widget/identify.
 *
 * The verified ssoToken path keys identity on the JWT `sub` (a stable host-app
 * id) so a visitor is recognized on a new device even after an email change.
 * The unverified id+email path must NEVER read or write `external_id` — the
 * client controls `sub` there, so keying on it would allow account takeover.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockUserFindFirst = vi.fn()
const mockPrincipalFindFirst = vi.fn()
const mockSessionFindFirst = vi.fn()
const insertValues = vi.fn()
const updateSet = vi.fn()
const mockVerifyJWT = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      user: { findFirst: (...args: unknown[]) => mockUserFindFirst(...args) },
      session: { findFirst: (...args: unknown[]) => mockSessionFindFirst(...args) },
      principal: { findFirst: (...args: unknown[]) => mockPrincipalFindFirst(...args) },
      segments: { findFirst: vi.fn() },
    },
    insert: () => ({
      values: (v: unknown) => {
        insertValues(v)
        const chain = {
          returning: async () => [{ id: 'inserted' }],
          onConflictDoUpdate: async () => undefined,
          onConflictDoNothing: () => chain,
        }
        return chain
      },
    }),
    update: () => ({
      set: (s: unknown) => {
        updateSet(s)
        return { where: async () => undefined }
      },
    }),
  },
  eq: vi.fn(),
  and: vi.fn(),
  gt: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn((parts: TemplateStringsArray) => parts.raw[0]),
}))

// The shared write opens a transaction when it first verifies an address;
// the real-DB suite identify-unproven-access.db.test.ts covers that. Here it
// forwards the plain update so the written fields stay observable.
vi.mock('@/lib/server/domains/users/user.identify', () => ({
  writeIdentifyUpdates: async (userId: string, updates: Record<string, unknown>) => {
    const { db, user, eq } = await import('@/lib/server/db')
    await db
      .update(user)
      .set(updates)
      .where(eq(user.id, userId as never))
    return { fields: [] }
  },
}))

vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: vi.fn(async () => ({ enabled: true, identifyVerification: false })),
  getWidgetSecret: vi.fn(async () => 'secret'),
}))

vi.mock('@/lib/server/domains/posts/post.public', () => ({
  getAllUserVotedPostIds: vi.fn(async () => new Set()),
}))

vi.mock('@/lib/server/storage/s3', () => ({
  getPublicUrlOrNull: vi.fn(() => null),
}))

vi.mock('@/lib/server/auth/identify-merge', () => ({
  resolveAndMergeAnonymousToken: vi.fn(),
}))

vi.mock('@/lib/server/widget/identity-token', () => ({
  verifyWidgetIdentityToken: (...args: unknown[]) => {
    const payload = mockVerifyJWT(...args)
    return payload ? { payload, expiry: 'ok' } : null
  },
}))

vi.mock('@/lib/server/domains/users/user.attributes', () => ({
  validateAndCoerceAttributes: vi.fn(async () => ({ valid: {}, removals: [], errors: [] })),
  mergeMetadata: vi.fn(() => null),
  EXTERNAL_ID_KEY: '_externalUserId',
}))

vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  addMember: vi.fn(async () => undefined),
  reconcileWidgetMemberships: vi.fn(async () => undefined),
}))

vi.mock('@quackback/ids', () => ({
  generateId: vi.fn((kind: string) => `${kind}_generated`),
}))

import { Route } from '../identify'

type RouteOpts = {
  server: { handlers: { POST: (args: { request: Request }) => Promise<Response> } }
}
const { POST } = (Route as unknown as { options: RouteOpts }).options.server.handlers

function postIdentify(body: Record<string, unknown>): Promise<Response> {
  return POST({
    request: new Request('http://test/api/widget/identify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
}

/** The values handed to the `user` insert (the call carrying an `email`). */
function userInsertValues(): Record<string, unknown> | undefined {
  const call = insertValues.mock.calls.find(
    (c) => c[0] && typeof c[0] === 'object' && 'email' in (c[0] as object)
  )
  return call?.[0] as Record<string, unknown> | undefined
}

beforeEach(() => {
  vi.clearAllMocks()
  mockSessionFindFirst.mockResolvedValue(null)
})

describe('POST /api/widget/identify — external_id resolution (verified path)', () => {
  it('creates a new user stamped with the verified sub as external_id', async () => {
    mockVerifyJWT.mockReturnValue({ sub: 'sub_alice', email: 'alice@acme.com', name: 'Alice' })
    mockUserFindFirst.mockResolvedValue(null) // no external_id match, no email match
    mockPrincipalFindFirst.mockResolvedValue(null)

    const res = await postIdentify({ ssoToken: 'jwt' })

    expect(res.status).toBe(200)
    expect(userInsertValues()?.externalId).toBe('sub_alice')
    expect(userInsertValues()?.emailVerified).toBe(true)
  })

  it('resolves a returning sub to the same user and adopts the new email', async () => {
    mockVerifyJWT.mockReturnValue({ sub: 'sub_bob', email: 'bob-new@acme.com', name: 'Bob' })
    mockUserFindFirst
      // external_id lookup hits the existing user (email has since changed)…
      .mockResolvedValueOnce({
        id: 'user_bob',
        email: 'bob-old@acme.com',
        emailVerified: false,
        externalId: 'sub_bob',
        name: 'Bob',
        image: null,
        metadata: null,
      })
      // …clash check: no other row already holds the new email.
      .mockResolvedValueOnce(null)
    mockPrincipalFindFirst.mockResolvedValue({ id: 'principal_bob', role: 'user' })

    const res = await postIdentify({ ssoToken: 'jwt' })

    expect(res.status).toBe(200)
    // No new user row — resolved by the stable subject, not the email.
    expect(userInsertValues()).toBeUndefined()
    // sub is authoritative: the changed email is adopted onto the same account.
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'bob-new@acme.com', emailVerified: true })
    )
    const body = (await res.json()) as { user?: { email?: string; name?: string } }
    expect(body.user?.email).toBe('bob-new@acme.com')
  })

  it('rejects a verified email claim that belongs to another account', async () => {
    mockVerifyJWT.mockReturnValue({
      sub: 'sub_bob',
      email: 'taken@acme.com',
      name: 'Bob',
    })
    mockUserFindFirst
      .mockResolvedValueOnce({
        id: 'user_bob',
        email: 'bob-old@acme.com',
        externalId: 'sub_bob',
        name: 'Bob',
        image: null,
        metadata: null,
      })
      .mockResolvedValueOnce({ id: 'user_other' })
    mockPrincipalFindFirst.mockResolvedValue({ id: 'principal_bob', role: 'user' })

    const res = await postIdentify({ ssoToken: 'jwt' })

    expect(res.status).toBe(409)
    const body = (await res.json()) as { error?: { code?: string } }
    expect(body.error?.code).toBe('EMAIL_IN_USE')
    expect(updateSet).not.toHaveBeenCalled()
    expect(userInsertValues()).toBeUndefined()
  })

  it('releases an external_id bound to a user with no principal and creates a clean record', async () => {
    mockVerifyJWT.mockReturnValue({
      sub: 'staff-admin',
      email: 'new@acme.com',
      name: 'Si Cruse',
    })
    mockUserFindFirst
      // external_id still points at the Remove-from-portal husk…
      .mockResolvedValueOnce({
        id: 'user_husk',
        email: 'kira-probe@example.com',
        externalId: 'staff-admin',
        name: 'Old Name',
        image: null,
        metadata: '{"_externalUserId":"staff-admin"}',
      })
      // …after release, email lookup misses so we insert a new user.
      .mockResolvedValueOnce(null)
    mockPrincipalFindFirst.mockResolvedValue(null)

    const res = await postIdentify({ ssoToken: 'jwt' })

    expect(res.status).toBe(200)
    expect(updateSet).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: null, metadata: expect.anything() })
    )
    expect(userInsertValues()).toMatchObject({
      email: 'new@acme.com',
      name: 'Si Cruse',
      externalId: 'staff-admin',
    })
  })

  it('backfills external_id when the user is first matched by email', async () => {
    mockVerifyJWT.mockReturnValue({ sub: 'sub_carol', email: 'carol@acme.com', name: 'Carol' })
    mockUserFindFirst
      .mockResolvedValueOnce(null) // external_id miss
      .mockResolvedValueOnce({
        id: 'user_carol',
        email: 'carol@acme.com',
        externalId: null,
        name: 'Carol',
        image: null,
        metadata: null,
      }) // email hit
    mockPrincipalFindFirst.mockResolvedValue({ id: 'principal_carol', role: 'user' })

    const res = await postIdentify({ ssoToken: 'jwt' })

    expect(res.status).toBe(200)
    expect(userInsertValues()).toBeUndefined()
    expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'sub_carol' }))
  })
})

describe('POST /api/widget/identify — no unverified path exists (GH issue #300)', () => {
  it('rejects an id+email body outright; no lookups, no user row, no external_id', async () => {
    const res = await postIdentify({ id: 'client_sub', email: 'dan@acme.com' })

    expect(res.status).toBe(400)
    expect(mockUserFindFirst).not.toHaveBeenCalled()
    expect(userInsertValues()).toBeUndefined()
  })
})
