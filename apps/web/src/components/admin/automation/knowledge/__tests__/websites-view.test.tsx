// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

function page(id: string, url: string, over: Record<string, unknown> = {}) {
  return {
    id,
    url,
    title: id,
    enabled: true,
    availableToAgent: true,
    availableToCopilot: true,
    fetchedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    createdById: null,
    createdAt: new Date('2026-11-01'),
    updatedAt: new Date('2026-11-01'),
    ...over,
  }
}

const state = vi.hoisted(() => ({ pages: [] as unknown[], held: new Set<string>() }))
const addWebSource = vi.fn()
const deleteWebSource = vi.fn()
const setAvailability = vi.fn()

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => state.held.has(key),
}))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({
  listWebSourcesFn: async () => state.pages,
  addWebSourceFn: (input: unknown) => addWebSource(input),
  deleteWebSourceFn: (input: unknown) => deleteWebSource(input),
  setWebSourceAvailabilityFn: (input: unknown) => setAvailability(input),
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({ listAssistantDocumentsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({ listSnippetsFn: vi.fn() }))

import { WebsitesView } from '../websites-view'

function renderView(createRequest = 0) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (n: number) => (
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <WebsitesView createRequest={n} />
      </IntlProvider>
    </QueryClientProvider>
  )
  const utils = render(ui(createRequest))
  return { ...utils, press: (n: number) => utils.rerender(ui(n)) }
}

beforeEach(() => {
  state.held = new Set(['ai.customer.manage', 'ai.teammate.manage'])
  state.pages = []
})
afterEach(() => {
  cleanup()
  addWebSource.mockReset()
  deleteWebSource.mockReset()
  setAvailability.mockReset()
})

describe('WebsitesView', () => {
  it('shows one row per website with its page count and last sync', async () => {
    state.pages = [
      page('p1', 'https://docs.acme.com/'),
      page('p2', 'https://docs.acme.com/start'),
      page('p3', 'https://acme.com/legal/', { availableToAgent: false }),
    ]
    renderView()
    expect(await screen.findByText('docs.acme.com')).toBeTruthy()
    expect(screen.getByText('2 pages · synced 2 days ago')).toBeTruthy()
    expect(screen.getByText('acme.com/legal')).toBeTruthy()
    expect(screen.getByText('1 page · synced 2 days ago')).toBeTruthy()
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="knowledge-row"]')]
    expect(rows).toHaveLength(2)
    expect(within(rows[1]).getByText('Copilot only')).toBeTruthy()
  })

  it('shows an empty state', async () => {
    renderView()
    expect(await screen.findByText('No websites yet')).toBeTruthy()
  })

  it('adds a whole site with its path filters as crawl globs', async () => {
    state.pages = [page('p1', 'https://docs.acme.com/')]
    addWebSource.mockResolvedValue({})
    const { press } = renderView()
    await screen.findByText('docs.acme.com')
    press(1)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Public pages only.')).toBeTruthy()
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
    addWebSource.mockResolvedValue({})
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

  it('refuses an address that is not a web address without calling the server', async () => {
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Add website' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'not a site')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add website' }))
    expect(await within(dialog).findByText('Enter a web address.')).toBeTruthy()
    expect(addWebSource).not.toHaveBeenCalled()
  })

  it('deletes every page of a website after confirming', async () => {
    state.pages = [page('p1', 'https://docs.acme.com/'), page('p2', 'https://docs.acme.com/a')]
    deleteWebSource.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Delete'))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleteWebSource).toHaveBeenCalledTimes(2))
    expect(deleteWebSource).toHaveBeenCalledWith({ data: { id: 'p1' } })
    expect(deleteWebSource).toHaveBeenCalledWith({ data: { id: 'p2' } })
  })

  it('sets who uses every page of a website from Used by', async () => {
    state.pages = [page('p1', 'https://docs.acme.com/'), page('p2', 'https://docs.acme.com/a')]
    setAvailability.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Used by'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Agent' }))
    await waitFor(() => expect(setAvailability).toHaveBeenCalledTimes(2))
    for (const id of ['p1', 'p2']) {
      expect(setAvailability).toHaveBeenCalledWith({
        data: { id, availability: { agent: false, copilot: true } },
      })
    }
  })

  it('switching one side of a mixed website keeps the other side of each page as it was', async () => {
    state.pages = [
      page('p1', 'https://docs.acme.com/', { availableToAgent: false }),
      page('p2', 'https://docs.acme.com/a'),
    ]
    setAvailability.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Used by'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Copilot' }))
    await waitFor(() => expect(setAvailability).toHaveBeenCalledTimes(2))
    // The Copilot-only page goes to neither; it is never put on the Agent.
    expect(setAvailability).toHaveBeenCalledWith({
      data: { id: 'p1', availability: { agent: false, copilot: false } },
    })
    expect(setAvailability).toHaveBeenCalledWith({
      data: { id: 'p2', availability: { agent: true, copilot: false } },
    })
  })

  it('never lets a Copilot-only manager delete or change a website any Agent page is on', async () => {
    state.held = new Set(['ai.teammate.manage'])
    // One page on the Agent locks the whole website.
    state.pages = [
      page('p1', 'https://docs.acme.com/', { availableToAgent: false }),
      page('p2', 'https://docs.acme.com/a'),
    ]
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for docs.acme.com' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Delete')).toBeNull()
    await userEvent.click(within(menu).getByText('Used by'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('switch', { name: 'Agent' })).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('switch', { name: 'Copilot' })).toHaveProperty('disabled', true)
  })
})
