import { renderInEnglish } from '@/test/english-intl'
// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { ReactElement } from 'react'
import { screen, cleanup, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/lib/server/functions/admin', () => ({
  listSegmentsFn: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/server/functions/changelog', () => ({
  searchShippedPostsFn: vi.fn().mockResolvedValue([]),
}))
vi.mock('@/lib/client/queries/changelog', () => ({
  changelogSettingsQueries: {
    get: () => ({
      queryKey: ['changelog-settings'],
      queryFn: async () => ({ emailsDisabled: false }),
    }),
  },
  changelogCategoryQueries: {
    list: () => ({ queryKey: ['changelog-categories'], queryFn: async () => [] }),
  },
}))
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  useImageUpload: () => ({ upload: vi.fn() }),
}))

import { ChangelogMetadataSidebarContent } from '../changelog-metadata-sidebar-content'

afterEach(cleanup)

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
}

const baseProps = {
  publishState: { type: 'draft' as const },
  onPublishStateChange: () => {},
  linkedPostIds: [],
  onLinkedPostsChange: () => {},
  categoryIds: [],
  onCategoriesChange: () => {},
  notify: true,
  onNotifyChange: () => {},
}

const LABEL = 'On the launcher'

describe('<ChangelogMetadataSidebarContent> on the launcher', () => {
  it('shows nothing while the widget shows no updates on its launcher', () => {
    renderWithClient(
      <ChangelogMetadataSidebarContent
        {...baseProps}
        launcherUpdates={null}
        announceOnLauncher={true}
      />
    )
    expect(screen.queryByText(LABEL)).not.toBeInTheDocument()
  })

  it('offers Card and Dot for the entry when the widget shows a card', () => {
    renderWithClient(
      <ChangelogMetadataSidebarContent
        {...baseProps}
        launcherUpdates="card"
        announceOnLauncher={true}
      />
    )
    const group = screen.getByRole('radiogroup', { name: LABEL })
    expect(group).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Card' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Dot' })).toHaveAttribute('aria-checked', 'false')
    expect(
      screen.getByText('Shown above the launcher until opened or dismissed.')
    ).toBeInTheDocument()
  })

  it('reflects an entry kept to the dot', () => {
    renderWithClient(
      <ChangelogMetadataSidebarContent
        {...baseProps}
        launcherUpdates="card"
        announceOnLauncher={false}
      />
    )
    expect(screen.getByRole('radio', { name: 'Dot' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Marks the launcher, no card.')).toBeInTheDocument()
  })

  it('reports a change through onAnnounceOnLauncherChange', () => {
    const onChange = vi.fn()
    renderWithClient(
      <ChangelogMetadataSidebarContent
        {...baseProps}
        launcherUpdates="card"
        announceOnLauncher={true}
        onAnnounceOnLauncherChange={onChange}
      />
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Dot' }))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('shows Dot as a read-only row when the widget shows a dot', () => {
    const onChange = vi.fn()
    renderWithClient(
      <ChangelogMetadataSidebarContent
        {...baseProps}
        launcherUpdates="dot"
        announceOnLauncher={true}
        onAnnounceOnLauncherChange={onChange}
      />
    )
    expect(screen.getByText(LABEL)).toBeInTheDocument()
    expect(screen.getByText('Dot')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(onChange).not.toHaveBeenCalled()
  })
})
