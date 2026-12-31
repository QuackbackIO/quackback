// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import userEvent from '@testing-library/user-event'
import { loadAreaMessages, loadPortalMessages } from '@/lib/shared/i18n'
import type { ApiKey } from '@/lib/shared/types'

const { createMine, approve, preview } = vi.hoisted(() => ({
  createMine: vi.fn(),
  approve: vi.fn(),
  preview: vi.fn(),
}))
vi.mock('@/lib/server/functions/cli-login', () => ({
  approveCliLoginFn: approve,
  previewCliLoginFn: preview,
}))

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
}))
vi.mock('@/lib/server/functions/personal-api-keys', () => ({
  createMyApiKeyFn: createMine,
  rotateMyApiKeyFn: vi.fn(),
  renameMyApiKeyFn: vi.fn(),
  revokeMyApiKeyFn: vi.fn(),
}))
vi.mock('@/components/admin/settings/api-keys/api-key-reveal-dialog', () => ({
  ApiKeyRevealDialog: ({ open, keyName }: { open: boolean; keyName: string }) =>
    open ? <p>Revealing {keyName}</p> : null,
}))
vi.mock('@/components/admin/settings/api-keys/rotate-api-key-dialog', () => ({
  RotateApiKeyDialog: ({ open, apiKey }: { open: boolean; apiKey: ApiKey }) =>
    open ? <p>Rotating {apiKey.name}</p> : null,
}))
vi.mock('@/components/admin/settings/api-keys/rename-api-key-dialog', () => ({
  RenameApiKeyDialog: ({ open, apiKey }: { open: boolean; apiKey: ApiKey }) =>
    open ? <p>Renaming {apiKey.name}</p> : null,
}))
vi.mock('@/components/admin/settings/api-keys/revoke-api-key-dialog', () => ({
  RevokeApiKeyDialog: ({ open, apiKey }: { open: boolean; apiKey: ApiKey }) =>
    open ? <p>Revoking {apiKey.name}</p> : null,
}))

const { PersonalApiKeys } = await import('../personal-api-keys')
const { CreatePersonalKeyDialog } = await import('../create-personal-key-dialog')

function wrap(node: React.ReactNode) {
  return render(
    <IntlProvider locale="en">
      <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>
    </IntlProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function key(over: Partial<ApiKey> = {}): ApiKey {
  return {
    id: 'api_key_1',
    name: 'Inbox triage script',
    kind: 'personal',
    keyPrefix: 'qb_51c0e2a9f',
    createdAt: new Date('2026-11-01'),
    lastUsedAt: null,
    expiresAt: null,
    scopes: ['read:chat', 'write:chat'],
    ...over,
  } as unknown as ApiKey
}

describe('PersonalApiKeys', () => {
  it('loads the device approval strings when connecting the CLI from settings', async () => {
    // The settings page seeds only the portal and personal key messages. The CLI
    // dialog has to supply the additional sign-in messages in the active language.
    const messages = {
      ...(await loadPortalMessages('fr')),
      ...(await loadAreaMessages('fr', 'personalApiKeys')),
    }
    const device = await loadAreaMessages('fr', 'deviceSignIn')
    expect(messages['oauthDevice.ready.codeLabel']).toBeUndefined()
    await act(async () => {
      render(
        <IntlProvider locale="fr" messages={messages}>
          <QueryClientProvider client={new QueryClient()}>
            <PersonalApiKeys apiKeys={[]} canCreate connectCli />
          </QueryClientProvider>
        </IntlProvider>
      )
    })

    const label = device['oauthDevice.ready.codeLabel']!
    expect(label).not.toBe('Code shown on your device')
    const input = await screen.findByLabelText(label, {}, { timeout: 5_000 })
    expect(input).toHaveValue('')
    expect(input).toHaveAttribute('placeholder', 'XXXXX-XXXXX')
    expect(screen.getByDisplayValue('Quackback CLI')).toBeInTheDocument()
    expect(screen.getByText(device['oauthDevice.ready.warning']!)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: device['oauthDevice.ready.approve'] })).toBeDisabled()
    expect(createMine).not.toHaveBeenCalled()
  })

  it('says what a personal key is and lists my keys', () => {
    wrap(<PersonalApiKeys apiKeys={[key()]} canCreate />)
    expect(screen.getAllByText('Keys act as you. They can see and do what you can.').length).toBe(1)
    expect(screen.getByText('Inbox triage script')).toBeInTheDocument()
    expect(screen.getByText(/No expiry · Never used/)).toBeInTheDocument()
    expect(screen.getByText('Conversations (read and write)')).toBeInTheDocument()
  })

  it('disables "New key" and says why when the policy is off', () => {
    wrap(<PersonalApiKeys apiKeys={[key()]} canCreate={false} />)
    expect(screen.getByRole('button', { name: 'New key' })).toBeDisabled()
    expect(screen.getByText('Your admin has turned off new personal keys.')).toBeInTheDocument()
  })

  it('opens Rename, Rotate and Revoke from the row menu', async () => {
    const user = userEvent.setup()
    wrap(<PersonalApiKeys apiKeys={[key()]} canCreate />)
    await user.click(screen.getByRole('button', { name: 'Actions for Inbox triage script' }))
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }))
    expect(await screen.findByText('Renaming Inbox triage script')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions for Inbox triage script' }))
    await user.click(screen.getByRole('menuitem', { name: 'Rotate' }))
    expect(await screen.findByText('Rotating Inbox triage script')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions for Inbox triage script' }))
    await user.click(screen.getByRole('menuitem', { name: 'Revoke' }))
    expect(await screen.findByText('Revoking Inbox triage script')).toBeInTheDocument()
  })
})

describe('PersonalApiKeys expired keys', () => {
  it('marks an expired key and offers only Revoke', async () => {
    const user = userEvent.setup()
    wrap(<PersonalApiKeys apiKeys={[key({ expiresAt: new Date('2026-01-01') })]} canCreate />)
    expect(screen.getByText('Expired')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Actions for Inbox triage script' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Revoke'])
  })

  it('reads its scope summary from the page catalogue', () => {
    render(
      <IntlProvider
        locale="de"
        messages={{
          'portal.settings.apiKeys.summary.readWrite': '{domain} (Lesen und Schreiben)',
          'portal.settings.apiKeys.scope.chat': 'Unterhaltungen',
        }}
      >
        <QueryClientProvider client={new QueryClient()}>
          <PersonalApiKeys apiKeys={[key()]} canCreate />
        </QueryClientProvider>
      </IntlProvider>
    )
    expect(screen.getByText('Unterhaltungen (Lesen und Schreiben)')).toBeInTheDocument()
  })
})

describe('CreatePersonalKeyDialog', () => {
  it.each([false, true])(
    'explains authored message access only with both writes (CLI %s)',
    (cli) => {
      wrap(<CreatePersonalKeyDialog open cli={cli} onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />)
      const notice = 'This key can edit or delete messages sent by its owner.'
      const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
      choose('Profile and notifications: Read and write')
      expect(screen.queryByText(notice)).not.toBeInTheDocument()
      choose('Conversations: Read')
      expect(screen.queryByText(notice)).not.toBeInTheDocument()
      choose('Conversations: Read and write')
      expect(screen.getByText(notice)).toBeInTheDocument()
      choose('Profile and notifications: Read')
      expect(screen.queryByText(notice)).not.toBeInTheDocument()
    }
  )

  it('creates a key that expires in 90 days by default', async () => {
    createMine.mockResolvedValue({
      ok: true,
      apiKey: key({ name: 'Laptop' }),
      plainTextKey: 'qb_secret',
    })
    const onKeyCreated = vi.fn()
    wrap(<CreatePersonalKeyDialog open onOpenChange={vi.fn()} onKeyCreated={onKeyCreated} />)
    expect(screen.getAllByText('Keys act as you. They can see and do what you can.').length).toBe(1)
    expect(screen.queryByRole('button', { name: /Plan & billing/ })).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '90 days' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Laptop' } })
    expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))

    await waitFor(() => expect(onKeyCreated).toHaveBeenCalled())
    expect(createMine.mock.calls[0][0].data).toMatchObject({ name: 'Laptop', expiry: '90d' })
  })

  it.each([
    ['Plan & billing: Read and write', 'write:billing'],
    ['Members · Roles · API keys · Sign-in: Read', 'read:access'],
    ['Export workspace data: Read', 'read:exports'],
  ])('can select only %s without implicit grants', async (label, scope) => {
    createMine.mockResolvedValue({ ok: true, apiKey: key(), plainTextKey: 'qb_secret' })
    const onKeyCreated = vi.fn()
    wrap(
      <CreatePersonalKeyDialog
        open
        canGrantBilling
        canGrantExports
        accessGrant="readWrite"
        onOpenChange={vi.fn()}
        onKeyCreated={onKeyCreated}
      />
    )
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Single scope' } })
    const grant = screen.getByRole('button', { name: label })
    const create = screen.getByRole('button', { name: 'Create key' })
    const hint = 'Choose at least one thing to allow.'
    expect(grant).toHaveAttribute('aria-pressed', 'false')
    expect(create).toBeDisabled()
    expect(screen.getByText(hint)).toBeInTheDocument()
    fireEvent.click(grant)
    expect(create).toBeEnabled()
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    fireEvent.click(grant)
    expect(create).toBeDisabled()
    expect(screen.getByText(hint)).toBeInTheDocument()
    fireEvent.click(grant)
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))
    await waitFor(() => expect(onKeyCreated).toHaveBeenCalled())
    expect(createMine.mock.calls[0][0].data.scopes).toEqual([scope])
  })

  it('offers 30 days, 1 year and No expiry', async () => {
    createMine.mockResolvedValue({ ok: true, apiKey: key(), plainTextKey: 'qb_secret' })
    const onKeyCreated = vi.fn()
    wrap(<CreatePersonalKeyDialog open onOpenChange={vi.fn()} onKeyCreated={onKeyCreated} />)
    for (const label of ['30 days', '1 year', 'No expiry'])
      expect(screen.getByRole('radio', { name: label })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'No expiry' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'CI' } })
    expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))
    await waitFor(() => expect(onKeyCreated).toHaveBeenCalled())
    expect(createMine.mock.calls[0][0].data.expiry).toBe('never')
  })

  it('labels the scope picker from the page catalogue', () => {
    render(
      <IntlProvider
        locale="de"
        messages={{
          'portal.settings.apiKeys.scope.feedback': 'Feedback DE',
          'portal.settings.apiKeys.scope.read': 'Lesen',
        }}
      >
        <QueryClientProvider client={new QueryClient()}>
          <CreatePersonalKeyDialog open onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />
        </QueryClientProvider>
      </IntlProvider>
    )
    expect(screen.getByText('Feedback DE')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Feedback DE: Lesen' })).toBeInTheDocument()
  })

  it('requires a valid preview before approval and clears the error when the code changes', async () => {
    preview.mockResolvedValueOnce({ ok: false, code: 'INVALID_CODE' })
    wrap(<CreatePersonalKeyDialog cli open onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />)
    const input = screen.getByLabelText('Code shown on your device')
    fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
    fireEvent.change(input, { target: { value: 'ABCDE-FGHJK' } })
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is not valid.')
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['rate limit', 'Too many attempts. Try again in a minute.'],
    ['network error', 'Something went wrong. Please try again.'],
  ])('retries the same code after a %s before allowing approval', async (failure, message) => {
    if (failure === 'rate limit') preview.mockResolvedValueOnce({ ok: false, code: 'RATE_LIMITED' })
    else preview.mockRejectedValueOnce(new TypeError('offline'))
    wrap(<CreatePersonalKeyDialog cli open onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />)
    const input = screen.getByLabelText('Code shown on your device')
    fireEvent.change(input, { target: { value: 'ABCDE-FGHJK' } })
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    const retry = screen.getByRole('button', { name: 'Try again' })
    preview.mockResolvedValueOnce({
      ok: true,
      device: 'Desk',
      startedAt: '2026-04-02T10:15:00.000Z',
    })
    fireEvent.click(retry)
    expect(await screen.findByText(/Requested from:/)).toHaveTextContent('Desk')
    expect(input).toHaveValue('ABCDE-FGHJK')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled()
  })

  it('shows untrusted device text and local start time and lets the teammate edit the suggested name', async () => {
    const startedAt = '2026-04-02T10:15:00.000Z'
    preview.mockResolvedValueOnce({ ok: true, device: '<b>Desk</b>', startedAt })
    wrap(<CreatePersonalKeyDialog cli open onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />)
    const input = screen.getByLabelText('Code shown on your device')
    fireEvent.change(input, { target: { value: 'ABCDE-FGHJK' } })
    const name = await screen.findByDisplayValue('Quackback CLI (<b>Desk</b>)')
    const line = screen.getByText(/Requested from:/)
    expect(line).toHaveTextContent('Requested from: <b>Desk</b>')
    expect(line.querySelector('b')).toBeNull()
    expect(line.querySelector('time')).toHaveAttribute('datetime', startedAt)
    fireEvent.change(name, { target: { value: 'Desk key' } })
    expect(name).toHaveValue('Desk key')
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.queryByText(/Requested from:/)).toBeNull()
    expect(name).toHaveValue('Desk key')
  })

  it('offers the CLI only from its own link', () => {
    const page = wrap(<PersonalApiKeys apiKeys={[]} canCreate />)
    expect(screen.queryByRole('button', { name: 'Quackback CLI' })).toBeNull()
    page.unmount()
    wrap(<PersonalApiKeys apiKeys={[]} canCreate connectCli />)
    expect(screen.getByRole('button', { name: 'Quackback CLI', hidden: true })).toBeInTheDocument()
  })

  it('shows the start time for an older CLI and ignores a late preview for a different code', async () => {
    const startedAt = '2026-04-02T10:15:00.000Z'
    const old = Promise.withResolvers<unknown>()
    preview
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ ok: true, device: null, startedAt })
    wrap(<CreatePersonalKeyDialog cli open onOpenChange={vi.fn()} onKeyCreated={vi.fn()} />)
    const input = screen.getByLabelText('Code shown on your device')
    await act(async () => fireEvent.change(input, { target: { value: 'ABCDE-FGHJK' } }))
    fireEvent.change(input, { target: { value: 'ABCDE-FGHJM' } })
    await waitFor(() =>
      expect(document.querySelector('time[datetime="' + startedAt + '"]')).toBeInTheDocument()
    )
    await act(async () => old.resolve({ ok: true, device: 'Old device', startedAt }))
    expect(screen.getByDisplayValue('Quackback CLI')).toBeInTheDocument()
    expect(screen.queryByText(/Requested from:/)).toBeNull()
  })

  it.each([
    ['POLICY_OFF', 'Your admin has turned off new personal keys.'],
    ['INVALID', 'Check the name and access, then try again.'],
    ['RATE_LIMITED', 'Too many attempts. Try again in a minute.'],
    ['INVALID_CODE', 'That code is not valid. Check it and try again.'],
  ])(
    'explains a CLI approval refusal for %s and keeps the dialog editable',
    async (code, message) => {
      preview.mockResolvedValueOnce({
        ok: true,
        device: null,
        startedAt: '2026-04-02T10:15:00.000Z',
      })
      approve.mockResolvedValueOnce({ ok: false, code })
      const created = vi.fn()
      wrap(<CreatePersonalKeyDialog cli open onOpenChange={vi.fn()} onKeyCreated={created} />)
      const input = screen.getByLabelText('Code shown on your device')
      fireEvent.change(input, { target: { value: 'ABCDE-FGHJK' } })
      fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled())
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(input).toBeEnabled()
      expect(created).not.toHaveBeenCalled()
    }
  )

  it('shows a refusal in catalogue words, not the server text', async () => {
    createMine.mockResolvedValue({
      ok: false,
      code: 'POLICY_OFF',
      message: 'server text',
    })
    const onKeyCreated = vi.fn()
    wrap(<CreatePersonalKeyDialog open onOpenChange={vi.fn()} onKeyCreated={onKeyCreated} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'CI' } })
    expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Feedback: Read' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('turned off new personal keys')
    expect(onKeyCreated).not.toHaveBeenCalled()
  })
})
