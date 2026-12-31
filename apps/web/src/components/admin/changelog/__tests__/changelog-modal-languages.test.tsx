// @vitest-environment happy-dom
/**
 * The entry editor with the changelog's languages on. On a language's tab the
 * entry's own save (the footer) saves that language's edits first, and stops
 * when they fail, so closing the editor never drops them. Someone who can
 * only read drafts gets every language read-only and no email count.
 */
import { useEffect, type ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogId } from '@quackback/ids'

const { calls, mutate, saveVersion, canManage, sidebarProps, versionProps } = vi.hoisted(() => {
  const calls: string[] = []
  return {
    calls,
    mutate: vi.fn(() => calls.push('save-entry')),
    saveVersion: vi.fn(async () => {
      calls.push('save-version')
      return true
    }),
    canManage: { current: true },
    sidebarProps: { current: null as null | Record<string, unknown> },
    versionProps: { current: null as null | Record<string, unknown> },
  }
})

vi.mock('@/lib/client/mutations/changelog', () => ({
  useUpdateChangelog: () => ({ mutate, isPending: false, isError: false }),
}))
vi.mock('@/lib/client/queries/changelog', () => ({
  changelogQueries: {
    detail: (id: string) => ({
      queryKey: ['changelog', 'detail', id],
      queryFn: async () => ({
        id,
        title: 'Dark mode',
        content: 'Dark mode is here.',
        contentJson: null,
        linkedPosts: [],
        categories: [],
        status: 'published',
        publishedAt: new Date('2026-12-01T00:00:00Z'),
        displayDate: null,
        featuredImageUrl: null,
        segmentIds: [],
        announceOnLauncher: false,
        author: { name: 'Sam' },
      }),
    }),
  },
}))
vi.mock('@/lib/server/functions/changelog-translations', () => ({
  getChangelogLanguagesFn: async () => ({
    locale: 'en',
    languages: [{ locale: 'de', state: 'published' }],
    aiAvailable: false,
  }),
}))
vi.mock('../use-workspace-announces', () => ({ useWorkspaceLauncherUpdates: () => null }))
vi.mock('../changelog-form-fields', () => ({ ChangelogFormFields: () => null }))
vi.mock('../changelog-email-audience', () => ({ ChangelogEmailAudience: () => null }))
vi.mock('../changelog-metadata-sidebar-content', () => ({
  ChangelogMetadataSidebarContent: () => null,
}))
vi.mock('../changelog-metadata-sidebar', () => ({
  ChangelogMetadataSidebar: (props: Record<string, unknown>) => {
    sidebarProps.current = props
    return null
  },
}))
vi.mock('@tanstack/react-router', () => ({ Link: () => null }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: () => canManage.current,
  useCanOpenSettingsPage: () => true,
}))
vi.mock('../changelog-version-editor', () => ({
  changelogVersionKeys: { languages: (id: string) => ['changelog', 'languages', id] },
  ChangelogVersionEditor: (props: {
    onSaveEditsChange?: (save: (() => Promise<boolean>) | null) => void
  }) => {
    versionProps.current = props
    const { onSaveEditsChange } = props
    useEffect(() => {
      onSaveEditsChange?.(saveVersion)
      return () => onSaveEditsChange?.(null)
    }, [onSaveEditsChange])
    return <p>German version</p>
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

async function openGerman() {
  fireEvent.click(await screen.findByRole('tab', { name: /Deutsch/ }))
  await screen.findByText('German version')
}

afterEach(() => {
  calls.length = 0
  vi.clearAllMocks()
  canManage.current = true
  sidebarProps.current = versionProps.current = null
  document.body.innerHTML = ''
})

describe('ChangelogModalContent with languages', () => {
  it("saves the open language's edits before the entry", async () => {
    renderModal()
    await openGerman()
    fireEvent.click(screen.getByRole('button', { name: 'Update and publish' }))
    await waitFor(() => expect(calls).toEqual(['save-version', 'save-entry']))
  })

  it('names the open language as the tab of what is shown', async () => {
    renderModal()
    await openGerman()
    expect(screen.getByRole('tabpanel', { name: /Deutsch/ })).toHaveTextContent('German version')
  })

  it("does not save the entry when the language's edits fail to save", async () => {
    saveVersion.mockImplementationOnce(async () => {
      calls.push('save-version')
      return false
    })
    renderModal()
    await openGerman()
    fireEvent.click(screen.getByRole('button', { name: 'Update and publish' }))
    await waitFor(() => expect(calls).toEqual(['save-version']))
    expect(mutate).not.toHaveBeenCalled()
  })

  it('shows every language read-only, with no email count, to someone who cannot manage', async () => {
    canManage.current = false
    renderModal()
    await openGerman()
    expect(versionProps.current).toMatchObject({ canEdit: false })
    await waitFor(() => expect(sidebarProps.current).not.toBeNull())
    expect(sidebarProps.current?.emailAudience).toBeUndefined()
  })
})
