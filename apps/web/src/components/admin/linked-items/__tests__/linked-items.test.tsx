// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'
import { automaticCreationLabel } from '@/components/admin/settings/integrations/provider-words'
import { LinkedItems } from '../linked-items'

const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), message: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
const azure = {
  name: 'Azure DevOps',
  integrationType: 'azure_devops',
  scope: 'azure',
  destination: 'Web:Bug',
  canCreate: true,
  canLink: true,
}
const github = {
  ...azure,
  name: 'GitHub',
  integrationType: 'github',
  scope: 'github',
  destination: 'qb/web',
}
const link = {
  id: 'link',
  integrationType: 'azure_devops',
  externalId: '523',
  externalDisplayId: 'AB#523',
  externalUrl: 'https://dev.azure.com/qb/web/_workitems/edit/523',
  remoteTitle: 'Calendar export',
  remoteState: 'Active',
  remoteAssigneeName: 'Ruth',
  remoteAssigneeAvatarUrl: 'https://example.org/ruth.png',
}
function show(trackers = [azure], canEdit = true) {
  const props = {
    sourceId: 'post',
    title: 'Export calendar',
    links: [link],
    trackers,
    canEdit,
    onCreate: vi.fn().mockResolvedValue({ state: 'queued' }),
    onLink: vi.fn().mockResolvedValue({ externalDisplayId: 'AB#523' }),
    onSearch: vi
      .fn()
      .mockResolvedValue([{ externalId: '523', displayId: 'AB#523', title: 'Search result' }]),
    onUnlink: vi.fn().mockResolvedValue({ success: true }),
    onRefresh: vi.fn(),
  }
  renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <LinkedItems {...props} />
    </QueryClientProvider>
  )
  return props
}
const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }))
async function openDialog(name: string) {
  await click(name)
  // Wait for the real lazy import before querying the dialog's controls.
  await act(async () => {
    await import('../linked-item-dialog')
  })
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
describe('linked items', () => {
  it('uses the selected tracker noun and keeps the chosen destination bound to create', async () => {
    const props = show([github, azure])
    await openDialog('Create or link item')
    await click('Azure DevOps')
    const title = screen.getByRole('textbox', { name: 'Work item title' })
    expect((title as HTMLInputElement).value).toBe('Export calendar')
    expect(screen.getByText(/Web:Bug/)).toBeTruthy()
    fireEvent.change(title, { target: { value: 'Release planning' } })
    await click('Create work item')
    await waitFor(() =>
      expect(props.onCreate).toHaveBeenCalledWith({
        integrationType: 'azure_devops',
        scope: 'azure',
        title: 'Release planning',
      })
    )
    expect(toast.success).not.toHaveBeenCalled()
  })
  it('selects a single tracker and uses a stable remote ID from search', async () => {
    const props = show()
    await openDialog('Create or link work item')
    await click('Existing work item')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Azure DevOps work items' }), {
      target: { value: 'calendar' },
    })
    fireEvent.click(await screen.findByText('Search result'))
    await click('Link work item')
    await waitFor(() =>
      expect(props.onLink).toHaveBeenCalledWith({
        integrationType: 'azure_devops',
        scope: 'azure',
        issue: '523',
      })
    )
  })
  it('allows a typed key when search is temporarily unavailable', async () => {
    const props = show()
    props.onSearch.mockRejectedValueOnce(new Error('offline'))
    await openDialog('Create or link work item')
    await click('Existing work item')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'AB#523' } })
    await waitFor(() => expect(props.onSearch).toHaveBeenCalledOnce())
    await click('Link work item')
    await waitFor(() =>
      expect(props.onLink).toHaveBeenCalledWith(expect.objectContaining({ issue: 'AB#523' }))
    )
  })
  it('accepts a pasted URL without waiting for search', async () => {
    const props = show()
    await openDialog('Create or link work item')
    await click('Existing work item')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: link.externalUrl } })
    await click('Link work item')
    await waitFor(() =>
      expect(props.onLink).toHaveBeenCalledWith(
        expect.objectContaining({ issue: link.externalUrl })
      )
    )
    expect(props.onSearch).not.toHaveBeenCalled()
  })
  it('shows the assignee and remote state without edit controls to a read-only teammate', () => {
    show([azure], false)
    expect(screen.getByRole('link').getAttribute('target')).toBe('_blank')
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Ruth' })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('lets Undo cancel a removal, including after a tracker disconnects', async () => {
    const props = show([])
    await click('Unlink AB#523')
    expect(screen.queryByRole('link')).toBeNull()
    const { action, onAutoClose } = toast.mock.calls[0][1]
    action.onClick()
    onAutoClose()
    await screen.findByRole('link')
    expect(props.onUnlink).not.toHaveBeenCalled()
    await click('Unlink AB#523')
    toast.mock.calls[1][1].onAutoClose()
    expect(props.onUnlink).toHaveBeenCalledWith('link')
  })
  it('selects the right articles for the automatic creation setting', () => {
    expect(automaticCreationLabel(ENGLISH_INTL, 'github')).toBe('Create an issue automatically')
    expect(automaticCreationLabel(ENGLISH_INTL, 'azure_devops')).toBe(
      'Create a work item automatically'
    )
    expect(automaticCreationLabel(ENGLISH_INTL, 'notion')).toBe('Create a page automatically')
  })
})
