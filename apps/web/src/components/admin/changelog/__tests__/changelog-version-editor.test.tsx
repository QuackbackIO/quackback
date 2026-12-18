// @vitest-environment happy-dom
/**
 * One language's version of a changelog entry: "Mark as up to date" saves
 * the edits on screen before marking, so the refetch after never replaces
 * them with the old text; the entry's own save can save them too; and
 * someone who can only read drafts sees the version without any way to change it.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogId } from '@quackback/ids'

const { calls, fns } = vi.hoisted(() => {
  const calls: string[] = []
  const version = {
    locale: 'de',
    title: 'Dunkelmodus',
    content: 'Der Dunkelmodus ist da.',
    contentJson: null,
    status: 'published' as const,
    sourceRevision: 1,
    checkResult: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
  }
  const fns = {
    getChangelogTranslationFn: vi.fn(async () => version),
    saveChangelogTranslationFn: vi.fn(async ({ data }: { data: { title: string } }) => {
      calls.push(`save:${data.title}`)
      return { ...version, title: data.title }
    }),
    markChangelogTranslationCurrentFn: vi.fn(async () => {
      calls.push('mark-current')
      return version
    }),
    setChangelogTranslationStatusFn: vi.fn(),
    deleteChangelogTranslationFn: vi.fn(),
    translateChangelogEntryFn: vi.fn(),
  }
  return { calls, fns }
})

vi.mock('@/lib/server/functions/changelog-translations', () => fns)
vi.mock('@/lib/client/hooks/use-image-upload', () => ({
  useImageUpload: () => ({ upload: vi.fn() }),
}))
vi.mock('@/components/ui/rich-text-editor', () => ({
  RichTextEditor: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="body" data-disabled={String(!!disabled)} />
  ),
}))

const { ChangelogVersionEditor } = await import('../changelog-version-editor')

function renderEditor(props: {
  canEdit?: boolean
  onSaveEditsChange?: (save: (() => Promise<boolean>) | null) => void
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <QueryClientProvider client={client}>
        <ChangelogVersionEditor
          entryId={'changelog_1' as ChangelogId}
          locale="de"
          ownLocale="en"
          state="needs_update"
          aiAvailable={false}
          own={{ title: 'Dark mode', contentJson: null }}
          canEdit={props.canEdit ?? true}
          onSaveEditsChange={props.onSaveEditsChange}
        />
      </QueryClientProvider>
    </IntlProvider>
  )
}

afterEach(() => {
  calls.length = 0
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe('ChangelogVersionEditor', () => {
  it('saves the edited title before marking the version up to date', async () => {
    renderEditor({})
    const title = await screen.findByLabelText('Title')
    fireEvent.change(title, { target: { value: 'Dunkelmodus, überall' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark as up to date' }))
    await waitFor(() => expect(calls).toEqual(['save:Dunkelmodus, überall', 'mark-current']))
  })

  it('marks an unedited version up to date without saving it again', async () => {
    renderEditor({})
    await screen.findByLabelText('Title')
    fireEvent.click(screen.getByRole('button', { name: 'Mark as up to date' }))
    await waitFor(() => expect(calls).toEqual(['mark-current']))
  })

  it("hands the modal a save for the edits on screen, for the entry's own save", async () => {
    let save: (() => Promise<boolean>) | null = null
    renderEditor({ onSaveEditsChange: (s) => (save = s) })
    const title = await screen.findByLabelText('Title')
    fireEvent.change(title, { target: { value: 'Dunkelmodus, neu' } })
    await waitFor(() => expect(save).not.toBeNull())
    await expect(save!()).resolves.toBe(true)
    expect(calls).toEqual(['save:Dunkelmodus, neu'])
  })

  it('shows the version read-only to someone who cannot manage the changelog', async () => {
    renderEditor({ canEdit: false })
    const title = await screen.findByLabelText('Title')
    expect(title).toHaveProperty('readOnly', true)
    expect(screen.getByTestId('body').dataset.disabled).toBe('true')
    expect(screen.getByTestId('changelog-version-needs-update')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })
})
