/**
 * A module page's own email switch (moderation decisions, the status page's
 * notifications, the automatic reply, the changelog email) writes the same
 * setting the Emails tab shows, so saving it reads the Emails tab's list again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const invalidateQueries = vi.fn()
const setQueryData = vi.fn()

vi.mock('@tanstack/react-query', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-query')>('@tanstack/react-query')
  return {
    ...actual,
    useMutation: vi.fn((options: unknown) => options),
    useQueryClient: vi.fn(() => ({ invalidateQueries, setQueryData })),
  }
})

const EMAIL_SWITCHES = { queryKey: ['settings', 'email-switches'] }

type WithSuccess = { onSuccess?: (saved?: unknown) => unknown }

beforeEach(() => {
  vi.clearAllMocks()
  invalidateQueries.mockResolvedValue(undefined)
})

describe('module email switches keep the Emails tab in step', () => {
  it('the automatic reply switch', async () => {
    const { useUpdateEmailAutoAck } = await import('../channel-settings')
    await (useUpdateEmailAutoAck() as WithSuccess).onSuccess?.()
    expect(invalidateQueries).toHaveBeenCalledWith(EMAIL_SWITCHES)
  })

  it('the status page notifications switch', async () => {
    const { useUpdateStatusSettings } = await import('../status')
    await (useUpdateStatusSettings() as WithSuccess).onSuccess?.({ emailsDisabled: true })
    expect(invalidateQueries).toHaveBeenCalledWith(EMAIL_SWITCHES)
  })

  it('the moderation decisions switch', async () => {
    const { useUpdateModerationDefault } = await import('../settings')
    await (useUpdateModerationDefault() as WithSuccess).onSuccess?.()
    expect(invalidateQueries).toHaveBeenCalledWith(EMAIL_SWITCHES)
  })

  it('the changelog email switch', async () => {
    const { useUpdateChangelogSettings } = await import('../changelog-settings')
    await (useUpdateChangelogSettings() as WithSuccess).onSuccess?.()
    expect(invalidateQueries).toHaveBeenCalledWith(EMAIL_SWITCHES)
  })
})
