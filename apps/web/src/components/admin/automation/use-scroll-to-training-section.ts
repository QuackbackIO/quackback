import { useEffect, type RefObject } from 'react'
import { trainingSectionFromHash } from '@/lib/shared/ai-training-sections'

/** How long a section is followed while the page above it fills in. */
const SETTLE_MS = 6000
/** How many frames to wait for the section to be drawn at all. */
const MAX_FRAMES = 300
/** What the viewer does to take the page over. */
const VIEWER_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

/**
 * Land on the Training section the URL's hash names (`#qa`). The router
 * scrolls to the hash before the libraries' lazy chunk and their lists have
 * drawn, and each list that loads above the section pushes it down. So the
 * section is scrolled to once it is there, and again each time `sections`
 * (the element holding every section) changes size, until the viewer
 * scrolls, clicks or types, or a few seconds have passed.
 */
export function useScrollToTrainingSection(sections: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const id = trainingSectionFromHash(window.location.hash)
    if (!id) return
    let done = false
    let frames = 0
    let frame = 0
    let timer = 0
    let observer: ResizeObserver | null = null

    const scroll = () => {
      document.getElementById(id)?.scrollIntoView({ block: 'start' })
    }
    const stop = () => {
      if (done) return
      done = true
      window.cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      observer?.disconnect()
      for (const event of VIEWER_EVENTS) window.removeEventListener(event, stop)
    }
    const follow = () => {
      if (done) return
      if (!document.getElementById(id)) {
        if (++frames < MAX_FRAMES) frame = window.requestAnimationFrame(follow)
        else stop()
        return
      }
      scroll()
      observer = new ResizeObserver(() => {
        if (!done) scroll()
      })
      observer.observe(sections.current ?? document.body)
    }

    for (const event of VIEWER_EVENTS) window.addEventListener(event, stop, { passive: true })
    timer = window.setTimeout(stop, SETTLE_MS)
    follow()
    return stop
  }, [sections])
}
