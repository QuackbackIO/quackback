// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RESUME_CONFIRM_GRACE_MS,
  RESUME_SETTLE_MS,
  resumeState,
  useResumeSettling,
  type ResumeState,
} from '../use-resume-settling'

describe('resumeState', () => {
  it('tells an unavailable overview apart from a cleared end date', () => {
    expect(resumeState(null)).toBe('unknown')
    expect(resumeState(undefined)).toBe('unknown')
    expect(resumeState({ cancellationAt: '2026-09-14T12:00:00.000Z' })).toBe('ending')
    expect(resumeState({ cancellationAt: null })).toBe('cleared')
  })
})

describe('useResumeSettling', () => {
  let confirm: ReturnType<typeof vi.fn<() => Promise<unknown>>>
  beforeEach(() => {
    vi.useFakeTimers()
    confirm = vi.fn(async () => {})
  })
  afterEach(() => vi.useRealTimers())

  function renderSettling(state: ResumeState, returned = true) {
    return renderHook(
      ({ state }: { state: ResumeState }) => useResumeSettling(returned, state, confirm),
      { initialProps: { state } }
    )
  }

  it('holds Resume back after a resume until the end date clears', () => {
    const { result, rerender } = renderSettling('ending')
    expect(result.current.settling).toBe(true)
    rerender({ state: 'cleared' })
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
  })

  it('reads the billing state once more when the wait runs out, then lets Resume back', async () => {
    let finish: () => void = () => {}
    confirm.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
    const { result } = renderSettling('ending')
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(confirm).toHaveBeenCalledTimes(1)
    // Still waiting on that last read.
    expect(result.current.settling).toBe(true)
    await act(async () => finish())
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(true)
  })

  it('gives up on a last read that never answers', async () => {
    confirm.mockImplementation(() => new Promise<void>(() => {}))
    const { result } = renderSettling('ending')
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(result.current.settling).toBe(true)
    await act(async () => vi.advanceTimersByTime(RESUME_CONFIRM_GRACE_MS))
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(true)
  })

  it('treats billing state that cannot be read as unconfirmed, never as cleared', async () => {
    const { result } = renderSettling('unknown')
    expect(result.current.settling).toBe(true)
    await act(async () => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(result.current.unconfirmed).toBe(true)
  })

  it('makes no last read once an earlier poll cleared the end date', () => {
    const { rerender } = renderSettling('ending')
    rerender({ state: 'cleared' })
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS + RESUME_CONFIRM_GRACE_MS))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('stays confirmed when the plan is set to end again later', () => {
    const { result, rerender } = renderSettling('ending')
    rerender({ state: 'cleared' })
    // A later cancel, from another tab, is a new end, not this resume.
    rerender({ state: 'ending' })
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS + RESUME_CONFIRM_GRACE_MS))
    expect(confirm).not.toHaveBeenCalled()
  })

  it('never holds anything back without a resume', () => {
    const { result } = renderSettling('ending', false)
    expect(result.current.settling).toBe(false)
    expect(result.current.unconfirmed).toBe(false)
    act(() => vi.advanceTimersByTime(RESUME_SETTLE_MS))
    expect(confirm).not.toHaveBeenCalled()
  })
})
