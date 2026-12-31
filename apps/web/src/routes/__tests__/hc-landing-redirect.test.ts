/**
 * Where `/hc` sends a visitor by their language: to a language open to
 * visitors, never to one that is still closed, whose pages send them back.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start')>()),
  createIsomorphicFn: () => ({ client: () => ({ server: (fn: unknown) => fn }) }),
}))
const request = vi.hoisted(() => ({ headers: new Headers() }))
vi.mock('@tanstack/react-start/server', async (original) => ({
  ...(await original<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => request.headers,
}))

const { Route } = await import('../_portal/hc/index')

const landing = async (): Promise<string> => {
  const { beforeLoad } = (
    Route as unknown as { options: { beforeLoad: (ctx: unknown) => Promise<void> } }
  ).options
  try {
    await beforeLoad({
      context: {
        settings: {
          helpCenterConfig: {
            locales: { default: 'en', additional: ['fr', 'de'], open: ['de'], chrome: {} },
          },
        },
      },
    })
    return '/hc'
  } catch (redirect) {
    return (redirect as { options: { to: string } }).options.to
  }
}

beforeEach(() => {
  request.headers = new Headers()
})

describe('the help center landing page', () => {
  it.each([
    ['fr', '/hc'],
    ['de', '/hc/de'],
  ])('a browser in %s lands on %s', async (language, path) => {
    request.headers.set('accept-language', language)
    expect(await landing()).toBe(path)
  })

  it('a kept choice of a closed language stays on the default one', async () => {
    request.headers.set('cookie', 'hc_locale=fr')
    expect(await landing()).toBe('/hc')
  })
})
