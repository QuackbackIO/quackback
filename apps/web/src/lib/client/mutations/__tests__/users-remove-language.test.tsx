// @vitest-environment happy-dom
/**
 * Removing a portal user that fails with no wording of its own tells the
 * teammate so in their language, not in English.
 */
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import type { PrincipalId } from '@quackback/ids'
import de from '@/locales/de.json'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client/error-notice', () => ({ toastError }))
vi.mock('@/lib/server/functions/admin', () => ({
  createPortalUserFn: vi.fn(),
  deletePortalUserFn: vi.fn().mockRejectedValue(new Error('boom')),
  mergeLeadIntoUserFn: vi.fn(),
  updatePortalUserFn: vi.fn(),
}))

const { useRemovePortalUser } = await import('../users')

describe('removing a portal user', () => {
  it('words a failure in the teammate language', async () => {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <IntlProvider locale="de" messages={de}>
          {children}
        </IntlProvider>
      </QueryClientProvider>
    )
    const { result } = renderHook(() => useRemovePortalUser(), { wrapper })
    result.current.mutate('principal_1' as PrincipalId)
    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(toastError.mock.calls[0]![1]).toBe(
      'Der Benutzer konnte nicht aus dem Portal entfernt werden'
    )
  })
})
