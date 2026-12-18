/**
 * Feedback post translations for the reader's browser: titles for a list,
 * and the title and body for the post page. Asked after the page loads,
 * never while it renders, so crawlers never spend AI and machine text never
 * reaches a server-rendered page.
 *
 * The reader's language is resolved here as the page resolves it (their
 * chosen language, then the widget host's or the browser's, then the main
 * language), never taken from the caller as is, and comes back with the
 * results so the page can drop an answer for another language.
 *
 * Keep this file free of static imports from server modules: the client graph
 * loads these createServerFn exports.
 */
import { createServerFn } from '@tanstack/react-start'
import { isValidTypeId, type PostId } from '@quackback/ids'
import type { AuthContext } from './auth-helpers'
import type { PostTranslationResult } from '@/lib/server/domains/posts/post-translation.service'

/** At most one page of a board list, with room; the service caps it again. */
const MAX_POSTS = 50

// Plain validators: this file rides with every page that lists posts, so it
// keeps zod out of the browser's bundle.
function postIdOf(value: unknown): string {
  if (typeof value !== 'string' || !isValidTypeId(value, 'post')) throw new Error('Invalid post id')
  return value
}

function postIdsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_POSTS) {
    throw new Error('Expected 1 to 50 post ids')
  }
  return value.map(postIdOf)
}

function localeOf(value: unknown): string {
  if (typeof value !== 'string' || value.length > 35) throw new Error('Invalid locale')
  return value
}

const titlesInput = (data: { postIds: string[] }) => ({ postIds: postIdsOf(data?.postIds) })
const bodyInput = (data: { postId: string }) => ({ postId: postIdOf(data?.postId) })
const widgetTitlesInput = (data: { postIds: string[]; locale: string }) => ({
  postIds: postIdsOf(data?.postIds),
  locale: localeOf(data?.locale),
})
const widgetBodyInput = (data: { postId: string; locale: string }) => ({
  postId: postIdOf(data?.postId),
  locale: localeOf(data?.locale),
})

export interface PostTranslationsResponse {
  /** The language the results are in; null when nothing was asked. */
  locale: string | null
  results: PostTranslationResult[]
}

interface ReaderContext {
  auth: AuthContext | null
  /** The widget host's language, which the widget page reads in. */
  hostLocale?: string
}

async function readerRequest(context: ReaderContext) {
  const [{ getRequestHeaders }, { getLanguageConfig }, { resolvePersonLocale }, rateLimit] =
    await Promise.all([
      import('@tanstack/react-start/server'),
      import('@/lib/server/domains/settings/settings.service'),
      import('@/lib/shared/i18n'),
      import('@/lib/server/domains/api/rate-limit'),
    ])
  const { policyActorFromAuth } = await import('./auth-helpers')
  const headers = getRequestHeaders()
  const chosen = headers.get('cookie')
    ? await import('@/lib/server/auth/request-session')
        .then(({ getRequestSession }) => getRequestSession())
        .then(
          (session) =>
            (session?.user as { preferredLanguage?: string | null } | undefined)
              ?.preferredLanguage ?? null
        )
        .catch(() => null)
    : null
  const [language, actor] = await Promise.all([
    getLanguageConfig(),
    policyActorFromAuth(context.auth),
  ])
  const locale = resolvePersonLocale({
    chosen,
    hostLocale: context.hostLocale,
    acceptLanguage: headers.get('accept-language'),
    mainLanguage: language.mainLanguage,
  })
  return { locale, actor, clientIp: rateLimit.getClientIp(headers) || null }
}

async function titlesFor(
  context: ReaderContext,
  postIds: readonly string[]
): Promise<PostTranslationsResponse> {
  const { translatePostTitles } =
    await import('@/lib/server/domains/posts/post-translation.service')
  const request = await readerRequest(context)
  const results = await translatePostTitles({ ...request, postIds: postIds as PostId[] })
  return { locale: request.locale, results }
}

async function bodyFor(context: ReaderContext, postId: string): Promise<PostTranslationsResponse> {
  const { translatePostBody } = await import('@/lib/server/domains/posts/post-translation.service')
  const request = await readerRequest(context)
  const result = await translatePostBody({ ...request, postId: postId as PostId })
  return { locale: request.locale, results: result ? [result] : [] }
}

/** The portal: nothing for a caller a private portal turns away. */
async function portalReader(): Promise<ReaderContext | null> {
  const [{ resolvePortalAccessForRequest }, { getOptionalAuth }] = await Promise.all([
    import('./portal-access'),
    import('./auth-helpers'),
  ])
  const access = await resolvePortalAccessForRequest()
  if (!access.granted) return null
  return { auth: await getOptionalAuth() }
}

/** The widget: the widget's portal gate, read from the widget's session. */
async function widgetReader(hostLocale: string): Promise<ReaderContext | null> {
  const [{ isPortalOpenToWidgetRequest }, { getOptionalWidgetAuth }] = await Promise.all([
    import('@/lib/server/widget/portal-gate'),
    import('./widget-auth'),
  ])
  if (!(await isPortalOpenToWidgetRequest())) return null
  return { auth: await getOptionalWidgetAuth(), hostLocale }
}

const NOTHING: PostTranslationsResponse = { locale: null, results: [] }

export const requestPostTranslationsFn = createServerFn({ method: 'POST' })
  .validator(titlesInput)
  .handler(async ({ data }): Promise<PostTranslationsResponse> => {
    const reader = await portalReader()
    return reader ? titlesFor(reader, data.postIds) : NOTHING
  })

export const requestPostBodyTranslationFn = createServerFn({ method: 'POST' })
  .validator(bodyInput)
  .handler(async ({ data }): Promise<PostTranslationsResponse> => {
    const reader = await portalReader()
    return reader ? bodyFor(reader, data.postId) : NOTHING
  })

export const widgetRequestPostTranslationsFn = createServerFn({ method: 'POST' })
  .validator(widgetTitlesInput)
  .handler(async ({ data }): Promise<PostTranslationsResponse> => {
    const reader = await widgetReader(data.locale)
    return reader ? titlesFor(reader, data.postIds) : NOTHING
  })

export const widgetRequestPostBodyTranslationFn = createServerFn({ method: 'POST' })
  .validator(widgetBodyInput)
  .handler(async ({ data }): Promise<PostTranslationsResponse> => {
    const reader = await widgetReader(data.locale)
    return reader ? bodyFor(reader, data.postId) : NOTHING
  })
