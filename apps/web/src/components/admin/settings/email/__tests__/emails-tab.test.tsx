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
vi.mock('@/lib/server/functions/email-preview', () => ({
  renderEmailPreviewFn: vi.fn(async ({ data }: { data: { purposeId: string } }) => ({
    subject: `Sample subject of ${data.purposeId}`,
    html: '<html><head></head><body>Sample body</body></html>',
    text: 'Sample body',
    from: null,
  })),
  sendEmailTestFn: vi.fn(async () => ({ ok: true, to: 'me@acme.test', subject: 'S' })),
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
const switchFns = await import('@/lib/server/functions/email-switches')
const { emailSwitchQueries } = await import('@/lib/client/queries/email-switches')

const ALL_ON = {
  feedback: true,
  supportInbox: true,
  supportTickets: true,
  changelog: true,
  statusPage: true,
}

let client: QueryClient

async function renderTab() {
  await client.fetchQuery(emailSwitchQueries.list())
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
  vi.mocked(switchFns.getEmailSwitchesFn).mockImplementation(
    async () => server.map((s) => ({ ...s })) as never
  )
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
  it('groups emails in settings-menu order with a Tickets sub-group and the security row', async () => {
    await renderTab()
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

  it('names Workflows without a link for a viewer who cannot open it', async () => {
    permissions = new Set(['settings.manage'])
    await renderTab()
    expect(screen.queryByRole('link', { name: /Set in Workflows/ })).toBeNull()
    expect(screen.getByText('Set in Workflows')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Edit in Portal/ })).toBeNull()
  })

  it('hides the groups of modules that are off', async () => {
    flags = {
      feedback: true,
      supportInbox: false,
      supportTickets: false,
      changelog: false,
      statusPage: false,
    }
    await renderTab()
    expect(listed()).toEqual(['Feedback & Roadmaps'])
    expect(screen.queryByRole('switch', { name: 'Closing message' })).toBeNull()
  })

  it('hides Feedback & Roadmaps when feedback is off, as the Sender tab does', async () => {
    flags = { ...ALL_ON, feedback: false }
    await renderTab()
    expect(listed()).toEqual(['Support', 'Changelog', 'Status'])
  })

  it('filters rows by name as the viewer types', async () => {
    await renderTab()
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
    expect(screen.getByRole('status').textContent).toBe('No emails match')
  })

  it('announces how many emails a search finds', async () => {
    await renderTab()
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.textContent).toBe('')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search emails' }), {
      target: { value: 'ticket re' },
    })
    expect(status.textContent).toBe('3 emails')
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search emails' }), {
      target: { value: 'password' },
    })
    expect(status.textContent).toBe('1 email')
  })

  it('disables a switch the viewer cannot change, and says why', async () => {
    server = server.map((s) =>
      s.id === 'feedback.moderation_decision' ? { ...s, canChange: false } : s
    )
    await renderTab()
    const moderation = switchOf('Moderation decision')
    expect(moderation.hasAttribute('disabled')).toBe(true)
    const reason = document.getElementById(moderation.getAttribute('aria-describedby')!)
    expect(reason?.textContent).toBe('Needs Moderation access')
    expect(switchOf('New comment').hasAttribute('disabled')).toBe(false)
  })

  it('turns a team-only email off at once, with no dialog', async () => {
    await renderTab()
    fireEvent.click(switchOf('New message'))
    await waitFor(() => expect(setCalls).toEqual([{ purposeId: 'support.new_message', on: false }]))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(switchOf('New message').getAttribute('aria-checked')).toBe('false')
  })

  it('asks before turning off a customer email, and changes nothing on Cancel', async () => {
    await renderTab()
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
    await renderTab()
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
    await renderTab()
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

  it('shows a half-off Ticket resolved as off, saying who still gets it', async () => {
    server = server.map((s) => (s.id === 'tickets.resolved' ? { ...s, on: false } : s))
    await renderTab()
    const resolved = switchOf('Ticket resolved')
    expect(resolved.getAttribute('aria-checked')).toBe('false')
    const described = (resolved.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
    expect(described).toContain('Now only to your team')
  })

  it('turns the missing copy of a half-off Ticket resolved back on in one click, with no confirm', async () => {
    server = server.map((s) => (s.id === 'tickets.resolved' ? { ...s, on: false } : s))
    await renderTab()
    fireEvent.click(switchOf('Ticket resolved'))
    await waitFor(() => expect(setCalls).toEqual([{ purposeId: 'tickets.resolved', on: true }]))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() =>
      expect(switchOf('Ticket resolved').getAttribute('aria-checked')).toBe('true')
    )
    expect(screen.queryByText('Now only to your team')).toBeNull()
  })

  it('ignores a second click while the first change is on its way', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { setEmailPurposeOnFn } = await import('@/lib/server/functions/email-switches')
    const real = vi.mocked(setEmailPurposeOnFn).getMockImplementation()!
    vi.mocked(setEmailPurposeOnFn).mockImplementationOnce(async (arg) => {
      await gate
      return real(arg as never)
    })
    await renderTab()
    fireEvent.click(switchOf('New message'))
    await waitFor(() => expect(switchOf('New message').hasAttribute('disabled')).toBe(true))
    fireEvent.click(switchOf('New message'))
    release()
    await waitFor(() => expect(switchOf('New message').hasAttribute('disabled')).toBe(false))
    expect(setCalls).toEqual([{ purposeId: 'support.new_message', on: false }])
    expect(switchOf('New message').getAttribute('aria-checked')).toBe('false')
  })

  it('keeps a row that is still saving when another row finishes first', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { getEmailSwitchesFn, setEmailPurposeOnFn } =
      await import('@/lib/server/functions/email-switches')
    const real = vi.mocked(setEmailPurposeOnFn).getMockImplementation()!
    vi.mocked(setEmailPurposeOnFn).mockImplementationOnce(async (arg) => {
      await gate
      return real(arg as never)
    })
    await renderTab()
    const reads = vi.mocked(getEmailSwitchesFn).mock.calls.length
    fireEvent.click(switchOf('New message'))
    fireEvent.click(switchOf('Note mention'))
    await waitFor(() =>
      expect(setCalls).toEqual([{ purposeId: 'support.note_mention', on: false }])
    )
    // No read while New message is still saving: it would put the old state back.
    expect(vi.mocked(getEmailSwitchesFn).mock.calls.length).toBe(reads)
    expect(switchOf('New message').getAttribute('aria-checked')).toBe('false')
    expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('false')
    release()
    await waitFor(() => expect(setCalls).toHaveLength(2))
    await waitFor(() => expect(switchOf('New message').hasAttribute('disabled')).toBe(false))
    expect(switchOf('New message').getAttribute('aria-checked')).toBe('false')
    expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('false')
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
    await renderTab()
    // The read after the failure never answers: the switch goes back on its own.
    vi.mocked(getEmailSwitchesFn).mockImplementationOnce(() => new Promise(() => {}))
    fireEvent.click(switchOf('Note mention'))
    await waitFor(() => expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('false'))
    release()
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(toastError.mock.calls[0][1]).toBe('Could not turn off Note mention')
    await waitFor(() => expect(switchOf('Note mention').getAttribute('aria-checked')).toBe('true'))
  })

  it('puts back only the copy that failed when a combined row half lands', async () => {
    failOn = 'tickets.resolved_watching'
    const { getEmailSwitchesFn } = await import('@/lib/server/functions/email-switches')
    await renderTab()
    // Reads after the change never answer: what shows is the change's own result.
    vi.mocked(getEmailSwitchesFn).mockImplementation(() => new Promise(() => {}))
    fireEvent.click(switchOf('Ticket resolved'))
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    // The customer copy is off, the watching team's copy is back on: half off.
    await waitFor(() => expect(screen.getByText('Now only to your team')).toBeTruthy())
    expect(switchOf('Ticket resolved').getAttribute('aria-checked')).toBe('false')
  })

  it('opens a row in a sheet whose switch stays in step with the row', async () => {
    await renderTab()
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
    await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'New changelog entry' }))
    const sheet = await screen.findByRole('dialog')
    await waitFor(() => expect(sheet.textContent).toContain('Acme <hello@acme.io>'))
    expect(within(sheet).getByRole('link', { name: 'Change' }).getAttribute('href')).toBe(
      '/admin/settings/email?tab=sender#send-from'
    )
  })

  it('previews the email a row opens', async () => {
    await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Note mention' }))
    const sheet = await screen.findByRole('dialog')
    expect((await within(sheet).findByTestId('email-preview-subject')).textContent).toBe(
      'Sample subject of support.note_mention'
    )
    expect(within(sheet).getByTitle('Preview of Note mention').getAttribute('sandbox')).toBe('')
  })

  it('opens New comment from Preview an email, branded or not', async () => {
    const { unmount } = await renderTab()
    fireEvent.click(screen.getByRole('button', { name: 'Preview an email' }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByRole('switch', { name: 'New comment' })).toBeTruthy()
    expect((await within(sheet).findByTestId('email-preview-subject')).textContent).toBe(
      'Sample subject of feedback.new_comment'
    )
    unmount()
    branding = { name: 'Acme', brandingConfig: {}, brandingData: { name: 'Acme', logoUrl: null } }
    await renderTab()
    expect(screen.getByRole('button', { name: 'Preview an email' })).toBeTruthy()
  })

  it('shows the brand, or asks for one when none is set', async () => {
    const { unmount } = await renderTab()
    expect(screen.getByText('Every email uses your workspace brand')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Main colour #4f46e5' })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Edit in Portal/ }).getAttribute('href')).toBe(
      '/admin/settings/portal/customise'
    )
    unmount()
    branding = { name: 'Acme', brandingConfig: {}, brandingData: { name: 'Acme', logoUrl: null } }
    await renderTab()
    expect(screen.getByText('Emails use the standard look until you set your brand.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Set your brand' })).toBeTruthy()
  })
})
