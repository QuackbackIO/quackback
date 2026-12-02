// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { useScrollToTrainingSection } from '../use-scroll-to-training-section'

/** A ResizeObserver whose callbacks the test fires by hand. */
const observers: { callback: () => void; disconnected: boolean }[] = []
class FakeResizeObserver {
  entry: { callback: () => void; disconnected: boolean }
  constructor(callback: () => void) {
    this.entry = { callback, disconnected: false }
    observers.push(this.entry)
  }
  observe() {}
  disconnect() {
    this.entry.disconnected = true
  }
}
const layoutChanges = () => {
  for (const o of observers) if (!o.disconnected) o.callback()
}

let frames: FrameRequestCallback[] = []
const nextFrame = () => {
  const due = frames
  frames = []
  for (const frame of due) frame(0)
}

function section(id: string) {
  const el = document.createElement('section')
  el.id = id
  const scroll = vi.fn()
  el.scrollIntoView = scroll
  document.body.appendChild(el)
  return scroll
}

beforeEach(() => {
  observers.length = 0
  frames = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useScrollToTrainingSection', () => {
  it('scrolls to the section the hash names', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#qa')
    const scroll = section('qa')
    renderHook(() => useScrollToTrainingSection())
    expect(scroll).toHaveBeenCalledWith({ block: 'start' })
  })

  it('does nothing for a hash that is not a section', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#nope')
    const scroll = section('nope')
    renderHook(() => useScrollToTrainingSection())
    layoutChanges()
    expect(scroll).not.toHaveBeenCalled()
  })

  it('waits for a section that is not drawn yet', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    renderHook(() => useScrollToTrainingSection())
    nextFrame()
    const scroll = section('guidance')
    expect(scroll).not.toHaveBeenCalled()
    nextFrame()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('follows the section while the lists above it load and push it down', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    renderHook(() => useScrollToTrainingSection())
    expect(scroll).toHaveBeenCalledTimes(1)
    layoutChanges()
    layoutChanges()
    expect(scroll).toHaveBeenCalledTimes(3)
  })

  it.each(['wheel', 'touchstart', 'keydown', 'pointerdown'])(
    'lets go once the viewer moves the page (%s)',
    (event) => {
      window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
      const scroll = section('guidance')
      renderHook(() => useScrollToTrainingSection())
      window.dispatchEvent(new Event(event))
      layoutChanges()
      expect(scroll).toHaveBeenCalledTimes(1)
    }
  )

  it('lets go once the page has had time to settle', () => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    renderHook(() => useScrollToTrainingSection())
    vi.advanceTimersByTime(10_000)
    layoutChanges()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('lets go when the page unmounts', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    const { unmount } = renderHook(() => useScrollToTrainingSection())
    unmount()
    layoutChanges()
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
