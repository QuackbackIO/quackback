/**
 * The widget's first language: the language the signed-in person chose comes
 * before the host page's `?locale=`, which comes before the browser language
 * and the main language.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

type Handler = (args: { data: { explicitLocale?: unknown } }) => Promise<unknown>

const hoisted = vi.hoisted(() => ({
  handlers: [] as Handler[],
  chosen: null as string | null,
  acceptLanguage: 'fr-FR,fr;q=0.9',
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
  getLanguageConfig: async () => ({ mainLanguage: 'de', visitorLanguage: 'own' }),
}))
vi.mock('@/lib/server/auth/request-session', () => ({
  getRequestSession: async () => ({ user: { preferredLanguage: hoisted.chosen } }),
}))

import { getWidgetLocaleFn } from '../locale'

const widgetLocale = (explicitLocale?: string) =>
  (getWidgetLocaleFn as unknown as Handler)({ data: { explicitLocale } }) as Promise<{
    locale: string
    chosenLocale: string | null
  }>

describe('getWidgetLocaleFn', () => {
  beforeEach(() => {
    hoisted.chosen = null
    hoisted.acceptLanguage = 'fr-FR,fr;q=0.9'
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
})
