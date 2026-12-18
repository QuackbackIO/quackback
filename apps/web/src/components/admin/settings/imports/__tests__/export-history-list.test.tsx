// @vitest-environment happy-dom
/**
 * <ExportHistoryList> + <ExportWorkspaceAction> — the workspace export card:
 * history rendering (empty/completed/expired/failed) and the start button's
 * in-flight behavior.
 */
import { act } from 'react'
import { hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { formatIn, restoreRuntimeLocale, setRuntimeLocale } from '@/test/runtime-locale'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createIntl, IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import { englishIntl, renderInEnglish } from '@/test/english-intl'

const { history } = vi.hoisted(() => ({ history: { runs: [] as unknown[] } }))
vi.mock('@/lib/server/functions/data-runs', () => ({
  listExportRunsFn: vi.fn(async () => history.runs),
  listImportRunsFn: vi.fn(async () => []),
}))

const { ExportHistoryList } = await import('../export-history-list')
const { formatBytesIn, summarizeEntityCountsIn } = await import('../imports-words')
const formatBytes = (bytes: number) => formatBytesIn(englishIntl, bytes)
const summarizeEntityCounts = (counts: Record<string, number>) =>
  summarizeEntityCountsIn(englishIntl, counts)
const { ExportWorkspaceAction } = await import('../export-workspace-action')

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const completedRun = {
  id: 'export_run_1',
  status: 'completed',
  fileName: 'quackback-export-acme-2026-07-17.zip',
  sizeBytes: 4_200_000,
  entityCounts: { posts: 1204, post_votes: 5632, post_comments: 310, users: 86 },
  error: null,
  createdAt: new Date(Date.now() - 3600_000).toISOString(),
  finishedAt: new Date(Date.now() - 3500_000).toISOString(),
  expiresAt: new Date(Date.now() + 6 * 86400_000).toISOString(),
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

/** The export history the server answers with. */
function serveRuns(runs: unknown[]) {
  history.runs = runs
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  history.runs = []
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('formatBytes', () => {
  it('formats bytes, KB, and MB', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(4_200_000)).toBe('4.0 MB')
  })
})

describe('summarizeEntityCounts', () => {
  it('shows the first three entities with a "+N more" tail', () => {
    expect(summarizeEntityCounts(completedRun.entityCounts)).toBe(
      '1,204 posts · 5,632 post votes · 310 post comments +1 more'
    )
  })

  it('renders a hyphen for empty counts', () => {
    expect(summarizeEntityCounts({})).toBe('-')
  })

  it('names the record kinds, the tail and the sizes in German', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(summarizeEntityCountsIn(german, completedRun.entityCounts)).toBe(
      '1.204 Beiträge · 5.632 Stimmen für Beiträge · 310 Kommentare zu Beiträgen +1 weitere'
    )
    expect(summarizeEntityCountsIn(german, { posts: 1 })).toBe('1 Beitrag')
    expect(formatBytesIn(german, 4_200_000)).toBe('4,0 MB')
  })
})

describe('<ExportHistoryList>', () => {
  it('shows the empty state when there are no runs', async () => {
    serveRuns([])
    renderWithClient(<ExportHistoryList />)
    expect(await screen.findByText('No exports yet')).toBeTruthy()
  })

  it('renders a completed run with size, contents, and a download link', async () => {
    serveRuns([completedRun])
    renderWithClient(<ExportHistoryList />)

    expect(await screen.findByText('4.0 MB')).toBeTruthy()
    expect(screen.getByText(/1,204 posts/)).toBeTruthy()
    expect(screen.getByText('Completed').className).toContain('text-muted-foreground')
    expect(screen.getByText('Completed').getAttribute('data-slot')).not.toBe('badge')
    const link = screen.getByRole('link', { name: /ZIP/ })
    expect(link.getAttribute('href')).toBe('/api/export/runs/export_run_1/download')
  })

  it('keeps the server download link when the browser formats expiry in a different zone', async () => {
    const client = new QueryClient()
    const year = new Date().getUTCFullYear() + 1
    const expiresAt = `${year}-06-30T21:15:00-04:00`
    client.setQueryData(['export-runs'], [{ ...completedRun, expiresAt }])
    const view = (
      <IntlProvider locale="en" messages={{}}>
        <QueryClientProvider client={client}>
          <ExportHistoryList />
        </QueryClientProvider>
      </IntlProvider>
    )
    const container = document.createElement('div')
    const errors: unknown[] = []
    let root: Root | undefined
    try {
      setRuntimeLocale('en-US', 'America/Los_Angeles')
      container.innerHTML = renderToString(view)
      const link = container.querySelector('a[href$="/download"]')
      expect(link).not.toBeNull()
      const serverText = container.textContent

      setRuntimeLocale('en-US', 'Pacific/Kiritimati')
      await act(async () => {
        root = hydrateRoot(container, view, { onRecoverableError: (error) => errors.push(error) })
      })

      expect(errors).toEqual([])
      expect(container.querySelector('a[href$="/download"]')).toBe(link)
      expect(serverText).toContain(`Available until ${year}-07-01 01:15 UTC`)
      const localExpiry = formatIn('en', 'Pacific/Kiritimati', expiresAt, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })
      expect(container.textContent).toContain(`Available until ${localExpiry}`)
    } finally {
      await act(async () => root?.unmount())
      restoreRuntimeLocale()
      client.clear()
    }
  })

  it('shows Expired instead of a link past expires_at', async () => {
    serveRuns([{ ...completedRun, expiresAt: new Date(Date.now() - 1000).toISOString() }])
    renderWithClient(<ExportHistoryList />)
    expect(await screen.findByText('Expired')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('shows the error message for a failed run', async () => {
    serveRuns([
      {
        ...completedRun,
        status: 'failed',
        error: 'S3 unreachable',
        entityCounts: null,
        sizeBytes: null,
      },
    ])
    renderWithClient(<ExportHistoryList />)
    expect(await screen.findByText('S3 unreachable')).toBeTruthy()
    expect(screen.getByText('Failed')).toBeTruthy()
  })
})

describe('<ExportWorkspaceAction>', () => {
  it('starts an export on click', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (urlOf(input) === '/api/export/workspace' && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({ runId: 'export_run_new' }, 202))
      }
      return Promise.resolve(jsonResponse({}, 404))
    })
    vi.stubGlobal('fetch', fetchMock)

    renderWithClient(<ExportWorkspaceAction />)
    const button = await screen.findByRole('button', { name: /^Export$/ })
    fireEvent.click(button)

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            urlOf(input) === '/api/export/workspace' && (init as RequestInit)?.method === 'POST'
        )
      ).toBe(true)
    })
  })

  it('is disabled and shows progress while a run is in flight', async () => {
    serveRuns([{ ...completedRun, status: 'running', entityCounts: null, sizeBytes: null }])
    renderWithClient(<ExportWorkspaceAction />)
    const button = await screen.findByRole('button', { name: /Exporting…/ })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/started/)).toBeTruthy()
  })
})
