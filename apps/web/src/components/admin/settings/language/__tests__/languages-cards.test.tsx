// @vitest-environment happy-dom
/** Settings > Languages: the list, the automatic translations and the glossary. */
import '@testing-library/jest-dom/vitest'
import { Suspense, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { LanguageSettingsView } from '@/lib/shared/language-settings-view'

const server = vi.hoisted(() => ({
  get: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
  update: vi.fn(),
  saveTerm: vi.fn(),
  removeTerm: vi.fn(),
  preview: vi.fn(),
}))
const viewer = vi.hoisted(() => ({
  billing: true,
  permissions: new Set<string>(),
  products: new Set<string>(),
}))
vi.mock('@/lib/server/functions/language-settings', () => ({
  getLanguageSettingsFn: server.get,
}))
vi.mock('@/lib/server/functions/language-settings-changes', () => ({
  addLanguageFn: server.add,
  removeLanguageFn: server.remove,
  updateLanguageSettingsFn: server.update,
  saveGlossaryTermFn: server.saveTerm,
  removeGlossaryTermFn: server.removeTerm,
  previewMainLanguageChangeFn: server.preview,
}))
vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
  Link: ({
    to,
    search,
    children,
    className,
  }: {
    to: string
    search?: Record<string, string | undefined>
    children: ReactNode
    className?: string
  }) => (
    <a
      href={
        search?.languages ? `${to}?${new URLSearchParams(search as Record<string, string>)}` : to
      }
      className={className}
    >
      {children}
    </a>
  ),
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useBillingEnabled: () => viewer.billing,
  useProductEnabled: (product: string) => viewer.products.has(product),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => viewer.permissions.has(key),
}))
vi.mock('@/components/admin/upgrade', () => ({
  UpgradeModal: ({ open, entitlement }: { open: boolean; entitlement: string }) =>
    open ? <div role="dialog">upgrade for {entitlement}</div> : null,
}))

const { LanguagesCards } = await import('../languages-cards')
// Loaded up front, so a cold first import is not part of a test's wait for the dialog.
await import('../main-language-confirm')

const IDLE = { on: false, blocked: null }
const ON = { on: true, blocked: null }

function view(changes: Partial<LanguageSettingsView> = {}): LanguageSettingsView {
  return {
    defaultLanguage: 'en',
    languages: [
      { language: 'de', toReview: { articles: 0, changelog: 0 }, held: false },
      { language: 'fr', toReview: { articles: 0, changelog: 0 }, held: false },
    ],
    limit: null,
    automatic: { articles: ON, changelog: ON, posts: ON, conversations: IDLE },
    glossary: [],
    postsTranslatedThisMonth: 0,
    ...changes,
  }
}

async function renderCards(shown: LanguageSettingsView, locale = 'en', messages = {}) {
  server.get.mockResolvedValue(shown)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale={locale} messages={messages} onError={() => {}}>
        <Suspense fallback={null}>
          <LanguagesCards />
        </Suspense>
      </IntlProvider>
    </QueryClientProvider>
  )
  await waitFor(() => expect(document.querySelector('[data-settings-card]')).not.toBeNull())
  return client
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  viewer.billing = true
  viewer.permissions = new Set(['billing.manage', 'help_center.manage', 'changelog.manage'])
  viewer.products = new Set(['helpCenter', 'changelog'])
  for (const fn of Object.values(server)) fn.mockReset()
})
afterEach(cleanup)

const rowOf = (text: string) =>
  screen.getByText(text).closest<HTMLElement>('[data-slot="setting-row"]')!

describe('the supported languages', () => {
  it('lists the default language first, then the others by their own name and their name here', async () => {
    await renderCards(view())
    const names = [...document.querySelectorAll('[data-settings-card]')][0]!.querySelectorAll(
      '[data-slot="setting-row"]'
    )
    expect(names[0]).toHaveTextContent('EnglishDefault')
    expect(names[1]).toHaveTextContent('DeutschGerman')
    expect(names[2]).toHaveTextContent('FrançaisFrench')
  })

  it('greys out the automatic translations until there is a language to translate into', async () => {
    const off = { articles: IDLE, changelog: IDLE, posts: IDLE, conversations: IDLE }
    await renderCards(view({ languages: [], automatic: off }))
    expect(screen.getByText('Supported languages')).toBeInTheDocument()
    expect(screen.getByText('Add a language to turn these on.')).toBeInTheDocument()
    for (const name of [
      'Help center articles',
      'Changelog entries',
      'Feedback posts',
      'Conversations',
    ]) {
      expect(within(rowOf(name)).getByRole('switch')).toBeDisabled()
      expect(rowOf(name)).toHaveAttribute('data-disabled', 'true')
    }
    expect(screen.queryByText('Glossary')).toBeNull()
  })

  it('asks for a language before an AI model or an upgrade', async () => {
    const none = { on: false, blocked: 'no_model' } as const
    const plan = { on: false, blocked: 'plan' } as const
    const automatic = { articles: plan, changelog: none, posts: none, conversations: none }
    await renderCards(view({ languages: [], automatic }))
    expect(screen.getByText('Add a language to turn these on.')).toBeInTheDocument()
    expect(screen.queryByText('Needs an AI model.')).toBeNull()
    fireEvent.click(within(rowOf('Help center articles')).getByRole('switch'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lets a switch left on be turned off with one language', async () => {
    await renderCards(view({ languages: [] }))
    const posts = within(rowOf('Feedback posts')).getByRole('switch')
    expect(posts).toBeEnabled()
    fireEvent.click(posts)
    await waitFor(() =>
      expect(server.update).toHaveBeenCalledWith({ data: { translatePosts: false } })
    )
  })

  it('turns them back to normal once a language is added', async () => {
    await renderCards(view())
    expect(screen.queryByText('Add a language to turn these on.')).toBeNull()
    expect(within(rowOf('Conversations')).getByRole('switch')).toBeEnabled()
  })

  it('adds a language found by its name, and then shows it', async () => {
    server.add.mockResolvedValue(
      view({
        languages: [
          ...view().languages,
          { language: 'ja', toReview: { articles: 0, changelog: 0 }, held: false },
        ],
      })
    )
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Add language' }))
    const search = await screen.findByPlaceholderText('Search languages')
    expect(screen.queryByRole('option', { name: /Deutsch/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'Japan' } })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    fireEvent.keyDown(search, { key: 'Enter' })

    await waitFor(() => expect(server.add).toHaveBeenCalledWith({ data: { language: 'ja' } }))
    expect(await screen.findByText('Japanese')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('finds a language by its own name, and says when none matches', async () => {
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Add language' }))
    const search = await screen.findByPlaceholderText('Search languages')
    fireEvent.change(search, { target: { value: 'espanol' } })
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    expect(screen.getByRole('option')).toHaveTextContent('Spanish')
    fireEvent.change(search, { target: { value: 'zzzz' } })
    expect(await screen.findByText('No match')).toBeInTheDocument()
  })

  it("names languages in the admin's own language", async () => {
    await renderCards(view(), 'de', { 'admin.settings.language.name.fr': 'Französisch' })
    expect(screen.getByText('Französisch')).toBeInTheDocument()
  })

  it('removes a language only once confirmed', async () => {
    server.remove.mockResolvedValue(view({ languages: [view().languages[1]!] }))
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Remove German' }))
    expect(
      await screen.findByText(
        'Readers see English instead. Your German translations are kept and come back if you add it again.'
      )
    ).toBeInTheDocument()
    expect(server.remove).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(server.remove).toHaveBeenCalledWith({ data: { language: 'de' } }))
    await waitFor(() => expect(screen.queryByText('Deutsch')).toBeNull())
  })

  it('changes the default language from the same picker, after the confirmation', async () => {
    server.preview.mockResolvedValue({
      swappedArticles: 2,
      swappedCollections: 0,
      relabelledArticles: 0,
      relabelledCollections: 0,
      keptArticles: 0,
      keptCollections: 0,
    })
    server.update.mockResolvedValue(
      view({
        defaultLanguage: 'de',
        languages: [{ language: 'en', toReview: { articles: 0, changelog: 0 }, held: false }],
      })
    )
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Change default' }))
    fireEvent.click(await screen.findByRole('option', { name: /Deutsch/ }))
    expect(await screen.findByText('Make German your default language?')).toBeInTheDocument()
    expect(await screen.findByText(/^2 articles have a German version/)).toBeInTheDocument()
    expect(server.update).not.toHaveBeenCalled()

    const dialog = screen.getByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change default' }))
    await waitFor(() =>
      expect(server.update).toHaveBeenCalledWith({ data: { defaultLanguage: 'de' } })
    )
    await waitFor(() => expect(rowOf('Deutsch')).toHaveTextContent('Default'))
  })

  it('links what is waiting for review to the articles that need it', async () => {
    await renderCards(
      view({
        languages: [{ language: 'de', toReview: { articles: 2, changelog: 0 }, held: false }],
      })
    )
    expect(screen.getByRole('link', { name: '2 to review' })).toHaveAttribute(
      'href',
      '/admin/help-center?languages=to_review&language=de'
    )
  })

  it('counts only what the link lists', async () => {
    await renderCards(
      view({
        languages: [{ language: 'de', toReview: { articles: 2, changelog: 5 }, held: false }],
      })
    )
    expect(screen.getByRole('link', { name: '2 to review' })).toBeInTheDocument()
  })

  it('links it to the changelog when the help center is off', async () => {
    viewer.products = new Set(['changelog'])
    await renderCards(
      view({
        languages: [{ language: 'de', toReview: { articles: 0, changelog: 2 }, held: false }],
      })
    )
    expect(screen.getByRole('link', { name: '2 to review' })).toHaveAttribute(
      'href',
      '/admin/changelog'
    )
  })

  it('says it without a link to someone who can open neither', async () => {
    viewer.permissions = new Set()
    await renderCards(
      view({
        languages: [{ language: 'de', toReview: { articles: 2, changelog: 0 }, held: false }],
      })
    )
    expect(screen.getByText('2 to review')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('offers an upgrade in place of Add language at the plan limit', async () => {
    await renderCards(view({ limit: 3 }))
    expect(screen.getByText('3 of 3 languages')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add language' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Upgrade' })).toHaveAttribute(
      'href',
      '/admin/settings/billing'
    )
  })

  it('offers no upgrade to someone who cannot change the plan', async () => {
    viewer.permissions = new Set()
    await renderCards(view({ limit: 3 }))
    expect(screen.getByText('3 of 3 languages')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Upgrade' })).toBeNull()
  })

  it('marks a language the plan holds back, which can still be removed', async () => {
    await renderCards(
      view({ limit: 2, languages: [view().languages[0]!, { ...view().languages[1]!, held: true }] })
    )
    expect(rowOf('Français')).toHaveTextContent('Locked')
    expect(rowOf('Deutsch')).not.toHaveTextContent('Locked')
    expect(screen.getByRole('button', { name: 'Remove French' })).toBeEnabled()
  })
})

describe('the automatic translations', () => {
  it.each([
    ['Help center articles', { translateArticles: false }],
    ['Changelog entries', { translateChangelog: false }],
    ['Feedback posts', { translatePosts: false }],
    ['Conversations', { translateConversations: true }],
  ])('saves %s on its own', async (name, saved) => {
    server.update.mockResolvedValue(view())
    await renderCards(view())
    fireEvent.click(screen.getByRole('switch', { name }))
    await waitFor(() => expect(server.update).toHaveBeenCalledWith({ data: saved }))
  })

  it('says how many posts were translated this month while they are', async () => {
    await renderCards(view({ postsTranslatedThisMonth: 12 }))
    expect(rowOf('Feedback posts')).toHaveTextContent('12 posts translated this month')
  })

  it('says once that no AI model is set, with no switch that can be turned on', async () => {
    const blocked = { on: false, blocked: 'no_model' as const }
    await renderCards(
      view({
        automatic: {
          articles: blocked,
          changelog: blocked,
          posts: blocked,
          conversations: blocked,
        },
      })
    )
    expect(screen.getAllByText(/Set AI_CHAT_MODEL/)).toHaveLength(1)
    expect(screen.queryByText('Needs an AI model.')).toBeNull()
    for (const toggle of screen.getAllByRole('switch')) {
      expect(toggle).not.toBeChecked()
      expect(toggle).toHaveAttribute('data-disabled')
    }
  })

  it.each(['no_model', 'plan'] as const)(
    'shows a switch stored on as on while blocked by %s, and turns it off',
    async (blocked) => {
      server.update.mockResolvedValue(view())
      await renderCards(
        view({ automatic: { ...view().automatic, articles: { on: true, blocked } } })
      )
      const toggle = screen.getByRole('switch', { name: 'Help center articles' })
      expect(toggle).toBeChecked()
      fireEvent.click(toggle)
      await waitFor(() =>
        expect(server.update).toHaveBeenCalledWith({ data: { translateArticles: false } })
      )
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  )

  it('names only the rows with no AI model when others have one', async () => {
    await renderCards(
      view({ automatic: { ...view().automatic, posts: { on: false, blocked: 'no_model' } } })
    )
    expect(screen.queryByText(/Set AI_CHAT_MODEL/)).toBeNull()
    expect(rowOf('Feedback posts')).toHaveTextContent('Needs an AI model.')
    expect(screen.getAllByText('Needs an AI model.')).toHaveLength(1)
    expect(screen.getByRole('switch', { name: 'Conversations' })).not.toHaveAttribute(
      'data-disabled'
    )
  })

  it('offers the upgrade for a switch the plan lacks, and saves nothing', async () => {
    await renderCards(
      view({ automatic: { ...view().automatic, articles: { on: false, blocked: 'plan' } } })
    )
    fireEvent.click(screen.getByRole('switch', { name: 'Help center articles' }))
    expect(await screen.findByText('upgrade for aiArticleTranslation')).toBeInTheDocument()
    expect(server.update).not.toHaveBeenCalled()
  })
})

describe('the glossary', () => {
  const glossary = [
    { term: 'Acme', translations: {} },
    { term: 'Board', translations: { de: 'Board', ja: 'ボード' } },
  ]

  it('says how each term reads, or that it is never translated', async () => {
    await renderCards(view({ glossary }))
    expect(rowOf('Acme')).toHaveTextContent('Never translated')
    expect(rowOf('Board')).toHaveTextContent('German: Board')
    expect(rowOf('Board')).not.toHaveTextContent('Never translated')
  })

  it('adds a term with the translations filled in', async () => {
    server.saveTerm.mockResolvedValue({ ...view({ glossary }), result: 'saved' })
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    fireEvent.change(await screen.findByLabelText('Term'), { target: { value: ' Board ' } })
    fireEvent.change(screen.getByLabelText(/^French/), { target: { value: 'Tableau' } })
    fireEvent.change(screen.getByLabelText(/^German/), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(server.saveTerm).toHaveBeenCalledWith({
        data: { term: { term: 'Board', translations: { fr: 'Tableau' } } },
      })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('includes a cleared language but leaves an untouched translation alone', async () => {
    server.saveTerm.mockResolvedValue({ ...view({ glossary }), result: 'saved' })
    await renderCards(
      view({ glossary: [{ term: 'Board', translations: { de: 'Tafel', fr: 'Tableau' } }] })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit Board' }))
    fireEvent.change(await screen.findByLabelText(/^German/), { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(server.saveTerm).toHaveBeenCalledWith({
        data: {
          term: { term: 'Board', translations: { fr: 'Tableau' } },
          replaces: 'Board',
          changedLanguages: ['de'],
        },
      })
    )
  })

  it('edits a term in place, and keeps its translation in a removed language', async () => {
    server.saveTerm.mockResolvedValue({ ...view({ glossary }), result: 'saved' })
    await renderCards(view({ glossary }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Board' }))
    fireEvent.change(await screen.findByLabelText(/^German/), { target: { value: 'Tafel' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(server.saveTerm).toHaveBeenCalledWith({
        data: {
          term: { term: 'Board', translations: { de: 'Tafel', ja: 'ボード' } },
          replaces: 'Board',
          changedLanguages: ['de'],
        },
      })
    )
  })

  it('refuses a term already listed, whatever its case', async () => {
    await renderCards(view({ glossary }))
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    fireEvent.change(await screen.findByLabelText('Term'), { target: { value: 'acme' } })
    expect(screen.getByRole('alert')).toHaveTextContent('This term is already listed.')
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })

  it('says so when the term was listed meanwhile by someone else', async () => {
    const [acme, board] = glossary
    server.saveTerm.mockResolvedValue({ ...view({ glossary }), result: 'repeated' })
    await renderCards(view({ glossary: [acme!] }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Acme' }))
    fireEvent.change(await screen.findByLabelText('Term'), { target: { value: board!.term } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This term is already listed.')
    fireEvent.change(screen.getByLabelText('Term'), { target: { value: 'Acme' } })
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
  })

  it('keeps a stale edit available to copy but stops saving it against a missing term', async () => {
    server.saveTerm.mockResolvedValue({ ...view({ glossary: [glossary[0]!] }), result: 'missing' })
    await renderCards(view({ glossary }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Board' }))
    fireEvent.change(await screen.findByLabelText(/^German/), { target: { value: 'Tafel' } })
    const save = screen.getByRole('button', { name: 'Save' })
    fireEvent.click(save)

    expect(await screen.findByRole('alert')).toHaveTextContent('Something in this list has changed')
    expect(screen.getByLabelText(/^German/)).toHaveValue('Tafel')
    expect(save).toBeDisabled()
    fireEvent.submit(save.closest('form')!)
    expect(server.saveTerm).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Edit Acme' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit Board' })).toBeNull()
  })

  it('keeps the dialog open when the save fails', async () => {
    server.saveTerm.mockRejectedValue(new Error('offline'))
    await renderCards(view())
    fireEvent.click(screen.getByRole('button', { name: 'Add term' }))
    fireEvent.change(await screen.findByLabelText('Term'), { target: { value: 'Board' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(server.saveTerm).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled())
    expect(screen.getByLabelText('Term')).toHaveValue('Board')
  })

  it('removes a term', async () => {
    server.removeTerm.mockResolvedValue(view({ glossary: [glossary[1]!] }))
    await renderCards(view({ glossary }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Acme' }))
    await waitFor(() => expect(server.removeTerm).toHaveBeenCalledWith({ data: { term: 'Acme' } }))
    await waitFor(() => expect(screen.queryByText('Acme')).toBeNull())
  })
})

describe('closing a dialog', () => {
  it.each(['Add language', 'Change default', 'Add term', 'Edit Acme'])(
    'gives the focus back to "%s"',
    async (name) => {
      await renderCards(view({ glossary: [{ term: 'Acme', translations: {} }] }))
      const opener = screen.getByRole('button', { name })
      opener.focus()
      fireEvent.click(opener)
      const dialog = await screen.findByRole('dialog')
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
      expect(document.activeElement?.tagName).toBe('INPUT')
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await waitFor(() => expect(opener).toHaveFocus())
    }
  )
})
