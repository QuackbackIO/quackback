// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RESUME_SETTLE_MS, useResumeSettling } from '../use-resume-settling'

describe('useResumeSettling', () => {
  let confirm: ReturnType<typeof vi.fn<() => Promise<unknown>>>
  beforeEach(() => {
    vi.useFakeTimers()
    confirm = vi.fn(async () => {})
  })
  afterEach(() => vi.useRealTimers())

  it('holds Resume back after a resume until the end date clears', () => {
    const { result, rerender } = renderHook(
      ({ endsAt }: { endsAt: string | null }) => useResumeSettling(true, endsAt, confirm),
      { initialProps: { endsAt: '2026-09-14T12:00:00.000Z' as string | null } }
    )
    expect(result.current.settling).toBe(true)
    rerender({ endsAt: null })
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
  })

  it('reads the billing state once more when the wait runs out, then lets Resume back', async () => {
    let finish: () => void = () => {}
    confirm.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
    const { result } = renderHook(() =>
      useResumeSettling(true, '2026-09-14T12:00:00.000Z', confirm)
    )
    expect(result.current.settling).toBe(true)
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(confirm).toHaveBeenCalledTimes(1)
    // Still waiting on that last read.
    expect(result.current.settling).toBe(true)
    await act(async () => finish())
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(true)
  })

  it('confirms the resume when the last read clears the end date', async () => {
    const { result, rerender } = renderHook(
      ({ endsAt }: { endsAt: string | null }) => useResumeSettling(true, endsAt, confirm),
      { initialProps: { endsAt: '2026-09-14T12:00:00.000Z' as string | null } }
    )
    await act(async () => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    rerender({ endsAt: null })
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
  })

  it('never holds anything back without a resume', () => {
    const { result } = renderHook(() =>
      useResumeSettling(false, '2026-09-14T12:00:00.000Z', confirm)
    )
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(confirm).not.toHaveBeenCalled()
  })
})
