// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ChangelogId } from '@quackback/ids'

const rpc = vi.hoisted(() => ({
  deleteChangelogFn: vi.fn(),
  getChangelogFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/changelog', () => rpc)

const { useDeleteChangelog } = await import('../changelog')
const { changelogKeys } = await import('@/lib/client/queries/changelog')

const id = 'changelog_01h00000000000000000000000' as ChangelogId
const missing = Object.assign(new Error('Gone'), { statusCode: 404, code: 'CHANGELOG_NOT_FOUND' })

function renderDelete() {
  const client = new QueryClient()
  client.setQueryData(changelogKeys.detail(id), { id })
  const { result } = renderHook(() => useDeleteChangelog(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  return { client, remove: () => result.current.mutateAsync(id) }
}

describe('deleting a changelog entry', () => {
  afterEach(() => {
    cleanup()
    vi.resetAllMocks()
  })

  it('refreshes both lists if the server confirms a lost response was a committed delete', async () => {
    const { client, remove } = renderDelete()
    const admin = changelogKeys.list({ status: 'published' })
    const portal = changelogKeys.publicList('fr')
    client.setQueryData(admin, [{ id }])
    client.setQueryData(portal, [{ id }])
    rpc.deleteChangelogFn.mockRejectedValueOnce(new Error('Connection lost'))
    rpc.getChangelogFn.mockRejectedValueOnce(missing)

    await act(async () => {
      await expect(remove()).resolves.toEqual({ success: true })
    })
    expect(client.getQueryData(changelogKeys.detail(id))).toBeUndefined()
    expect(client.getQueryState(admin)?.isInvalidated).toBe(true)
    expect(client.getQueryState(portal)?.isInvalidated).toBe(true)
    expect(rpc.deleteChangelogFn).toHaveBeenCalledTimes(1)
    expect(rpc.getChangelogFn).toHaveBeenCalledExactlyOnceWith({ data: { id } })
  })

  it('keeps the original failure when the row still exists', async () => {
    const { client, remove } = renderDelete()
    const failure = new Error('Connection lost')
    rpc.deleteChangelogFn.mockRejectedValueOnce(failure)
    rpc.getChangelogFn.mockResolvedValueOnce({ id })
    await act(async () => {
      await expect(remove()).rejects.toBe(failure)
    })
    expect(rpc.getChangelogFn).toHaveBeenCalledWith({ data: { id } })
    expect(client.getQueryData(changelogKeys.detail(id))).toEqual({ id })
  })

  it('does not treat a generic 404 on the read as confirmation', async () => {
    const { client, remove } = renderDelete()
    const failure = new Error('Connection lost')
    rpc.deleteChangelogFn.mockRejectedValueOnce(failure)
    rpc.getChangelogFn.mockRejectedValueOnce(
      Object.assign(new Error('Not found'), { statusCode: 404 })
    )
    await act(async () => {
      await expect(remove()).rejects.toBe(failure)
    })
    expect(client.getQueryData(changelogKeys.detail(id))).toEqual({ id })
  })

  it('does not mask a permission refusal even if someone else deleted the entry', async () => {
    const { remove } = renderDelete()
    const denied = Object.assign(new Error('Denied'), { statusCode: 403, code: 'FORBIDDEN' })
    rpc.deleteChangelogFn.mockRejectedValueOnce(denied)
    rpc.getChangelogFn.mockRejectedValueOnce(missing)
    await act(async () => {
      await expect(remove()).rejects.toBe(denied)
    })
    expect(rpc.getChangelogFn).not.toHaveBeenCalled()
  })

  it('accepts an explicit missing entry on retry without issuing another request', async () => {
    const { client, remove } = renderDelete()
    rpc.deleteChangelogFn.mockRejectedValueOnce(missing)
    await act(async () => {
      await expect(remove()).resolves.toEqual({ success: true })
    })
    expect(client.getQueryData(changelogKeys.detail(id))).toBeUndefined()
    expect(rpc.getChangelogFn).not.toHaveBeenCalled()
    expect(rpc.deleteChangelogFn).toHaveBeenCalledTimes(1)
  })
})
