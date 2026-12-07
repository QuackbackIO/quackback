// @vitest-environment happy-dom
/**
 * The edit modal sends an entry's launcher choice only when the admin changed
 * it. Under Dot the editor offers no choice, so saving there never rewrites
 * a value stored through the API.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogId } from '@quackback/ids'

const { mutate, launcherUpdates, sidebarProps } = vi.hoisted(() => ({
  mutate: vi.fn(),
  launcherUpdates: { current: 'dot' as 'card' | 'dot' | null },
  sidebarProps: { current: null as null | Record<string, unknown> },
}))

vi.mock('@/lib/client/mutations/changelog', () => ({
  useUpdateChangelog: () => ({ mutate, isPending: false, isError: false }),
}))
vi.mock('@/lib/client/queries/changelog', () => ({
  changelogQueries: {
    detail: (id: string) => ({
      queryKey: ['changelog', 'detail', id],
      queryFn: async () => ({
        id,
        title: 'Faster search',
        content: 'Search is faster.',
        contentJson: null,
        linkedPosts: [],
        categories: [],
        status: 'draft',
        publishedAt: null,
        displayDate: null,
        featuredImageUrl: null,
        segmentIds: [],
        announceOnLauncher: false,
        author: { name: 'Sam' },
      }),
    }),
  },
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
vi.mock('../use-workspace-announces', () => ({
  useWorkspaceLauncherUpdates: () => launcherUpdates.current,
}))
vi.mock('../changelog-form-fields', () => ({ ChangelogFormFields: () => null }))
vi.mock('../changelog-metadata-sidebar-content', () => ({
  ChangelogMetadataSidebarContent: () => null,
}))
vi.mock('../changelog-metadata-sidebar', () => ({
  ChangelogMetadataSidebar: (props: Record<string, unknown>) => {
    sidebarProps.current = props
    return null
  },
}))
vi.mock('@/components/shared/modal-header', () => ({ ModalHeader: () => null }))
vi.mock('@/components/shared/modal-footer', () => ({
  ModalFooter: ({ submitLabel }: { submitLabel: string; children?: ReactNode }) => (
    <button type="submit">{submitLabel}</button>
  ),
}))

const { ChangelogModalContent } = await import('../changelog-modal')

function renderModal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <QueryClientProvider client={client}>
        <ChangelogModalContent entryId={'changelog_1' as ChangelogId} onClose={vi.fn()} />
      </QueryClientProvider>
    </IntlProvider>
  )
}

async function save() {
  fireEvent.click(await screen.findByRole('button', { name: 'Save draft' }))
  await waitFor(() => expect(mutate).toHaveBeenCalled())
  return mutate.mock.calls.at(-1)?.[0] as Record<string, unknown>
}

afterEach(() => {
  mutate.mockClear()
  sidebarProps.current = null
  document.body.innerHTML = ''
})

describe('ChangelogModalContent launcher choice', () => {
  it('passes Dot to the sidebar and leaves the stored choice alone on save', async () => {
    launcherUpdates.current = 'dot'
    renderModal()
    await waitFor(() => expect(sidebarProps.current?.announceOnLauncher).toBe(false))
    expect(sidebarProps.current?.launcherUpdates).toBe('dot')
    const payload = await save()
    expect(payload).not.toHaveProperty('announceOnLauncher')
  })

  it('sends the choice once the admin picks one under Card', async () => {
    launcherUpdates.current = 'card'
    renderModal()
    await waitFor(() => expect(sidebarProps.current?.announceOnLauncher).toBe(false))
    const onChange = sidebarProps.current?.onAnnounceOnLauncherChange as (v: boolean) => void
    act(() => onChange(true))
    const payload = await save()
    expect(payload).toMatchObject({ announceOnLauncher: true })
  })
})
