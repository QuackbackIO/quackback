// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { EMAIL_PURPOSES } from '@quackback/email/purposes'

type Switch = { id: string; mode: string; on: boolean; canChange: boolean }

/** The server's switches: what the list reads, changed by each set call that succeeds. */
let server: Switch[] = []
const setCalls: Array<{ purposeId: string; on: boolean }> = []
let failOn: string | null = null
const toastError = vi.fn()

vi.mock('@/lib/server/functions/email-switches', () => ({
  getEmailSwitchesFn: vi.fn(async () => server.map((s) => ({ ...s }))),
  setEmailPurposeOnFn: vi.fn(async ({ data }: { data: { purposeId: string; on: boolean } }) => {
    setCalls.push(data)
    if (data.purposeId === failOn) throw new Error('refused')
    server = server.map((s) => (s.id === data.purposeId ? { ...s, on: data.on } : s))
    return server.find((s) => s.id === data.purposeId)
  }),
}))
vi.mock('@/lib/server/functions/channel-accounts', () => ({
  getEmailChannelConfigFn: vi.fn(async () => null),
  getSurfaceSenderFn: vi.fn(async () => ({ from: 'Acme <hello@acme.io>' })),
}))
vi.mock('@/lib/client/error-notice', () => ({
  toastError: (...a: unknown[]) => toastError(...a),
}))

let flags: Record<string, boolean> = {}
let permissions = new Set<string>()
let branding: Record<string, unknown> = {}
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useFeatureFlags: () => flags,
  usePermissions: () => permissions,
  useWorkspaceSettings: () => branding,
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    hash,
    children,
    className,
  }: {
    to: string
    search?: Record<string, string>
    hash?: string
    children: React.ReactNode
    className?: string
  }) => (
    <a
      href={`${to}${search ? `?${new URLSearchParams(search)}` : ''}${hash ? `#${hash}` : ''}`}
      className={className}
    >
      {children}
    </a>
  ),
}))

const { EmailsTab } = await import('../emails-tab')
const { emailSwitchQueries } = await import('@/lib/client/queries/email-switches')

const ALL_ON = {
  feedback: true,
  supportInbox: true,
  supportTickets: true,
  changelog: true,
  statusPage: true,
}

let client: QueryClient

function renderTab() {
  client.setQueryData(emailSwitchQueries.list().queryKey, server.map((s) => ({ ...s })) as never)
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <QueryClientProvider client={client}>
        <EmailsTab />
      </QueryClientProvider>
    </IntlProvider>
  )
}

const switchOf = (name: string) => screen.getByRole('switch', { name })
const listed = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)

beforeEach(() => {
  server = EMAIL_PURPOSES.map((p) => ({
    id: p.id,
    mode: p.mode,
    on: true,
    canChange: p.mode === 'switch',
  }))
  setCalls.length = 0
  failOn = null
  toastError.mockReset()
  flags = { ...ALL_ON }
  permissions = new Set([
    'settings.manage',
    'settings.branding',
    'routing.manage',
    'workflow.manage',
  ])
  branding = {
    name: 'Acme',
    brandingConfig: { light: { primary: '#4f46e5' } },
    brandingData: { name: 'Acme', logoUrl: null },
  }
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
})
afterEach(cleanup)

describe('Emails tab', () => {
  it('groups emails in settings-menu order with a Tickets sub-group and the security row', () => {
    renderTab()
    expect(listed()).toEqual(['Feedback & Roadmaps', 'Support', 'Changelog', 'Status'])
    const support = screen.getByRole('region', { name: 'Support' })
    expect(within(support).getByRole('heading', { level: 3, name: 'Tickets' })).toBeTruthy()
    expect(within(support).getByRole('switch', { name: 'Reply while offline' })).toBeTruthy()
    expect(within(support).getByText('Always sent')).toBeTruthy()
    expect(within(support).getByRole('link', { name: /Set in Workflows/ })).toBeTruthy()
    const security = screen.getByRole('button', { name: /Sign-in and security/ })
    expect(security.textContent).toContain('8 emails, such as sign-in links and password resets')
    expect(security.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Password reset')).toBeNull()
    fireEvent.click(security)
    expect(screen.getByText('Password reset')).toBeTruthy()
  })

  it('names Workflows without a link for a viewer who cannot open it', () => {
    permissions = new Set(['settings.manage'])
    renderTab()
    expect(screen.queryByRole('link', { name: /Set in Workflows/ })).toBeNull()
    expect(screen.getByText('Set in Workflows')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Edit in Portal/ })).toBeNull()
  })

  it('hides the groups of modules that are off', () => {
    flags = {
      feedback: true,
      supportInbox: false,
      supportTickets: false,
      changelog: false,
      statusPage: false,
    }
    renderTab()
    expect(listed()).toEqual(['Feedback & Roadmaps'])
    expect(screen.queryByRole('switch', { name: 'Closing message' })).toBeNull()
  })

  it('filters rows by name as the viewer types', () => {
    renderTab()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search emails' }), {
      target: { value: 'ticket re' },
    })
    expect(listed()).toEqual(['Support'])
    expect(screen.getByRole('switch', { name: 'Ticket resolved' })).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'New comment' })).toBeNull()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search emails' }), {
      target: { value: 'zzz' },
    })
    expect(screen.getByText('No emails match "zzz"')).toBeTruthy()
  })

  it('disables a switch the viewer cannot change, and says why', () => {
    server = server.map((s) =>
      s.id === 'feedback.moderation_decision' ? { ...s, canChange: false } : s
    )
    renderTab()
    const moderation = switchOf('Moderation decision')
    expect(moderation.hasAttribute('disabled')).toBe(true)
    const reason = document.getElementById(moderation.getAttribute('aria-describedby')!)
    expect(reason?.textContent).toBe('Needs Moderation access')
    expect(switchOf('New comment').hasAttribute('disabled')).toBe(false)
  })

  it('turns a team-only email off at once, with no dialog', async () => {
    renderTab()
    fireEvent.click(switchOf('New message'))
    await waitFor(() => expect(setCalls).toEqual([{ purposeId: 'support.new_message', on: false }]))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(switchOf('New message').getAttribute('aria-checked')).toBe('false')
  })

  it('asks before turning off a customer email, and changes nothing on Cancel', async () => {
    renderTab()
    fireEvent.click(switchOf('Closing message'))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Turn off Closing message?')).toBeTruthy()
    expect(dialog.textContent).toContain('the rating links it carries stop too')
    expect(dialog.textContent).toContain('You can turn it back on any time.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(setCalls).toEqual([])
    expect(switchOf('Closing message').getAttribute('aria-checked')).toBe('true')
  })

  it('turns a customer email off once confirmed, and back on with no dialog', async () => {
    renderTab()
    fireEvent.click(switchOf('New comment'))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() =>
      expect(setCalls).toEqual([{ purposeId: 'feedback.new_comment', on: false }])
    )
    await waitFor(() => expect(switchOf('New comment').getAttribute('aria-checked')).toBe('false'))
    fireEvent.click(switchOf('New comment'))
    await waitFor(() =>
      expect(setCalls.at(-1)).toEqual({ purposeId: 'feedback.new_comment', on: true })
    )
  })

  it('switches both Ticket resolved copies together', async () => {
    renderTab()
    fireEvent.click(switchOf('Ticket resolved'))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('Customers and your team both stop getting this email')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }))
    await waitFor(() =>
      expect(setCalls).toEqual([
        { purposeId: 'tickets.resolved', on: false },
        { purposeId: 'tickets.resolved_watching', on: false },
      ])
    )
    fireEvent.click(switchOf('Ticket resolved'))
    await waitFor(() => expect(setCalls).toHaveLength(4))
    expect(setCalls.slice(2)).toEqual([
      { purposeId: 'tickets.resolved', on: true },
      { purposeId: 'tickets.resolved_watching', on: true },
    ])
  })

  it('turns on only the copy that is off when Ticket resolved is half off', async () => {
    server = server.map((s) => (s.id === 'tickets.resolved' ? { ...s, on: false } : s))
    renderTab()
    expect(screen.getByText('Now only to your team')).toBeTruthy()
    // Half off reads as on: turning it off asks, then stops the copy still going.
    fireEvent.click(switchOf('Ticket resolved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() =>
      expect(setCalls).toEqual([{ purposeId: 'tickets.resolved_watching', on: false }])
    )
  })

  it('moves the switch at once, and puts it back with a toast when the change fails', async () => {
    failOn = 'support.note_mention'
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { getEmailSwitchesFn, setEmailPurposeOnFn } =
      await import('@/lib/server/functions/email-switches')
    const real = vi.mocked(setEmailPurposeOnFn).getMockImplementation()!
    vi.mocked(setEmailPurposeOnFn).mockImplementationOnce(async (arg) => {
      await gate
      return real(arg as never)
    })
    // The read after the failure never answers: the switch goes back on its own.
    vi.mocked(getEmailSwitchesFn).mockImplementationOnce(() => new Promise(() => {}))
    renderTab()
    fireEvent.click(switchOf('Note mention'))
    await waitFor(() => expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('false'))
    release()
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(toastError.mock.calls[0][1]).toBe('Could not turn off Note mention')
    await waitFor(() => expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('true'))
  })

  it('puts a combined row back when its second change fails after the first landed', async () => {
    failOn = 'tickets.resolved_watching'
    renderTab()
    fireEvent.click(switchOf('Ticket resolved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    // The list is read again, so it shows what the server now holds: half off.
    await waitFor(() => expect(screen.getByText('Now only to your team')).toBeTruthy())
    expect(switchOf('Ticket resolved').getAttribute('aria-checked')).toBe('true')
  })

  it('opens a row in a sheet whose switch stays in step with the row', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Note mention' }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Only this email')).toBeTruthy()
    expect(within(sheet).getByText('Your team')).toBeTruthy()
    const inSheet = within(sheet).getByRole('switch', { name: 'Note mention' })
    expect(inSheet.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(inSheet)
    await waitFor(() =>
      expect(setCalls).toEqual([{ purposeId: 'support.note_mention', on: false }])
    )
    await waitFor(() =>
      expect(
        within(screen.getByRole('dialog'))
          .getByRole('switch', { name: 'Note mention' })
          .getAttribute('aria-checked')
      ).toBe('false')
    )
  })

  it('shows the sender in the sheet with a way to the Sender tab', async () => {
    renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'New changelog entry' }))
    const sheet = await screen.findByRole('dialog')
    await waitFor(() => expect(sheet.textContent).toContain('Acme <hello@acme.io>'))
    expect(within(sheet).getByRole('link', { name: 'Change' }).getAttribute('href')).toBe(
      '/admin/settings/email?tab=sender#send-from'
    )
  })

  it('shows the brand, or asks for one when none is set', () => {
    const { unmount } = renderTab()
    expect(screen.getByText('Every email uses your workspace brand')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Main colour #4f46e5' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Edit in Portal/ }).getAttribute('href')).toBe(
      '/admin/settings/portal/customise'
    )
    unmount()
    branding = { name: 'Acme', brandingConfig: {}, brandingData: { name: 'Acme', logoUrl: null } }
    renderTab()
    expect(screen.getByText('Emails use the standard look until you set your brand.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Set your brand' })).toBeTruthy()
  })
})
