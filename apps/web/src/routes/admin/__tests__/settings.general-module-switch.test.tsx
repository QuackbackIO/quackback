// @vitest-environment happy-dom
/**
 * A module switch on General shows what the admin chose, and stays disabled,
 * while its save is on its way, including on a copy of the page mounted after
 * leaving and coming back. Once the save lands and the workspace flags are
 * fresh it shows the stored value; if the save fails it shows the one before.
 */
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from '@/lib/shared/types'

/** The workspace flags in the root route context, and what the server holds. */
const workspace = vi.hoisted(() => ({
  contextFlags: null as unknown as FeatureFlags,
  serverFlags: null as unknown as FeatureFlags,
  /** Holds the root route's refresh until the test lets it finish. */
  refresh: null as Promise<void> | null,
}))
const updateFeatureFlagsFn = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useLoaderData: () => ({ cloudIdentity: null }),
    useSearch: () => ({}),
  }),
  // Re-running the root route's beforeLoad reads the flags as stored.
  useRouter: () => ({
    invalidate: async () => {
      await workspace.refresh
      workspace.contextFlags = workspace.serverFlags
    },
  }),
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useWorkspaceSettings: () => ({ name: 'Acme', featureFlags: workspace.contextFlags }),
  useManagedFieldPaths: () => [],
}))
vi.mock('@/lib/server/functions/feature-flags', () => ({ updateFeatureFlagsFn }))
vi.mock('@/lib/server/functions/settings', () => ({ updateWorkspaceNameFn: vi.fn() }))
vi.mock('@/lib/server/functions/cloud-identity', () => ({
  getCloudIdentityFn: vi.fn(),
  updateCloudIdentityFn: vi.fn(),
}))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/admin/settings/workspace-identity-card', () => ({
  WorkspaceIdentityCard: () => null,
}))
vi.mock('@/components/admin/settings/workspace-data-card', () => ({
  WorkspaceDataCard: () => null,
}))
vi.mock('@/components/admin/settings/workspace-danger-card', () => ({
  WorkspaceDangerCard: () => null,
}))
vi.mock('@/components/admin/settings/language/language-card', () => ({
  LanguageCard: () => null,
}))
vi.mock('@/components/shared/area-messages', () => ({
  AreaMessages: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

const { Route } = await import('../settings.general')
const GeneralPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component

let qc: QueryClient

function renderPage() {
  return renderInEnglish(
    <QueryClientProvider client={qc}>
      <GeneralPage />
    </QueryClientProvider>
  )
}

function holdSave() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  updateFeatureFlagsFn.mockReturnValue(
    new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
  )
  return {
    land: () => {
      workspace.serverFlags = { ...workspace.serverFlags, helpCenter: true }
      resolve()
    },
    fail: () => reject(new Error('boom')),
  }
}

const helpCenter = () => screen.getByRole('switch', { name: /Help Center/ })

beforeEach(() => {
  workspace.contextFlags = { ...DEFAULT_FEATURE_FLAGS, helpCenter: false }
  workspace.serverFlags = workspace.contextFlags
  workspace.refresh = null
  qc = new QueryClient()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('General module switch while its save is on its way', () => {
  it('shows the choice after leaving the page and coming back, and the stored value once the save lands', async () => {
    const save = holdSave()
    renderPage()
    expect(helpCenter().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(helpCenter())
    await vi.waitFor(() => expect(updateFeatureFlagsFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage()
    await vi.waitFor(() => expect(helpCenter().getAttribute('aria-checked')).toBe('true'))
    expect(helpCenter()).toHaveProperty('disabled', true)

    // The save lands before the workspace flags are read again: the switch
    // holds the choice, still disabled, until they are.
    let refreshed!: () => void
    workspace.refresh = new Promise<void>((resolve) => (refreshed = resolve))
    save.land()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(helpCenter().getAttribute('aria-checked')).toBe('true')
    expect(helpCenter()).toHaveProperty('disabled', true)

    refreshed()
    await vi.waitFor(() => expect(helpCenter()).toHaveProperty('disabled', false))
    expect(helpCenter().getAttribute('aria-checked')).toBe('true')
  })

  it('shows the value from before on a copy mounted mid-save when the save fails', async () => {
    const save = holdSave()
    renderPage()
    fireEvent.click(helpCenter())
    await vi.waitFor(() => expect(updateFeatureFlagsFn).toHaveBeenCalledTimes(1))
    cleanup()

    renderPage()
    await vi.waitFor(() => expect(helpCenter().getAttribute('aria-checked')).toBe('true'))
    save.fail()

    await vi.waitFor(() => expect(helpCenter()).toHaveProperty('disabled', false))
    expect(helpCenter().getAttribute('aria-checked')).toBe('false')
  })
})
