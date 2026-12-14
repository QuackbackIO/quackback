// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RESUME_SETTLE_MS, useResumeSettling } from '../use-resume-settling'

describe('useResumeSettling', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('holds Resume back after a resume until the end date clears', () => {
    const { result, rerender } = renderHook(
      ({ endsAt }: { endsAt: string | null }) => useResumeSettling(true, endsAt),
      { initialProps: { endsAt: '2026-09-14T12:00:00.000Z' as string | null } }
    )
    expect(result.current).toBe(true)
    rerender({ endsAt: null })
    expect(result.current).toBe(false)
  })

  it('lets Resume back once the wait runs out and the plan still ends', () => {
    const { result } = renderHook(() => useResumeSettling(true, '2026-09-14T12:00:00.000Z'))
    expect(result.current).toBe(true)
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(result.current).toBe(false)
  })

  it('never holds anything back without a resume', () => {
    const { result } = renderHook(() => useResumeSettling(false, '2026-09-14T12:00:00.000Z'))
    expect(result.current).toBe(false)
  })
})
