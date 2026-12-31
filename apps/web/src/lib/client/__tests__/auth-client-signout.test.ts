// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { authClient, signOut } from '../auth-client'
import { signOutChecked } from '../sign-out-checked'
import { signedOut } from '../sign-out-result'

vi.mock('better-auth/client', () => ({
  createAuthClient: () => ({ signOut: vi.fn(), $store: { atoms: {} } }),
}))

describe('signing out with the support widget open', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps the widget signed in while waiting and if the session stays active', async () => {
    const widget = vi.fn()
    vi.stubGlobal('Quackback', widget)
    const first = Promise.withResolvers<Awaited<ReturnType<typeof authClient.signOut>>>()
    vi.mocked(authClient.signOut)
      .mockImplementationOnce(() => first.promise)
      .mockRejectedValueOnce(new Error('offline'))
    const pending = signOut()
    expect(widget).not.toHaveBeenCalled()
    first.resolve({ data: null, error: { status: 503, statusText: 'Unavailable' } })
    expect((await pending).error?.status).toBe(503)
    await expect(signOut()).rejects.toThrow('offline')
    expect(widget).not.toHaveBeenCalled()
  })

  it('requires explicit confirmation before leaving the page or clearing the widget', () => {
    for (const value of [undefined, null, {}, { message: 'Unavailable' }, { success: false }]) {
      expect(signedOut({ data: value, error: null })).toBe(false)
    }
    expect(signedOut({ error: null })).toBe(false)
    expect(signedOut({ data: { success: true }, error: null })).toBe(true)
  })

  it('tells the portal to stay on refusal and leave on retry even if the widget fails', async () => {
    const widget = vi.fn(() => {
      throw new Error('widget unavailable')
    })
    vi.stubGlobal('Quackback', widget)
    vi.mocked(authClient.signOut)
      .mockResolvedValueOnce({ data: null, error: { status: 503, statusText: 'Unavailable' } })
      .mockResolvedValueOnce({ data: { success: true }, error: null })

    await expect(signOutChecked()).resolves.toBe(false)
    expect(widget).not.toHaveBeenCalled()
    await expect(signOutChecked()).resolves.toBe(true)
    expect(widget).toHaveBeenCalledExactlyOnceWith('logout')
  })

  it('clears the embedded account after success, keeping the server result when the widget throws', async () => {
    const widget = vi.fn(() => {
      throw new Error('widget unavailable')
    })
    vi.stubGlobal('Quackback', widget)
    const success = { data: { success: true }, error: null }
    vi.mocked(authClient.signOut).mockResolvedValueOnce(success)
    expect(await signOut()).toBe(success)
    expect(widget).toHaveBeenCalledExactlyOnceWith('logout')
  })
})
