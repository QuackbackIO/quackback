// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const updateWidgetConfig = vi.fn()

// The languages are read from the cache each test fills.
vi.mock('@/lib/server/functions/settings-texts', () => ({
  getMessengerTextLanguagesFn: () => new Promise(() => {}),
}))
vi.mock('@/lib/server/functions/settings-texts-drafts', () => ({
  draftMessengerTextsFn: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useRouter: () => ({ invalidate: vi.fn() }),
}))
vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync: updateWidgetConfig }),
  useUpdatePortalConfig: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

const { MessengerChannelPage } = await import('../messenger-channel-page')
const { settingsTextsQueries } = await import('@/lib/client/queries/settings-texts')
const { settingsQueries } = await import('@/lib/client/queries/settings')

let client: QueryClient

function renderPage(
  messenger: Record<string, unknown>,
  {
    translations,
    defaultLanguage = 'en',
    extra = [],
  }: {
    translations?: Record<string, Record<string, string>>
    defaultLanguage?: string
    extra?: string[]
  } = {}
) {
  client.setQueryData(settingsTextsQueries.messenger().queryKey, {
    defaultLanguage,
    extra,
    held: [],
    canTranslate: true,
  })
  client.setQueryData(settingsQueries.widgetConfig().queryKey, {
    enabled: true,
    messenger: { enabled: true, ...messenger },
    translations,
  } as never)
  client.setQueryData(settingsQueries.portalConfig().queryKey, {} as never)
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <MessengerChannelPage />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  updateWidgetConfig.mockReset()
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
})
afterEach(cleanup)

describe('MessengerChannelPage usual reply time', () => {
  function checked() {
    const group = screen.getByRole('radiogroup', { name: 'Usual reply time' })
    return [...group.querySelectorAll('[role="radio"][aria-checked="true"]')].map(
      (el) => el.textContent
    )
  }

  it('shows under an hour when the workspace never set it', () => {
    renderPage({})
    expect(checked()).toEqual(['Under an hour'])
  })

  it('shows the stored choice', () => {
    renderPage({ replyTime: 'day' })
    expect(checked()).toEqual(['Within a day'])
  })

  it('saves a new choice', () => {
    updateWidgetConfig.mockResolvedValue({})
    renderPage({})
    fireEvent.click(screen.getByRole('radio', { name: "Don't show" }))
    expect(updateWidgetConfig).toHaveBeenCalledWith({ messenger: { replyTime: 'off' } })
    expect(checked()).toEqual(["Don't show"])
  })

  it('checks under an hour for a stored value it does not know', () => {
    renderPage({ replyTime: 'weeks' })
    expect(checked()).toEqual(['Under an hour'])
  })

  it('is one tab stop: only the checked option is focusable', () => {
    renderPage({ replyTime: 'day' })
    const tabbable = screen
      .getAllByRole('radio')
      .filter((radio) => radio.getAttribute('tabindex') === '0')
      .map((radio) => radio.textContent)
    expect(tabbable).toEqual(['Within a day'])
  })

  it('moves the choice with the arrow keys and keeps focus on it', () => {
    updateWidgetConfig.mockReturnValue(new Promise(() => {}))
    renderPage({})
    const hour = screen.getByRole('radio', { name: 'Under an hour' })
    hour.focus()
    fireEvent.keyDown(hour, { key: 'ArrowRight' })
    const hours = screen.getByRole('radio', { name: 'In a few hours' })
    expect(checked()).toEqual(['In a few hours'])
    expect(document.activeElement).toBe(hours)
    expect(updateWidgetConfig).toHaveBeenLastCalledWith({ messenger: { replyTime: 'hours' } })
  })

  it('wraps from the first option to the last with the left arrow', () => {
    updateWidgetConfig.mockResolvedValue({})
    renderPage({ replyTime: 'minutes' })
    fireEvent.keyDown(screen.getByRole('radio', { name: 'In a few minutes' }), {
      key: 'ArrowLeft',
    })
    expect(checked()).toEqual(["Don't show"])
  })
})

describe('MessengerChannelPage texts by language', () => {
  const tabs = () => screen.getAllByRole('tab').map((tab) => tab.textContent)
  const welcome = () => screen.getByLabelText<HTMLTextAreaElement>('Welcome message')

  function write(text: string) {
    fireEvent.change(welcome(), { target: { value: text } })
    fireEvent.blur(welcome())
  }

  beforeEach(() => updateWidgetConfig.mockResolvedValue({}))

  it('offers the supported languages only, and says where to add one', () => {
    renderPage({ welcomeMessage: 'Hi' }, { translations: { fr: { welcomeMessage: 'Salut' } } })
    expect(tabs()).toEqual(['EnglishDefault'])
    expect(screen.getByRole('link', { name: 'Add a language' })).toBeTruthy()
    cleanup()
    renderPage({ welcomeMessage: 'Hi' }, { extra: ['de'] })
    expect(tabs()).toEqual(['EnglishDefault', 'Deutsch'])
  })

  it("saves the default language's texts to the messenger itself", () => {
    renderPage({ welcomeMessage: 'Hi', offlineMessage: 'Away' }, { extra: ['de'] })
    write(' Hello ')
    expect(updateWidgetConfig).toHaveBeenCalledExactlyOnceWith({
      messenger: { welcomeMessage: 'Hello', offlineMessage: 'Away' },
    })
  })

  it("saves another language's texts and keeps those of languages not listed", () => {
    renderPage(
      { welcomeMessage: 'Hi' },
      {
        extra: ['de'],
        translations: { de: { offlineMessage: 'Weg' }, fr: { welcomeMessage: 'Salut' } },
      }
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Deutsch' }))
    write('Hallo')
    expect(updateWidgetConfig).toHaveBeenCalledExactlyOnceWith({
      translations: {
        fr: { welcomeMessage: 'Salut' },
        de: { welcomeMessage: 'Hallo', offlineMessage: 'Weg' },
      },
    })
  })

  it('forgets a language whose texts are all cleared', () => {
    renderPage(
      {},
      {
        extra: ['de'],
        translations: { de: { welcomeMessage: 'Hallo' }, fr: { welcomeMessage: 'Salut' } },
      }
    )
    fireEvent.click(screen.getByRole('tab', { name: 'Deutsch' }))
    write('')
    expect(updateWidgetConfig).toHaveBeenCalledExactlyOnceWith({
      translations: { fr: { welcomeMessage: 'Salut' } },
    })
  })

  // The entry is from when another language was the default; it is what
  // readers of the new default see.
  it('shows and then folds in a translation stored for the default language', () => {
    renderPage(
      { welcomeMessage: 'Hi', offlineMessage: 'Away' },
      { defaultLanguage: 'de', extra: ['en'], translations: { de: { welcomeMessage: 'Hallo' } } }
    )
    expect(welcome().value).toBe('Hallo')
    write('Guten Tag')
    expect(updateWidgetConfig).toHaveBeenCalledExactlyOnceWith({
      messenger: { welcomeMessage: 'Guten Tag', offlineMessage: 'Away' },
      translations: {},
    })
  })
})
