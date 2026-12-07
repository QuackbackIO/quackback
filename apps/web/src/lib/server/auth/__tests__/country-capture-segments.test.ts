/**
 * The geo-IP country written at sign-in re-evaluates the person's dynamic
 * segments, and a sign-in from the same country writes and re-evaluates
 * nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const headers = vi.hoisted(() => ({ value: new Headers() }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => headers.value,
}))

const mockUserFindFirst = vi.fn()
const mockUpdateSet = vi.fn()
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: { user: { findFirst: (...args: unknown[]) => mockUserFindFirst(...args) } },
    update: () => ({
      set: (...args: unknown[]) => {
        mockUpdateSet(...args)
        return { where: vi.fn().mockResolvedValue(undefined) }
      },
    }),
  },
}))

const mockReevaluate = vi.fn(async (..._args: unknown[]) => undefined)
vi.mock('@/lib/server/domains/segments/segment-person-change', () => ({
  reevaluateSegmentsForPerson: (...args: unknown[]) => mockReevaluate(...args),
}))

const { handleCountryCapture } = await import('../hooks')

const signIn = () => handleCountryCapture({ context: { newSession: { user: { id: 'user_1' } } } })

beforeEach(() => {
  vi.clearAllMocks()
  headers.value = new Headers({ 'cf-ipcountry': 'GB' })
})

describe('country capture re-evaluates dynamic segments', () => {
  it('re-evaluates the country after writing a new one', async () => {
    mockUserFindFirst.mockResolvedValue({ country: 'US' })
    await signIn()
    expect(mockUpdateSet).toHaveBeenCalledWith({ country: 'GB' })
    expect(mockReevaluate).toHaveBeenCalledWith(
      { userId: 'user_1' },
      ['country'],
      'country_capture'
    )
  })

  it('does nothing when the country is unchanged', async () => {
    mockUserFindFirst.mockResolvedValue({ country: 'GB' })
    await signIn()
    expect(mockUpdateSet).not.toHaveBeenCalled()
    expect(mockReevaluate).not.toHaveBeenCalled()
  })
})
