// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const TWO_DAYS_AGO = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)

function site(id: string | null, label: string, over: Record<string, unknown> = {}) {
  return {
    id,
    key: id ?? `host:${label}`,
    label,
    mode: 'site',
    pageCount: 1,
    pageLimit: null,
    failedPages: [],
    lastSyncedAt: TWO_DAYS_AGO,
    syncing: false,
    availability: { agent: true, copilot: true },
    createdAt: new Date('2026-11-01'),
    ...over,
  }
}

const state = vi.hoisted(() => ({
  sites: [] as unknown[],
  notices: [] as { id: string; site: string; holder: string | null }[],
  held: new Set<string>(),
}))
const addWebSource = vi.fn()
const deleteWebsite = vi.fn()
const setAvailability = vi.fn()
const syncWebsite = vi.fn()
const listWebsites = vi.fn(async () => ({ websites: state.sites, dropNotices: state.notices }))
const dismissNotice = vi.fn(async ({ data }: { data: { id: string } }) => {
  state.notices = state.notices.filter((notice) => notice.id !== data.id)
  return { id: data.id }
})

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => state.held.has(key),
}))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({
  listWebsitesFn: () => listWebsites(),
  addWebSourceFn: (input: unknown) => addWebSource(input),
  deleteWebsiteFn: (input: unknown) => deleteWebsite(input),
  setWebsiteAvailabilityFn: (input: unknown) => setAvailability(input),
  syncWebsiteFn: (input: unknown) => syncWebsite(input),
}))
vi.mock('@/lib/server/functions/assistant-website-notices', () => ({
  dismissWebsiteDropNoticeFn: (input: { data: { id: string } }) => dismissNotice(input),
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({ listAssistantDocumentsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({ listSnippetsFn: vi.fn() }))

import { WebsitesView } from '../websites-view'
import { WEBSITES_POLL_MS } from '@/lib/client/queries/assistant-knowledge'
import { useTrainingSectionHead } from '../../training-sections'

function WebsitesViewInPage() {
  return <WebsitesView head={useTrainingSectionHead('websites')} />
}

function renderView() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <WebsitesViewInPage />
      </IntlProvider>
    </QueryClientProvider>
  )
}

function rowOf(label: string): HTMLElement {
  const row = screen.getByText(label).closest<HTMLElement>('[data-slot="knowledge-row"]')
  if (!row) throw new Error(`no row for ${label}`)
  return row
}

beforeEach(() => {
  state.held = new Set(['ai.customer.manage', 'ai.teammate.manage'])
  state.sites = []
  state.notices = []
})
afterEach(() => {
  cleanup()
  addWebSource.mockReset()
  deleteWebsite.mockReset()
  setAvailability.mockReset()
  syncWebsite.mockReset()
})

describe('WebsitesView', () => {
  it('says why a new website is gone, naming the website that has it, until dismissed', async () => {
    state.sites = [site('w1', 'acme.com')]
    state.notices = [
      { id: 'w2', site: 'acme.com/docs', holder: 'acme.com' },
      { id: 'w3', site: 'acme.com/pricing', holder: 'acme.com/pricing' },
    ]
    renderView()
    expect(
      await screen.findByText(
        'Nothing new found at acme.com/docs, so it was not added. acme.com already covers it.'
      )
    ).toBeTruthy()
    // Held under the same name: no sentence naming a website after itself.
    expect(
      screen.getByText(
        'Nothing new found at acme.com/pricing, so it was not added. It is already in this list.'
      )
    ).toBeTruthy()

    const notices = screen.getByTestId('website-drop-notices')
    await userEvent.click(within(notices).getAllByRole('button', { name: 'Dismiss' })[0])

    expect(dismissNotice).toHaveBeenCalledWith({ data: { id: 'w2' } })
    await waitFor(() => expect(screen.queryByText(/acme\.com\/docs/)).toBeNull())
    expect(screen.getByText(/acme\.com\/pricing, so it was not added/)).toBeTruthy()
  })

  it('a website removed by the sync the list was waiting on brings its notice in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      state.sites = [site('w1', 'acme.com'), site('w2', 'acme.com/docs', { syncing: true })]
      renderView()
      await screen.findByText('acme.com/docs')
      expect(screen.queryByTestId('website-drop-notices')).toBeNull()

      // The run removes the website and records its notice together.
      state.sites = [site('w1', 'acme.com')]
      state.notices = [{ id: 'w2', site: 'acme.com/docs', holder: 'acme.com' }]
      const readsBefore = listWebsites.mock.calls.length
      await vi.advanceTimersByTimeAsync(WEBSITES_POLL_MS)

      expect(
        await screen.findByText(
          'Nothing new found at acme.com/docs, so it was not added. acme.com already covers it.'
        )
      ).toBeTruthy()
      // The row leaves and its notice arrives in the same single read.
      expect(screen.queryByText('acme.com/docs')).toBeNull()
      expect(listWebsites.mock.calls.length - readsBefore).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows no notice when no website was removed', async () => {
    state.sites = [site('w1', 'acme.com')]
    renderView()
    await screen.findByText('acme.com')
    expect(screen.queryByTestId('website-drop-notices')).toBeNull()
  })

  it('shows one row per website with its page count and last sync', async () => {
    state.sites = [
      site('w1', 'docs.acme.com', { pageCount: 342 }),
      site('w2', 'acme.com/legal', {
        pageCount: 12,
        lastSyncedAt: null,
        availability: { agent: false, copilot: true },
      }),
    ]
    renderView()
    expect(await screen.findByText('docs.acme.com')).toBeTruthy()
    expect(screen.getByText('342 pages · synced 2 days ago')).toBeTruthy()
    // Never synced yet: the count alone.
    expect(within(rowOf('acme.com/legal')).getByText('12 pages')).toBeTruthy()
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="knowledge-row"]')]
    expect(rows).toHaveLength(2)
    expect(within(rows[1]).getByText('Copilot only')).toBeTruthy()
    // The normal state is quiet: no failure chip on either row.
    expect(document.querySelector('[data-chip="problem"]')).toBeNull()
  })

  it('says quietly when a website reached its page limit, and only then', async () => {
    state.sites = [
      site('w1', 'docs.acme.com', { pageCount: 100, pageLimit: 100 }),
      site('w2', 'acme.com/legal', { pageCount: 12 }),
      site('w3', 'help.acme.com', { pageCount: 100, pageLimit: 100, lastSyncedAt: null }),
    ]
    renderView()
    await screen.findByText('docs.acme.com')
    expect(
      within(rowOf('docs.acme.com')).getByText('Page limit reached (100) · synced 2 days ago')
    ).toBeTruthy()
    expect(within(rowOf('help.acme.com')).getByText('Page limit reached (100)')).toBeTruthy()
    expect(within(rowOf('acme.com/legal')).queryByText(/limit/)).toBeNull()
    expect(within(rowOf('acme.com/legal')).getByText('12 pages · synced 2 days ago')).toBeTruthy()
    // A note, not a problem.
    expect(document.querySelector('[data-chip="problem"]')).toBeNull()
  })

  it('shows a failed-pages chip only when pages failed, and lists them with why in the menu', async () => {
    state.sites = [
      site('w1', 'docs.acme.com', { pageCount: 342 }),
      site('w2', 'acme.com/legal', {
        pageCount: 12,
        failedPages: [
          { id: 'p1', url: 'https://acme.com/legal/old', reason: 'not_found', failedAt: null },
          { id: 'p2', url: 'https://acme.com/legal/x', reason: 'unreachable', failedAt: null },
        ],
      }),
    ]
    renderView()
    await screen.findByText('docs.acme.com')
    expect(within(rowOf('docs.acme.com')).queryByText(/failed/)).toBeNull()
    expect(within(rowOf('acme.com/legal')).getByText('2 pages failed')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Actions for acme.com/legal' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('Failed pages')).toBeTruthy()
    expect(within(menu).getByText('/legal/old')).toBeTruthy()
    expect(within(menu).getByText('Page not found')).toBeTruthy()
    expect(within(menu).getByText('/legal/x')).toBeTruthy()
    expect(within(menu).getByText('Could not connect')).toBeTruthy()
  })

  it('Sync now asks the server for that website and shows it in progress', async () => {
    state.sites = [site('w1', 'docs.acme.com'), site('w2', 'acme.com/legal')]
    syncWebsite.mockImplementation(async () => {
      state.sites = [site('w1', 'docs.acme.com', { syncing: true }), site('w2', 'acme.com/legal')]
      return { queued: true }
    })
    renderView()
    await screen.findByText('docs.acme.com')
    await userEvent.click(within(rowOf('docs.acme.com')).getByRole('button', { name: 'Sync now' }))
    expect(syncWebsite).toHaveBeenCalledWith({ data: { id: 'w1' } })
    const button = await within(rowOf('docs.acme.com')).findByRole('button', { name: 'Syncing…' })
    expect(button).toHaveProperty('disabled', true)
    expect(
      within(rowOf('acme.com/legal')).getByRole('button', { name: 'Sync now' })
    ).toHaveProperty('disabled', false)
  })

  it('a new whole site shows Syncing while its crawl runs, then its page count, with no reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      state.sites = [site('w1', 'docs.acme.com')]
      // The add returns once the address is stored; the crawl is queued.
      addWebSource.mockImplementation(async () => {
        state.sites = [
          site('w1', 'docs.acme.com'),
          site('w2', 'help.acme.com', { pageCount: 1, lastSyncedAt: null, syncing: true }),
        ]
        return { ok: true, source: {} }
      })
      renderView()
      await screen.findByText('docs.acme.com')
      await user.click(screen.getByRole('button', { name: 'Add website' }))
      const dialog = await screen.findByRole('dialog')
      await user.type(within(dialog).getByLabelText('Address'), 'help.acme.com')
      await user.click(within(dialog).getByRole('button', { name: 'Add website' }))
      expect(
        await within(await waitFor(() => rowOf('help.acme.com'))).findByRole('button', {
          name: 'Syncing…',
        })
      ).toBeTruthy()

      // The crawl finishes on the server; the list is read again while a row syncs.
      state.sites = [
        site('w1', 'docs.acme.com'),
        site('w2', 'help.acme.com', { pageCount: 3, lastSyncedAt: new Date() }),
      ]
      await vi.advanceTimersByTimeAsync(WEBSITES_POLL_MS)
      await waitFor(() =>
        expect(
          within(rowOf('help.acme.com')).getByRole('button', { name: 'Sync now' })
        ).toBeTruthy()
      )
      expect(within(rowOf('help.acme.com')).getByText(/^3 pages · synced/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pages from before websites show, but offer nothing to change until they have a website', async () => {
    state.sites = [site(null, 'old.acme.com', { pageCount: 3 })]
    renderView()
    await screen.findByText('old.acme.com')
    expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Actions for old.acme.com' })).toBeNull()
  })

  it('shows an empty state', async () => {
    renderView()
    expect(await screen.findByText('No websites yet')).toBeTruthy()
  })

  it('is the Websites section of Training, anchored at #websites', async () => {
    renderView()
    const heading = await screen.findByRole('heading', { name: 'Websites' })
    expect(heading.closest('section')?.id).toBe('websites')
  })

  it('adds a whole site with its path filters as crawl globs', async () => {
    state.sites = [site('w1', 'docs.acme.com')]
    addWebSource.mockResolvedValue({ ok: true, source: {} })
    renderView()
    await screen.findByText('docs.acme.com')
    await userEvent.click(screen.getByRole('button', { name: 'Add website' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Public pages only. Synced every week.')).toBeTruthy()
    await userEvent.type(within(dialog).getByLabelText('Address'), 'help.acme.com')
    await userEvent.type(within(dialog).getByLabelText('Only paths starting with'), '/docs/')
    await userEvent.type(within(dialog).getByLabelText('Skip paths starting with'), '/blog/')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add website' }))
    await waitFor(() =>
      expect(addWebSource).toHaveBeenCalledWith({
        data: {
          url: 'https://help.acme.com/',
          crawl: true,
          includePaths: ['/docs/*'],
          excludePaths: ['/blog/*'],
          availability: { agent: true, copilot: true },
        },
      })
    )
  })

  it('adds just one page, without path filters', async () => {
    addWebSource.mockResolvedValue({ ok: true, source: {} })
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Add website' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'https://acme.com/legal')
    await userEvent.click(within(dialog).getByText('Just this page'))
    expect(within(dialog).queryByLabelText('Only paths starting with')).toBeNull()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add website' }))
    await waitFor(() =>
      expect(addWebSource).toHaveBeenCalledWith({
        data: {
          url: 'https://acme.com/legal',
          crawl: false,
          availability: { agent: true, copilot: true },
        },
      })
    )
  })

  async function addAndFail(outcome: () => void, scope: 'site' | 'page' = 'site') {
    outcome()
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Add website' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'https://acme.com/docs')
    if (scope === 'page') await userEvent.click(within(dialog).getByText('Just this page'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add website' }))
    return (await within(dialog).findByRole('alert')).textContent
  }

  it.each([
    ['not_found', 'Page not found'],
    ['forbidden', 'Needs a sign-in'],
    ['blocked', 'Address not allowed'],
    ['not_html', 'Not a web page'],
    ['unreachable', 'Could not connect'],
  ])('a refused add (%s) says why', async (reason, text) => {
    const alert = await addAndFail(() => addWebSource.mockResolvedValue({ ok: false, reason }))
    expect(alert).toBe(text)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it.each([
    [
      { id: 'w1', seedUrl: 'https://acme.com/', mode: 'site', label: 'acme.com' },
      'acme.com/docs/intro is already part of acme.com. Change who uses it there.',
    ],
    [
      {
        id: 'w3',
        seedUrl: 'https://acme.com/docs/intro',
        mode: 'site',
        label: 'acme.com/docs/intro',
      },
      'acme.com/docs/intro is already added. Change who uses it in the list.',
    ],
    [
      {
        id: 'w2',
        seedUrl: 'https://acme.com/docs/intro',
        mode: 'page',
        label: 'acme.com/docs/intro',
      },
      'acme.com/docs/intro is already added. Change who uses it in the list.',
    ],
    [null, 'acme.com/docs/intro is already added.'],
  ])('a page already added is refused, naming where it lives (%#)', async (website, text) => {
    state.sites = []
    const alert = await addAndFail(
      () =>
        addWebSource.mockResolvedValue({
          ok: false,
          reason: 'already_added',
          url: 'https://acme.com/docs/intro',
          website,
        }),
      'page'
    )
    expect(addWebSource).toHaveBeenCalledWith({
      data: expect.objectContaining({ url: 'https://acme.com/docs', crawl: false }),
    })
    expect(alert).toBe(text)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByLabelText('Address')).toHaveProperty('value', 'https://acme.com/docs')
  })

  it('an add that fails for another reason says the address could not be read', async () => {
    expect(
      await addAndFail(() => addWebSource.mockResolvedValue({ ok: false, reason: 'error' }))
    ).toBe("Couldn't read this address.")
    cleanup()
    expect(await addAndFail(() => addWebSource.mockRejectedValue(new Error('boom')))).toBe(
      "Couldn't read this address."
    )
  })

  it('refuses an address that is not a web address without calling the server', async () => {
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Add website' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'not a site')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add website' }))
    expect(await within(dialog).findByText('Enter a web address.')).toBeTruthy()
    expect(addWebSource).not.toHaveBeenCalled()
  })

  it('deletes the website in one call after confirming', async () => {
    state.sites = [site('w1', 'docs.acme.com', { pageCount: 2 })]
    deleteWebsite.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Delete'))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteWebsite).toHaveBeenCalledTimes(1))
    expect(deleteWebsite).toHaveBeenCalledWith({ data: { id: 'w1' } })
  })

  it('sets who uses the website from Used by', async () => {
    state.sites = [site('w1', 'docs.acme.com', { pageCount: 2 })]
    setAvailability.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Used by'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Agent' }))
    await waitFor(() =>
      expect(setAvailability).toHaveBeenCalledWith({
        data: { id: 'w1', availability: { agent: false, copilot: true } },
      })
    )
  })

  it('never lets a Copilot-only manager sync, delete or change a website the Agent is on', async () => {
    state.held = new Set(['ai.teammate.manage'])
    state.sites = [site('w1', 'docs.acme.com')]
    renderView()
    await screen.findByText('docs.acme.com')
    expect(screen.queryByRole('button', { name: /Sync now/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Actions for docs.acme.com' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Delete')).toBeNull()
    await userEvent.click(within(menu).getByText('Used by'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('switch', { name: 'Agent' })).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('switch', { name: 'Copilot' })).toHaveProperty('disabled', true)
  })
})
