/**
 * The widget's and the portal's first language: the language the signed-in
 * person chose comes before the host page's `?locale=` (widget only), which
 * comes before the browser language, then the main language. The main
 * language is only a default.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Handler = (args: { data: { explicitLocale?: unknown } }) => Promise<unknown>

const hoisted = vi.hoisted(() => ({
  handlers: [] as Handler[],
  chosen: null as string | null,
  acceptLanguage: 'fr-FR,fr;q=0.9',
  language: { mainLanguage: 'de' } as Record<string, string>,
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = {
      validator: () => builder,
      handler(fn: Handler) {
        hoisted.handlers.push(fn)
        return fn
      },
    }
    return builder
  },
}))
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () =>
    new Headers({
      cookie: 'better-auth.session_token=t',
      'accept-language': hoisted.acceptLanguage,
    }),
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async () => hoisted.language,
}))
vi.mock('@/lib/server/auth/request-session', () => ({
  getRequestSession: async () => ({ user: { preferredLanguage: hoisted.chosen } }),
}))

import { getPortalLocaleFn, getWidgetLocaleFn } from '../locale'

const widgetLocale = (explicitLocale?: string) =>
  (getWidgetLocaleFn as unknown as Handler)({ data: { explicitLocale } }) as Promise<{
    locale: string
    chosenLocale: string | null
  }>

describe('getWidgetLocaleFn', () => {
  beforeEach(() => {
    hoisted.chosen = null
    hoisted.acceptLanguage = 'fr-FR,fr;q=0.9'
    hoisted.language = { mainLanguage: 'de' }
  })

  it("takes the person's chosen language before the host page locale", async () => {
    hoisted.chosen = 'nl'
    await expect(widgetLocale('es')).resolves.toEqual({ locale: 'nl', chosenLocale: 'nl' })
  })

  it('takes the host page locale before the browser language', async () => {
    await expect(widgetLocale('es')).resolves.toEqual({ locale: 'es', chosenLocale: null })
  })

  it('takes the browser language, then the main language, without a host locale', async () => {
    await expect(widgetLocale()).resolves.toEqual({ locale: 'fr', chosenLocale: null })
    hoisted.acceptLanguage = 'ja-JP'
    await expect(widgetLocale()).resolves.toEqual({ locale: 'de', chosenLocale: null })
  })

  it('never takes the main language before the browser, even with an old visitor rule', async () => {
    // A value stored while the main language could be shown to every visitor.
    hoisted.language = { mainLanguage: 'de', visitorLanguage: 'main' }
    await expect(widgetLocale()).resolves.toEqual({ locale: 'fr', chosenLocale: null })
    hoisted.chosen = 'nl'
    await expect(widgetLocale()).resolves.toEqual({ locale: 'nl', chosenLocale: 'nl' })
  })
})

describe('getPortalLocaleFn', () => {
  const portalLocale = () => (getPortalLocaleFn as unknown as () => Promise<string>)()

  beforeEach(() => {
    hoisted.chosen = null
    hoisted.acceptLanguage = 'fr-FR,fr;q=0.9'
    hoisted.language = { mainLanguage: 'de', visitorLanguage: 'main' }
  })

  it('never takes the main language before the browser, even with an old visitor rule', async () => {
    await expect(portalLocale()).resolves.toBe('fr')
  })

  it("takes the person's chosen language first, and the main language last", async () => {
    hoisted.chosen = 'nl'
    await expect(portalLocale()).resolves.toBe('nl')
    hoisted.chosen = null
    hoisted.acceptLanguage = 'ja-JP'
    await expect(portalLocale()).resolves.toBe('de')
  })
})
