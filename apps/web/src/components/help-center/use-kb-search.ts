/**
 * Debounced help-center article search against /api/widget/kb-search, with a
 * small per-mount result cache and in-flight abort. Shared by the widget
 * Help tab and the /hc hero search.
 */
import { useEffect, useRef, useState } from 'react'
import { frameRequestCredentials } from '@/lib/client/widget-frame'

export interface KbSearchArticle {
  id: string
  urlId: number
  slug: string
  title: string
  content: string
  category: { id: string; slug: string; name: string }
}

const DEBOUNCE_MS = 300
const CACHE_SIZE = 30

export function useKbSearch({
  query,
  limit,
  locale,
  sessionVersion,
  getHeaders,
  onResults,
}: {
  query: string
  limit: number
  /** Omitted = default locale. The widget passes its own UI locale through
   *  (domains/languages §2); an unrecognized/not-enabled locale falls back
   *  to default server-side. */
  locale?: string
  /** Widget session — included in the cache key and clears hits on change. */
  sessionVersion?: number
  /** Widget Bearer (or empty on the portal, which uses cookies). */
  getHeaders?: () => HeadersInit
  /** Fired with the articles of each completed search (cache hits included);
   *  not fired when the query is blank. */
  onResults?: (articles: KbSearchArticle[]) => void
}): { results: KbSearchArticle[]; isSearching: boolean } {
  const [results, setResults] = useState<KbSearchArticle[]>([])
  const [isSearching, setIsSearching] = useState(false)
  const cacheRef = useRef(new Map<string, KbSearchArticle[]>())
  // Latest callback without retriggering the debounce effect.
  const onResultsRef = useRef(onResults)
  onResultsRef.current = onResults
  const getHeadersRef = useRef(getHeaders)
  getHeadersRef.current = getHeaders

  useEffect(() => {
    cacheRef.current.clear()
    setResults([])
    setIsSearching(false)
  }, [sessionVersion])

  useEffect(() => {
    if (!query.trim()) {
      setResults([])
      setIsSearching(false)
      return
    }

    // The debounce and the request belong to the same lookup. A clear or a
    // cache hit must retire the previous request even though neither fetches.
    const controller = new AbortController()
    const { signal } = controller

    async function search() {
      const key = JSON.stringify([sessionVersion, locale, limit, query])
      const cache = cacheRef.current
      const cached = cache.get(key)
      if (cached) {
        setResults(cached)
        setIsSearching(false)
        onResultsRef.current?.(cached)
        return
      }

      setIsSearching(true)
      try {
        const params = new URLSearchParams({ q: query, limit: String(limit) })
        if (locale) params.set('locale', locale)
        const res = await fetch(`/api/widget/kb-search?${params.toString()}`, {
          signal,
          headers: getHeadersRef.current?.(),
          // In a widget frame without the portal session, no cookies.
          credentials: frameRequestCredentials(),
        })
        if (signal.aborted) return
        if (!res.ok) {
          setResults([])
          return
        }
        const data = await res.json()
        if (signal.aborted) return

        const articles: KbSearchArticle[] = data.data?.articles ?? []
        if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value!)
        cache.set(key, articles)
        setResults(articles)
        onResultsRef.current?.(articles)
      } catch {
        if (!signal.aborted) setResults([])
      } finally {
        if (!signal.aborted) setIsSearching(false)
      }
    }

    const timer = setTimeout(() => void search(), DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, locale, sessionVersion, limit])

  return { results, isSearching }
}
