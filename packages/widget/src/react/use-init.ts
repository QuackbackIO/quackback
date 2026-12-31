import { useEffect, useRef } from 'react'
import Quackback from '../index'
import type { InitOptions, Identity } from '../types'

export interface UseQuackbackInitOptions extends Omit<InitOptions, 'identity'> {
  identity?: Identity
  /** Skip init while `false`. Flipping to `true` later inits on that render. */
  shouldInitialize?: boolean
  /** Defer init by N milliseconds after mount (for perf). */
  initializeDelay?: number
}

/**
 * Boots the Quackback widget when the host component mounts, and tears it
 * down on unmount. Identity changes (by structural equality via JSON key) fire
 * a follow-up `identify` call, and an identity that goes back to `undefined`
 * (the host's user signed out) fires `logout`. Other init options are captured
 * at mount — if you need to change them, call `Quackback.destroy()` and
 * re-mount the host.
 */
export function useQuackbackInit(options: UseQuackbackInitOptions): void {
  const { identity, shouldInitialize, initializeDelay, instanceUrl } = options
  const shouldInit = shouldInitialize !== false

  // Latest options live in a ref so the effect below can read current values
  // at startup time without adding every field to its dependency array.
  const optsRef = useRef(options)
  optsRef.current = options
  // The identity this widget instance was last given, so a sign-out can be
  // told apart from a visitor who was never identified. Reset when the widget
  // is destroyed: a fresh widget starts with nobody signed in.
  const sentIdentityKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (!shouldInit) return

    let cancelled = false
    let started = false

    const start = () => {
      if (cancelled) return
      started = true
      const latest = optsRef.current
      const { shouldInitialize: _s, initializeDelay: _d, ...init } = latest
      Quackback.init(init as InitOptions)
      // A restart can reuse the same identity without rerunning the identity effect.
      sentIdentityKeyRef.current = init.identity === undefined ? null : JSON.stringify(init.identity)
    }

    if (initializeDelay && initializeDelay > 0) {
      const id = setTimeout(start, initializeDelay)
      return () => {
        cancelled = true
        clearTimeout(id)
        if (started) Quackback.destroy()
        sentIdentityKeyRef.current = null
      }
    }
    start()
    return () => {
      if (started) Quackback.destroy()
      sentIdentityKeyRef.current = null
    }
  }, [instanceUrl, shouldInit, initializeDelay])

  // Structural key for identity — a stable-shape object won't retrigger even
  // if the reference changes each render.
  const identityKey = identity === undefined ? null : JSON.stringify(identity)
  const identityRef = useRef(identity)
  identityRef.current = identity

  useEffect(() => {
    if (!shouldInit) return
    if (identityKey === null) {
      // Only a sign-out logs out. A visitor who was never identified keeps
      // their anonymous session (logout would also clear it).
      if (sentIdentityKeyRef.current !== null) Quackback.logout()
      sentIdentityKeyRef.current = null
      return
    }
    sentIdentityKeyRef.current = identityKey
    Quackback.identify(identityRef.current)
  }, [identityKey, shouldInit])
}
