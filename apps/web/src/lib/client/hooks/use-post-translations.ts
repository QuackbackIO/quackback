/**
 * Feedback posts in the reader's language, asked for from the browser once
 * the page has loaded. Server rendering always shows the original; the
 * translation replaces it when it arrives, so crawlers and the first paint
 * never depend on AI.
 *
 * Titles shown together (a board list, roadmap cards, the widget's list) are
 * gathered into one request per short window. The post page asks for its
 * title and body together. Answers are kept for the page's life; the server
 * keeps them for good.
 *
 * "Show original" is one choice per browser, kept in localStorage, for lists
 * and post pages alike.
 */
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import type { PostId } from '@quackback/ids'
import {
  requestPostBodyTranslationFn,
  requestPostTranslationsFn,
  widgetRequestPostBodyTranslationFn,
  widgetRequestPostTranslationsFn,
  type PostTranslationsResponse,
} from '@/lib/server/functions/post-translations'
import type { PostTranslationResult } from '@/lib/server/domains/posts/post-translation.service'
import { createValueStore, useStoreValue } from '@/lib/client/value-store'

export type { PostTranslationResult }

/** Where the posts are read: the portal or the widget, which ask different endpoints. */
export type PostTranslationSurface = 'portal' | 'widget'

const SHOW_ORIGINAL_KEY = 'quackback:posts:show-original'
/** How long titles wait for others before one request goes. */
const BATCH_WINDOW_MS = 30
const MAX_IDS_PER_REQUEST = 50

/** What the page draws: false on the server and in hydration, the stored choice after mount. */
const showOriginal = createValueStore(false)
let showOriginalLoaded = false
/** The stored choice, read once on first use in the browser; null until then. */
let storedChoice: boolean | null = null

/** This browser's choice, read straight from storage. False on the server. */
function originalsChosen(): boolean {
  if (storedChoice !== null) return storedChoice
  if (typeof window === 'undefined') return false
  try {
    storedChoice = window.localStorage.getItem(SHOW_ORIGINAL_KEY) === '1'
  } catch {
    // No storage (private window, blocked): the choice lasts for this page.
    storedChoice = false
  }
  return storedChoice
}

function loadShowOriginal(): void {
  if (showOriginalLoaded) return
  showOriginalLoaded = true
  showOriginal.set(originalsChosen())
}

/** Show originals instead of translations, everywhere, remembered in this browser. */
export function setShowOriginalPosts(value: boolean): void {
  storedChoice = value
  showOriginal.set(value)
  try {
    if (value) window.localStorage.setItem(SHOW_ORIGINAL_KEY, '1')
    else window.localStorage.removeItem(SHOW_ORIGINAL_KEY)
  } catch {
    // As above: kept for this page only.
  }
}

/** Forgets the choice read from storage, so the next use reads it again. For tests. */
export function resetShowOriginalPostsForTests(): void {
  storedChoice = null
  showOriginalLoaded = false
  showOriginal.set(false)
}

/**
 * Whether this browser chose originals. False while rendering on the server
 * and during hydration; read from storage after mount.
 */
export function useShowOriginalPosts(): boolean {
  useEffect(loadShowOriginal, [])
  return useStoreValue(showOriginal)
}

/**
 * Whether translations may be asked for: not while the reader chose
 * originals, so that choice costs no request and no model call until they
 * switch back. Storage is read synchronously for this (it changes no
 * markup), so a reader who never chose originals re-renders nothing.
 */
function useMayAskForTranslations(): boolean {
  const showing = useShowOriginalPosts()
  return !showing && !originalsChosen()
}

function askTitles(
  surface: PostTranslationSurface,
  locale: string,
  postIds: string[]
): Promise<PostTranslationsResponse> {
  return surface === 'widget'
    ? widgetRequestPostTranslationsFn({ data: { postIds, locale } })
    : requestPostTranslationsFn({ data: { postIds } })
}

function askBody(
  surface: PostTranslationSurface,
  locale: string,
  postId: string
): Promise<PostTranslationsResponse> {
  return surface === 'widget'
    ? widgetRequestPostBodyTranslationFn({ data: { postId, locale } })
    : requestPostBodyTranslationFn({ data: { postId } })
}

type Waiter = (result: PostTranslationResult | null) => void

interface TitleBatch {
  waiting: Map<string, Waiter[]>
  timer: ReturnType<typeof setTimeout> | null
}

const titleBatches = new Map<string, TitleBatch>()

function flushTitles(surface: PostTranslationSurface, locale: string, batch: TitleBatch): void {
  batch.timer = null
  const waiting = new Map(batch.waiting)
  batch.waiting.clear()
  const ids = [...waiting.keys()]
  for (let i = 0; i < ids.length; i += MAX_IDS_PER_REQUEST) {
    const chunk = ids.slice(i, i + MAX_IDS_PER_REQUEST)
    const settle = (byId: Map<string, PostTranslationResult>) => {
      for (const id of chunk)
        for (const resolve of waiting.get(id) ?? []) resolve(byId.get(id) ?? null)
    }
    askTitles(surface, locale, chunk)
      .then((response) =>
        settle(
          response.locale === locale
            ? new Map(response.results.map((r) => [r.postId as string, r]))
            : new Map()
        )
      )
      .catch(() => settle(new Map()))
  }
}

/** One post's title, gathered with the others asked within the batch window. */
function loadTitle(
  surface: PostTranslationSurface,
  locale: string,
  postId: string
): Promise<PostTranslationResult | null> {
  const key = `${surface}:${locale}`
  let batch = titleBatches.get(key)
  if (!batch) {
    batch = { waiting: new Map(), timer: null }
    titleBatches.set(key, batch)
  }
  const current = batch
  return new Promise((resolve) => {
    current.waiting.set(postId, [...(current.waiting.get(postId) ?? []), resolve])
    current.timer ??= setTimeout(() => flushTitles(surface, locale, current), BATCH_WINDOW_MS)
  })
}

/**
 * A short fingerprint of a post's words. Keys carry it so an edit seen on the
 * page (an author saving their post) asks again instead of showing the
 * translation of the old words.
 */
export function wordsKey(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  return `${text.length}.${(hash >>> 0).toString(36)}`
}

export const postTranslationKeys = {
  title: (surface: PostTranslationSurface, locale: string, postId: string, title: string) =>
    ['post-translation', 'title', surface, locale, postId, wordsKey(title)] as const,
  /** Prefix of a post's body keys whose title is `title`, whatever its body. */
  bodyOfTitle: (surface: PostTranslationSurface, locale: string, postId: string, title: string) =>
    ['post-translation', 'body', surface, locale, postId, wordsKey(title)] as const,
  body: (
    surface: PostTranslationSurface,
    locale: string,
    postId: string,
    title: string,
    content: string
  ) =>
    [
      ...postTranslationKeys.bodyOfTitle(surface, locale, postId, title),
      wordsKey(content),
    ] as const,
}

/**
 * A post's title in the reader's language, for a list. Undefined until it
 * arrives, and always while `enabled` is false or the reader chose originals.
 */
export function usePostTitleTranslation(
  surface: PostTranslationSurface,
  postId: PostId | string,
  title: string,
  enabled: boolean
): PostTranslationResult | null | undefined {
  const { locale } = useIntl()
  const queryClient = useQueryClient()
  const mayAsk = useMayAskForTranslations()
  const query = useQuery({
    queryKey: postTranslationKeys.title(surface, locale, postId, title),
    queryFn: () => {
      // A post page already asked for this post's title with its body.
      const asked = queryClient
        .getQueriesData<PostTranslationResult | null>({
          queryKey: postTranslationKeys.bodyOfTitle(surface, locale, postId, title),
        })
        .map(([, data]) => data)
        .find((data) => data != null)
      return asked ?? loadTitle(surface, locale, postId)
    },
    enabled: enabled && mayAsk,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  return query.data
}

/**
 * A post's title and body in the reader's language, for its page. Not asked
 * for while the reader chose originals; `retry` asks regardless.
 */
export function usePostBodyTranslation(
  surface: PostTranslationSurface,
  post: { id: PostId | string; title: string; content: string },
  enabled: boolean
) {
  const { locale } = useIntl()
  const mayAsk = useMayAskForTranslations()
  const postId = post.id
  const query = useQuery({
    queryKey: postTranslationKeys.body(surface, locale, postId, post.title, post.content),
    queryFn: async () => {
      const response = await askBody(surface, locale, postId)
      if (response.locale !== locale) return null
      return response.results[0] ?? null
    },
    enabled: enabled && mayAsk,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
  return {
    result: query.data,
    /** True while a Translate click is waiting. */
    pending: query.isFetching,
    /** Ask again, after a failure or a limit. */
    retry: () => void query.refetch(),
  }
}

/**
 * A title in a list as the reader sees it: translated when there is a
 * translation and they have not chosen originals. Callers mark translated
 * text with the reader's language (contentLangProps).
 */
export function useListedPostTitle(
  surface: PostTranslationSurface,
  postId: PostId | string,
  title: string,
  enabled: boolean
): { title: string; translated: boolean } {
  const showingOriginal = useShowOriginalPosts()
  const result = usePostTitleTranslation(surface, postId, title, enabled)
  if (!enabled || showingOriginal || result?.status !== 'translated') {
    return { title, translated: false }
  }
  return { title: result.title, translated: true }
}
