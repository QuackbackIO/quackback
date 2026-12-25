// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  previewWorkspaceDeletionFn,
  wipeCloudWorkspaceFn,
} from '@/lib/server/functions/workspace-wipe'
import { WorkspaceDangerCard } from '../workspace-danger-card'

vi.mock('@/lib/server/functions/workspace-wipe', () => ({
  previewWorkspaceDeletionFn: vi.fn(async () => null),
  wipeCloudWorkspaceFn: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}))

describe('WorkspaceDangerCard', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('renders nothing when there is no irreversible action to offer', () => {
    const { container } = renderInEnglish(<WorkspaceDangerCard cloudEnabled={false} />)
    expect(container.textContent).toBe('')
  })

  it('holds only an outline Delete workspace action, never an export', () => {
    renderInEnglish(<WorkspaceDangerCard cloudEnabled />)
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Delete workspace' })
    expect(button.classList.contains('text-destructive')).toBe(true)
    expect(button.classList.contains('bg-destructive')).toBe(false)
    expect(button.classList.contains('bg-primary')).toBe(false)
    expect(screen.queryByText(/export/i)).toBeNull()
  })

  it('names the restore window and what happens after it, and describes no hosting', async () => {
    renderInEnglish(<WorkspaceDangerCard cloudEnabled />)
    expect(screen.getByText(/restore it from your Quackback dashboard for 30 days/i)).toBeTruthy()
    expect(screen.queryByText(/until it is purged/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    await screen.findByText(/any paid plan won't renew/i)
    const dialog = screen.getByRole('alertdialog').textContent ?? ''
    expect(dialog).not.toMatch(/fleet/i)
    expect(dialog).toMatch(/offline/i)
    expect(dialog).toMatch(/permanently deleted/i)
    expect(dialog).toMatch(/any paid plan won't renew/i)
  })

  it.each([false, true])('handles missing dates with paid set to %s', async (paid) => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({
      host: 'portal.example.test',
      paid,
      planName: paid ? 'Pro' : null,
      openInvoice: false,
      endsAt: null,
      purgeAt: '2099-03-22T00:00:00.000Z',
    })
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    await screen.findByText(/portal.example.test/)
    expect(Boolean(screen.queryByText(/any paid plan won't renew/i))).toBe(paid)
    expect(Boolean(screen.queryByText('Cancel plan and delete workspace'))).toBe(paid)
    expect(screen.queryByText('Your Pro plan ends')).toBeNull()
  })

  it('keeps a confirmed paid deletion open for retry', async () => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({
      host: 'portal.example.test',
      paid: true,
      planName: 'Pro',
      openInvoice: false,
      endsAt: '2099-03-12T00:00:00.000Z',
      purgeAt: '2099-03-22T00:00:00.000Z',
    })
    vi.mocked(wipeCloudWorkspaceFn)
      .mockResolvedValueOnce({ wiped: false, reason: 'billing_stop_failed' })
      .mockResolvedValueOnce({ wiped: false, reason: 'billing_stop_failed' })
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    expect(await screen.findByText('Your Pro plan ends')).toBeTruthy()
    expect(screen.getByText(/portal.example.test/)).toBeTruthy()
    expect(screen.getAllByText(/2099/)).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Type Acme to confirm'), { target: { value: 'Acme' } })
    fireEvent.click(screen.getByText('Cancel plan and delete workspace'))
    expect(await screen.findByText('Nothing was deleted')).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByText('Try again').closest('button')?.disabled).toBe(false)
    )
    fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(wipeCloudWorkspaceFn).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Nothing was deleted')).toBeTruthy()
  })

  const PAID = {
    host: 'portal.example.test',
    paid: true,
    planName: 'Pro',
    openInvoice: false,
    endsAt: '2099-03-12T00:00:00.000Z',
    purgeAt: '2099-03-22T00:00:00.000Z',
  }
  const titles = () =>
    Array.from(screen.getByRole('alertdialog').querySelectorAll('li strong')).map(
      (el) => el.textContent
    )

  it.each([
    ['before', PAID.endsAt, ['Your Pro plan ends', 'Permanently deleted']],
    ['after', '2099-11-12T00:00:00.000Z', ['Permanently deleted', 'Your Pro plan ends']],
  ])('lists the dates in order when the plan ends %s the purge', async (_when, endsAt, order) => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({ ...PAID, endsAt })
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    await screen.findByText('Your Pro plan ends')
    expect(titles()).toEqual(['Goes offline for everyone', ...order])
  })

  it('says an unpaid invoice is still due, and still lets the owner delete', async () => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({ ...PAID, openInvoice: true })
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    expect(await screen.findByText(/unpaid invoice is still due/)).toBeTruthy()
    expect(screen.queryByText(/won't be billed/)).toBeNull()
    fireEvent.change(screen.getByLabelText('Type Acme to confirm'), { target: { value: 'Acme' } })
    await waitFor(() =>
      expect(screen.getByText('Cancel plan and delete workspace').closest('button')?.disabled).toBe(
        false
      )
    )
  })

  /** Opens the dialog and waits for the preview, answered or not, to settle. */
  async function openSettled() {
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    const dialog = screen.getByRole('alertdialog')
    await waitFor(() => expect(dialog.querySelector('ol')?.getAttribute('aria-busy')).toBe('false'))
    return dialog
  }

  it('holds the delete back until the workspace name is typed', async () => {
    let settle!: (preview: null) => void
    vi.mocked(previewWorkspaceDeletionFn).mockReturnValueOnce(
      new Promise<null>((resolve) => {
        settle = resolve
      })
    )
    renderInEnglish(<WorkspaceDangerCard cloudEnabled workspaceName="Acme" />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    const dialog = screen.getByRole('alertdialog')
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Delete workspace'
    )!
    const type = (value: string) =>
      fireEvent.change(screen.getByLabelText('Type Acme to confirm'), { target: { value } })

    // While the preview is pending, even the right name does not release it.
    expect(confirm.disabled).toBe(true)
    type('Acme')
    expect(confirm.disabled).toBe(true)
    type('')

    settle(null)
    await waitFor(() => expect(dialog.querySelector('ol')?.getAttribute('aria-busy')).toBe('false'))
    expect(confirm.disabled).toBe(true)
    type('Acm')
    expect(confirm.disabled).toBe(true)
    type('Acme')
    expect(confirm.disabled).toBe(false)
  })

  it.each([
    ['no preview', null],
    ['a purge date that is not a date', { ...PAID, purgeAt: 'soon' }],
  ])('says "In 30 days" in the dialog with %s', async (_case, preview) => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce(preview)
    const dialog = await openSettled()
    const purge = within(dialog).getByText('Permanently deleted').closest('li')!
    expect(within(purge).getByText('In 30 days')).toBeTruthy()
  })

  it('gives no dated plan row for a plan end that has passed', async () => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({
      ...PAID,
      endsAt: '2020-03-12T00:00:00.000Z',
    })
    const dialog = await openSettled()
    expect(within(dialog).queryByText('Your Pro plan ends')).toBeNull()
    expect(dialog.textContent).not.toContain('2020')
    const plan = within(dialog)
      .getByText(/any paid plan won't renew/i)
      .closest('li')!
    expect(plan.querySelector('span')?.textContent).toBe('')
  })

  it.each([
    ['a dated paid plan', PAID, true],
    ['nothing paid', { ...PAID, paid: false }, false],
    ['a paid plan without a name', { ...PAID, planName: null }, false],
    ['a plan end that has passed', { ...PAID, endsAt: '2020-03-12T00:00:00.000Z' }, false],
    ['no preview', null, false],
  ])('says whether restoring renews the plan with %s', async (_case, preview, renews) => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce(preview as never)
    const dialog = await openSettled()
    const purge = within(dialog).getByText('Permanently deleted').closest('li')!
    expect(purge.textContent).toContain('Until then you can restore it from your dashboard.')
    expect(purge.textContent?.includes('your plan renews again')).toBe(renews)
  })

  it('lets the action labels wrap inside the dialog', async () => {
    vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce(PAID)
    const dialog = await openSettled()
    const confirm = within(dialog).getByText('Cancel plan and delete workspace')
    expect(confirm.classList.contains('whitespace-normal')).toBe(true)
    expect(confirm.parentElement?.classList.contains('sm:flex-wrap-reverse')).toBe(true)
    expect(confirm.classList.contains('whitespace-nowrap')).toBe(false)
  })

  describe('for a viewer away from UTC', () => {
    const originalTz = process.env.TZ
    afterEach(() => {
      if (originalTz === undefined) delete process.env.TZ
      else process.env.TZ = originalTz
    })

    // The billing page shows the same plan end in the viewer's own zone.
    it('names the day the billing page names', async () => {
      process.env.TZ = 'Asia/Tokyo'
      vi.mocked(previewWorkspaceDeletionFn).mockResolvedValueOnce({
        ...PAID,
        endsAt: '2099-03-12T23:30:00.000Z',
      })
      const dialog = await openSettled()
      expect(within(dialog).getByText('Mar 13, 2099')).toBeTruthy()
    })
  })

  it('confirms before calling the delete, and calls it with the wipe confirmation', async () => {
    vi.mocked(wipeCloudWorkspaceFn).mockResolvedValue({ dashboardUrl: '/' } as never)
    const assign = vi.fn()
    Object.defineProperty(window, 'location', { value: { assign }, configurable: true })
    renderInEnglish(<WorkspaceDangerCard cloudEnabled />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    expect(wipeCloudWorkspaceFn).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Type delete to confirm'), {
      target: { value: 'delete' },
    })
    const dialog = screen.getByRole('alertdialog')
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent === 'Delete workspace'
    )!
    await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(wipeCloudWorkspaceFn).toHaveBeenCalledWith({ data: { confirm: 'wipe' } })
    )
  })
})
