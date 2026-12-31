// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const fns = vi.hoisted(() => ({ fetchMasked: vi.fn(), save: vi.fn(), remove: vi.fn() }))

vi.mock('@/lib/server/functions/auth-provider-credentials', () => ({
  saveAuthProviderCredentialsFn: fns.save,
  deleteAuthProviderCredentialsFn: fns.remove,
  fetchAuthProviderCredentialsMaskedFn: fns.fetchMasked,
}))

const { AuthProviderCredentialsForm } = await import('../auth-provider-credentials-form')

const FIELDS = [
  { key: 'clientId', label: 'Client ID', sensitive: false },
  { key: 'clientSecret', label: 'Client secret', sensitive: true },
]

function renderForm({ isLastWorkingMethod = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>
        <AuthProviderCredentialsForm
          credentialType="auth_github"
          providerId="github"
          providerName="GitHub"
          fields={FIELDS}
          isLastWorkingMethod={isLastWorkingMethod}
        />
      </Suspense>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  fns.fetchMasked.mockResolvedValue({
    configured: true,
    fields: { clientId: 'abc***', clientSecret: '***' },
    baseUrl: 'https://app.example.com',
  })
  fns.remove.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AuthProviderCredentialsForm remove', () => {
  it('asks before removing and removes only on confirm', async () => {
    renderForm()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(fns.remove).not.toHaveBeenCalled()
    expect(await screen.findByText('Remove GitHub credentials?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove credentials' }))
    await waitFor(() => expect(fns.remove).toHaveBeenCalledTimes(1))
    expect(fns.remove).toHaveBeenCalledWith({ data: { credentialType: 'auth_github' } })
  })

  it('says a refused removal would remove the last working sign-in method', async () => {
    // Worded by the refusal's code, whatever sentence the server sent.
    fns.remove.mockRejectedValue(
      Object.assign(new Error('Some other sentence.'), {
        name: 'ConflictError',
        code: 'LAST_SIGN_IN_METHOD',
        statusCode: 409,
      })
    )
    renderForm()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove credentials' }))
    expect(
      await screen.findByText(
        'Removing these credentials would remove the last working sign-in method. Turn on another method first.'
      )
    ).toBeTruthy()
    expect(screen.queryByText(/Some other sentence/)).toBeNull()
    await waitFor(() => expect(screen.queryByText('Remove GitHub credentials?')).toBeNull())
  })

  it('says to generate recovery codes when removal would leave only single sign-on', async () => {
    fns.remove.mockRejectedValue(
      Object.assign(new Error('recovery_codes_required'), {
        name: 'ForbiddenError',
        code: 'RECOVERY_CODES_REQUIRED',
        statusCode: 403,
      })
    )
    renderForm()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove credentials' }))
    expect(
      await screen.findByText(
        'Removing these credentials would leave single sign-on as the only way in, with no recovery codes. Generate recovery codes first.'
      )
    ).toBeTruthy()
    expect(screen.queryByText(/recovery_codes_required/)).toBeNull()
  })

  it('shows the server sentence for any other refusal', async () => {
    fns.remove.mockRejectedValue(
      Object.assign(new Error('Credentials are managed by the platform.'), {
        name: 'ForbiddenError',
        code: 'PLATFORM_CREDENTIALS_MANAGED',
        statusCode: 403,
      })
    )
    renderForm()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove credentials' }))
    expect(await screen.findByText(/Credentials are managed by the platform/)).toBeTruthy()
  })

  it('disables Remove and says why when the provider is the last working method', async () => {
    renderForm({ isLastWorkingMethod: true })
    const remove = await screen.findByRole('button', { name: 'Remove' })
    expect((remove as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(remove)
    expect(screen.queryByText('Remove GitHub credentials?')).toBeNull()
    fireEvent.focus(remove.parentElement!)
    expect(
      await screen.findByText(
        'Removing these credentials would remove the last working sign-in method. Turn on another method first.'
      )
    ).toBeTruthy()
    expect(fns.remove).not.toHaveBeenCalled()
  })

  it('keeps the credentials when the confirmation is cancelled', async () => {
    renderForm()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(fns.remove).not.toHaveBeenCalled()
  })
})
