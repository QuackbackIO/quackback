// @vitest-environment happy-dom
/**
 * The language a visitor chose comes before the host app's widget `locale`:
 * an identify that brings back the person's chosen language shows it even
 * when the host page set a locale, and a later host `locale` message does not
 * replace it. Without a chosen language the host's locale applies.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { installInMemoryLocalStorage } from '@/test/local-storage'
import { clearWidgetToken } from '@/lib/client/widget-auth'

installInMemoryLocalStorage()

vi.mock('@/lib/client/widget-bridge', () => ({
  sendToHost: vi.fn(),
  hostOriginIsOpaque: () => false,
}))
vi.mock('@/lib/client/widget-frame', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/widget-frame')>()),
  frameHasHost: () => true,
}))
vi.mock('@/lib/client/auth-client', () => ({
  authClient: { signIn: { anonymous: vi.fn().mockResolvedValue({ data: null, error: null }) } },
}))
vi.mock('@/lib/shared/i18n', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/i18n')>()),
  loadMessages: vi.fn().mockResolvedValue({}),
}))

import { WidgetAuthProvider } from '../widget-auth-provider'

function LocaleProbe() {
  return <span data-testid="locale">{useIntl().locale}</span>
}

function renderWidget(props: {
  initialLocale?: 'en' | 'de' | 'fr' | 'es'
  hostLocale?: string
  chosenLocale?: string | null
}) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WidgetAuthProvider portalSessionToken={null} portalUser={null} {...props}>
        <LocaleProbe />
      </WidgetAuthProvider>
    </QueryClientProvider>
  )
}

function postFromHost(type: string, data: unknown) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', { data: { type, data }, source: window.parent })
    )
  })
}

function identifyReturns(language: string | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        sessionToken: 'token-demo',
        user: { id: 'demo', name: 'Demo User', email: 'demo@example.com', avatarUrl: null },
        language,
      }),
    })
  )
}

async function identify(ssoToken = 'demo') {
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'quackback:identify', data: { ssoToken } },
        source: window.parent,
      })
    )
  })
}

const shown = () => screen.getByTestId('locale').textContent

describe('WidgetAuthProvider: a chosen language before the host locale', () => {
  beforeEach(() => {
    clearWidgetToken()
    window.localStorage.clear()
    vi.unstubAllGlobals()
  })

  it("shows the identified person's chosen language over the host page locale", async () => {
    identifyReturns('fr')
    renderWidget({ initialLocale: 'de', hostLocale: 'de' })
    await identify()
    expect(shown()).toBe('fr')
  })

  it('keeps the chosen language when the host sends a locale later', async () => {
    identifyReturns('fr')
    renderWidget({ initialLocale: 'de', hostLocale: 'de' })
    await identify()
    postFromHost('quackback:locale', 'es')
    expect(shown()).toBe('fr')
  })

  it('keeps a chosen language the server found when the host sends a locale', () => {
    renderWidget({ initialLocale: 'fr', hostLocale: 'de', chosenLocale: 'fr' })
    postFromHost('quackback:locale', 'es')
    expect(shown()).toBe('fr')
  })

  it('takes the host locale when the person has not chosen a language', async () => {
    identifyReturns(null)
    renderWidget({ initialLocale: 'de', hostLocale: 'de' })
    await identify()
    expect(shown()).toBe('de')
    postFromHost('quackback:locale', 'es')
    expect(shown()).toBe('es')
  })

  it('takes the host locale for a person with no choice after a chosen language', async () => {
    identifyReturns(null)
    renderWidget({ initialLocale: 'fr', hostLocale: 'de', chosenLocale: 'fr' })
    await identify()
    expect(shown()).toBe('de')
  })

  it("does not keep the previous person's language when the host switches people", async () => {
    identifyReturns('fr')
    renderWidget({ initialLocale: 'de', hostLocale: 'de' })
    await identify('first')
    expect(shown()).toBe('fr')
    identifyReturns(null)
    await identify('second')
    expect(shown()).toBe('de')
  })

  it('returns to the host locale when the person signs out', async () => {
    identifyReturns('fr')
    renderWidget({ initialLocale: 'de', hostLocale: 'de' })
    await identify()
    expect(shown()).toBe('fr')
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'quackback:identify', data: null },
          source: window.parent,
        })
      )
    })
    expect(shown()).toBe('de')
  })
})
