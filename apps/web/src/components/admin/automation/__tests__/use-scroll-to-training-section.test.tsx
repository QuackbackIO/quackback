// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import { useScrollToTrainingSection } from '../use-scroll-to-training-section'

/** A ResizeObserver whose callbacks the test fires by hand, per observed element. */
interface Observed {
  callback: () => void
  targets: Element[]
  disconnected: boolean
}
const observers: Observed[] = []
class FakeResizeObserver {
  entry: Observed
  constructor(callback: () => void) {
    this.entry = { callback, targets: [], disconnected: false }
    observers.push(this.entry)
  }
  observe(target: Element) {
    this.entry.targets.push(target)
  }
  disconnect() {
    this.entry.disconnected = true
  }
}
/** The sections' wrapper changes size, as it does when a list above a section loads. */
const layoutChanges = () => {
  const wrapper = document.getElementById('sections')
  for (const o of observers) {
    if (!o.disconnected && wrapper && o.targets.includes(wrapper)) o.callback()
  }
}

let frames: FrameRequestCallback[] = []
const nextFrame = () => {
  const due = frames
  frames = []
  for (const frame of due) frame(0)
}

/** The page's sections wrapper (the page itself scrolls inside a panel, not the body). */
let wrapper: HTMLElement
const sections = () => ({ current: wrapper })

/** A section inside the wrapper. */
function section(id: string) {
  const el = document.createElement('section')
  el.id = id
  const scroll = vi.fn()
  el.scrollIntoView = scroll
  wrapper.appendChild(el)
  return scroll
}

beforeEach(() => {
  wrapper = document.createElement('div')
  wrapper.id = 'sections'
  document.body.appendChild(wrapper)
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
    renderHook(() => useScrollToTrainingSection(sections()))
    expect(scroll).toHaveBeenCalledWith({ block: 'start' })
  })

  it('does nothing for a hash that is not a section', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#nope')
    const scroll = section('nope')
    renderHook(() => useScrollToTrainingSection(sections()))
    layoutChanges()
    expect(scroll).not.toHaveBeenCalled()
  })

  it('waits for a section that is not drawn yet', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    renderHook(() => useScrollToTrainingSection(sections()))
    nextFrame()
    const scroll = section('guidance')
    expect(scroll).not.toHaveBeenCalled()
    nextFrame()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('follows the section while the lists above it load and push it down', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    renderHook(() => useScrollToTrainingSection(sections()))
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
      renderHook(() => useScrollToTrainingSection(sections()))
      window.dispatchEvent(new Event(event))
      layoutChanges()
      expect(scroll).toHaveBeenCalledTimes(1)
    }
  )

  it('lets go once the page has had time to settle', () => {
    vi.useFakeTimers()
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    renderHook(() => useScrollToTrainingSection(sections()))
    vi.advanceTimersByTime(10_000)
    layoutChanges()
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('lets go when the page unmounts', () => {
    window.history.replaceState(null, '', '/admin/settings/ai/training#guidance')
    const scroll = section('guidance')
    const { unmount } = renderHook(() => useScrollToTrainingSection(sections()))
    unmount()
    layoutChanges()
    expect(scroll).toHaveBeenCalledTimes(1)
  })
})
