// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { englishIntl, renderInEnglish } from '@/test/english-intl'

/**
 * The preview in an email's sheet: the subject, the email in a frame that runs
 * nothing and opens nothing, desktop and phone widths, the plain text, a
 * picker for a row with several emails, and "Send test to me" with its toast.
 */

type Data = { purposeId: string; templateIndex?: number }
const renderCalls: Data[] = []
const sendCalls: Data[] = []
let sendResult: unknown = { ok: true, to: 'avery@acme.test', subject: 'S' }
const toastSuccess = vi.fn()
const toastErr = vi.fn()

vi.mock('@/lib/server/functions/email-preview', () => ({
  renderEmailPreviewFn: vi.fn(async ({ data }: { data: Data }) => {
    renderCalls.push(data)
    return {
      subject: `Subject of ${data.purposeId} #${data.templateIndex ?? 0}`,
      html: '<html><head><title>x</title></head><body><a href="https://acme.test">Open</a><p>Body text</p></body></html>',
      text: 'Plain words of the email',
      from: 'Acme <hello@acme.test>',
    }
  }),
  sendEmailTestFn: vi.fn(async ({ data }: { data: Data }) => {
    sendCalls.push(data)
    return sendResult
  }),
}))
let permissions = new Set<string>(['settings.manage'])
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => permissions,
}))
vi.mock('sonner', () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastErr(...a),
  },
}))

const { EmailPreview, previewDocument } = await import('../email-preview')
const { previewChoices } = await import('../email-rows')

function renderPreview(purposes: string[], name = 'New comment') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <EmailPreview name={name} purposes={purposes as never} />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  renderCalls.length = 0
  sendCalls.length = 0
  sendResult = { ok: true, to: 'avery@acme.test', subject: 'S' }
  toastSuccess.mockReset()
  toastErr.mockReset()
  permissions = new Set(['settings.manage'])
})
afterEach(cleanup)

describe('EmailPreview', () => {
  it('shows the subject and the email in a frame that runs and opens nothing', async () => {
    renderPreview(['feedback.new_comment'])
    expect((await screen.findByTestId('email-preview-subject')).textContent).toBe(
      'Subject of feedback.new_comment #0'
    )
    const frame = screen.getByTitle('Preview of New comment') as HTMLIFrameElement
    expect(frame.tagName).toBe('IFRAME')
    // An empty sandbox: no scripts, no same origin, no popups, no top navigation.
    expect(frame.getAttribute('sandbox')).toBe('')
    expect(frame.getAttribute('src')).toBeNull()
    const doc = frame.getAttribute('srcdoc') ?? ''
    expect(doc).toContain('<base target="_blank">')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain('Body text')
    expect(screen.getByText('Acme <hello@acme.test>')).toBeTruthy()
  })

  it('switches to phone width and to the plain text', async () => {
    renderPreview(['feedback.new_comment'])
    const frame = await screen.findByTestId('email-preview-frame')
    expect(frame.className).toContain('w-full')
    fireEvent.click(screen.getByRole('button', { name: 'Phone' }))
    expect(screen.getByTestId('email-preview-frame').className).toContain('w-[375px]')
    fireEvent.click(screen.getByRole('button', { name: 'Plain text' }))
    expect(screen.queryByTestId('email-preview-frame')).toBeNull()
    expect(screen.getByTestId('email-preview-text').textContent).toBe('Plain words of the email')
    expect(screen.getByRole('button', { name: 'Plain text' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
  })

  it('picks between the emails of a row that sends more than one', async () => {
    renderPreview(['status.incident_or_maintenance'], 'Incident or maintenance')
    await screen.findByText('Subject of status.incident_or_maintenance #0')
    fireEvent.click(screen.getByRole('button', { name: 'Maintenance' }))
    await screen.findByText('Subject of status.incident_or_maintenance #1')
    expect(renderCalls).toEqual([
      { purposeId: 'status.incident_or_maintenance', templateIndex: 0 },
      { purposeId: 'status.incident_or_maintenance', templateIndex: 1 },
    ])
  })

  it('shows no picker for a row with one email', async () => {
    renderPreview(['feedback.new_comment'])
    await screen.findByTestId('email-preview-subject')
    expect(screen.queryByRole('group', { name: 'Which email' })).toBeNull()
  })

  it('sends a test of the email shown and says where it went', async () => {
    renderPreview(['tickets.resolved', 'tickets.resolved_watching'], 'Ticket resolved')
    await screen.findByTestId('email-preview-subject')
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Sent to avery@acme.test'))
    expect(sendCalls).toEqual([{ purposeId: 'tickets.resolved_watching', templateIndex: 0 }])
  })

  it('words a refused test', async () => {
    sendResult = { ok: false, code: 'RATE_LIMITED' }
    renderPreview(['feedback.new_comment'])
    await screen.findByTestId('email-preview-subject')
    fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
    await waitFor(() =>
      expect(toastErr).toHaveBeenCalledWith('You can send 10 tests an hour. Try again later.')
    )
    sendResult = { ok: false, code: 'EMAIL_NOT_CONFIGURED' }
    fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
    await waitFor(() =>
      expect(toastErr).toHaveBeenCalledWith('No sending address is set up, so nothing was sent.')
    )
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})

describe('EmailPreview for a teammate who runs one product', () => {
  it('offers a test only of an email they can switch', async () => {
    permissions = new Set(['changelog.manage'])
    const { unmount } = renderPreview(['changelog.new_entry'], 'New changelog entry')
    await screen.findByTestId('email-preview-subject')
    expect(screen.getByRole('button', { name: 'Send test to me' })).toBeTruthy()
    unmount()
    renderPreview(['support.closing_message'], 'Closing message')
    await screen.findByTestId('email-preview-subject')
    expect(screen.queryByRole('button', { name: 'Send test to me' })).toBeNull()
  })

  it('offers no test of an always-sent email unless they manage settings', async () => {
    permissions = new Set(['channel_account.manage'])
    renderPreview(['support.team_reply'], 'Reply from your team')
    await screen.findByTestId('email-preview-subject')
    expect(screen.queryByRole('button', { name: 'Send test to me' })).toBeNull()
  })

  it('words a refusal the server gives anyway', async () => {
    sendResult = { ok: false, code: 'FORBIDDEN' }
    renderPreview(['feedback.new_comment'])
    await screen.findByTestId('email-preview-subject')
    fireEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
    await waitFor(() =>
      expect(toastErr).toHaveBeenCalledWith(
        'You can send a test only of an email you can turn on or off.'
      )
    )
  })
})

describe('previewDocument', () => {
  it('puts the base and content policy first in the head', () => {
    const doc = previewDocument('<html><head lang="en"><style>p{}</style></head><body/></html>')
    expect(doc.indexOf('<base target="_blank">')).toBeLessThan(doc.indexOf('<style>'))
  })

  it('wraps a fragment with no head', () => {
    expect(previewDocument('<p>Hi</p>')).toContain('<head><base target="_blank">')
  })
})

describe('previewChoices', () => {
  it('lists one choice per purpose and template, named for what tells them apart', () => {
    expect(
      previewChoices(englishIntl, ['tickets.resolved', 'tickets.resolved_watching']).map(
        (c) => c.label
      )
    ).toEqual(['Customer', 'Team'])
    expect(previewChoices(englishIntl, ['support.team_reply']).map((c) => c.templateIndex)).toEqual(
      [0, 1]
    )
  })
})
