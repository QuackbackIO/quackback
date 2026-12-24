// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useResumedFlash } from '../use-resumed-flash'

describe('useResumedFlash', () => {
  it('shows the notice once and clears the search param at once', () => {
    const clear = vi.fn()
    const { result, rerender } = renderHook(
      ({ checkout }: { checkout: string | undefined }) => useResumedFlash(checkout, clear),
      { initialProps: { checkout: 'resumed' as string | undefined } }
    )
    expect(result.current.resumed).toBe(true)
    expect(clear).toHaveBeenCalledTimes(1)

    // The URL no longer says resumed; the notice stays until dismissed.
    rerender({ checkout: undefined })
    expect(result.current.resumed).toBe(true)

    act(() => result.current.dismiss())
    expect(result.current.resumed).toBe(false)
    // Dismissing the notice does not forget the return.
    expect(result.current.returned).toBe(true)
  })

  it('does nothing for any other return', () => {
    const clear = vi.fn()
    const { result } = renderHook(() => useResumedFlash('success', clear))
    expect(result.current.resumed).toBe(false)
    expect(result.current.returned).toBe(false)
    expect(clear).not.toHaveBeenCalled()
  })
})
