/**
 * Claim attributes written at an OIDC sign-in re-evaluate the person's dynamic
 * segments before the sign-in finishes, and a failing re-evaluation never
 * fails the sign-in. The re-evaluation helper is real; only the evaluator
 * under it is a double.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockUserFindFirst = vi.fn()
const mockPrincipalFindFirst = vi.fn()
const mockUpdateSet = vi.fn()
const mockSelectFrom = vi.fn()
const mockLogInfo = vi.fn()
const mockLogError = vi.fn()

vi.mock('@/lib/server/logger', () => ({
  logger: {
    child: () => ({
      info: (...args: unknown[]) => mockLogInfo(...args),
      error: (...args: unknown[]) => mockLogError(...args),
      warn: vi.fn(),
      debug: vi.fn(),
    }),
  },
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      user: { findFirst: (...args: unknown[]) => mockUserFindFirst(...args) },
      principal: { findFirst: (...args: unknown[]) => mockPrincipalFindFirst(...args) },
    },
    select: () => ({ from: (...args: unknown[]) => mockSelectFrom(...args) }),
    update: () => ({
      set: (...args: unknown[]) => {
        mockUpdateSet(...args)
        return { where: vi.fn().mockResolvedValue(undefined) }
      },
    }),
  },
}))

const evaluate = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/segments/segment-person.evaluation', () => ({
  evaluateDynamicSegmentsForPrincipal: evaluate,
}))

const { applyClaimAttributesAfter: realApply } = await import('../apply-claim-attributes')

const applyClaimAttributesAfter = realApply as unknown as (
  ctx: Record<string, unknown>,
  providers: ReadonlyArray<Record<string, unknown>>,
  registeredOidcIds: Set<string>,
  readClaims?: () => Promise<{ claims: Record<string, unknown>; fresh: boolean }>
) => Promise<void>

const PRINCIPAL = 'principal_01kclaim0000000000000000aa'
const providers = [
  {
    registrationId: 'sso',
    claimMapping: {
      attributes: {
        map: [{ claimPath: 'beta', attributeKey: 'beta' }],
        overrideExisting: true,
        syncOnSignIn: true,
      },
    },
  },
]
const ctx = {
  path: '/oauth2/callback/:providerId',
  params: { providerId: 'sso' },
  context: { newSession: { user: { id: 'user_1' } } },
}
const signIn = (claims: Record<string, unknown>) =>
  applyClaimAttributesAfter(ctx, providers, new Set(['sso']), async () => ({ claims, fresh: true }))

beforeEach(() => {
  vi.clearAllMocks()
  mockUserFindFirst.mockResolvedValue({ metadata: null })
  mockPrincipalFindFirst.mockResolvedValue({ id: PRINCIPAL })
  mockSelectFrom.mockResolvedValue([{ key: 'beta', type: 'boolean' }])
  evaluate.mockResolvedValue({ added: [], removed: [] })
})

describe('claim attributes re-evaluate dynamic segments', () => {
  it('re-evaluates the person for the attribute the claim changed', async () => {
    await signIn({ beta: true })
    expect(mockUpdateSet).toHaveBeenCalledWith({ metadata: JSON.stringify({ beta: true }) })
    expect(evaluate).toHaveBeenCalledWith(PRINCIPAL, ['metadata_key:beta'])
  })

  it('re-evaluates when the claim disappears and sync clears the attribute', async () => {
    mockUserFindFirst.mockResolvedValue({ metadata: JSON.stringify({ beta: true }) })
    await signIn({})
    expect(mockUpdateSet).toHaveBeenCalledWith({ metadata: JSON.stringify({}) })
    expect(evaluate).toHaveBeenCalledWith(PRINCIPAL, ['metadata_key:beta'])
  })

  it('re-evaluates nothing when the claim repeats the stored value', async () => {
    mockUserFindFirst.mockResolvedValue({ metadata: JSON.stringify({ beta: true }) })
    await signIn({ beta: true })
    expect(mockUpdateSet).not.toHaveBeenCalled()
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('a failing re-evaluation leaves the sign-in standing', async () => {
    evaluate.mockRejectedValue(new Error('connection terminated'))
    await expect(signIn({ beta: true })).resolves.toBeUndefined()
    expect(evaluate).toHaveBeenCalledTimes(1)
    // The write stands and the step finished: its own log line follows the
    // re-evaluation.
    expect(mockUpdateSet).toHaveBeenCalledTimes(1)
    expect(mockLogInfo).toHaveBeenCalledWith(
      expect.objectContaining({ written: ['beta'] }),
      'claim attributes written'
    )
    expect(mockLogError).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: 'oidc_claims', user_id: 'user_1' }),
      expect.any(String)
    )
  })
})
