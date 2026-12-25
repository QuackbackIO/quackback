/**
 * GET /api/files/post/<postId>/<fileId> and /api/files/comment/<commentId>/<fileId>:
 * the stable link to a file on a post or a comment.
 *
 * The reader is whoever the request says it is: an API key, a signed-in
 * session, the widget's session, or nobody. The link answers a reader who may
 * see the post (or comment) with a redirect to a storage link that lasts a
 * few minutes, and everyone else with the same 404, except a signed-out
 * browser opening it as a page (a link in an email): that reader is asked to
 * sign in, the same way for every file whether it exists or not
 * (`signInRedirect`).
 *
 * `?v=thumb` and `?v=rendition` name a derived object. `?download=1` makes the
 * answer a download under the file's own name, and `?proxy=1` streams it
 * through this origin; both are passed on to the storage route.
 */
import { isValidTypeId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { sectionHandoffUrl } from '@/lib/shared/section-handoff'
import { hostOfOrigin } from '@/lib/shared/section-domains'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import {
  freshOwnerAttachments,
  ownerFileUrl,
  resolveOwnerFileLink,
  REDIRECT_LINK_SECONDS,
  type AttachmentOwner,
  type FileVariant,
} from './files.links'

const log = logger.child({ component: 'files' })

/** API keys are `qb_…`; any other Bearer token is a session's. */
const API_KEY_BEARER = /^Bearer\s+qb_/i

function notFoundResponse(): Response {
  return Response.json(
    { error: 'Not found' },
    { status: 404, headers: { 'Cache-Control': 'private, no-store' } }
  )
}

/**
 * Which session a request without an API key carries: the browser's cookie
 * session, or the widget's own, which it sends as a Bearer token.
 */
export type ReaderSession = 'session' | 'widget'

/**
 * Who is reading on a session, or on none. Null when the portal is closed to
 * them. The stable link and both viewer server functions read through here.
 */
export async function resolveSessionReader(kind: ReaderSession): Promise<Actor | null> {
  if (!(await (kind === 'widget' ? widgetPortalOpenToRequest() : portalOpenToRequest()))) {
    return null
  }
  const { hasAuthCredentials, getOptionalAuth, policyActorFromAuth } =
    await import('@/lib/server/functions/auth-helpers')
  if (!hasAuthCredentials()) return ANONYMOUS_ACTOR
  const { getOptionalWidgetAuth } = await import('@/lib/server/functions/widget-auth')
  const auth = kind === 'widget' ? await getOptionalWidgetAuth() : await getOptionalAuth()
  return policyActorFromAuth(auth)
}

/**
 * Who is reading, for a file on a post or comment. Null when the portal is
 * closed to them.
 *
 * An API key reads as its team only when it holds `post.view_private` (the
 * permission and the scope that carries it), the gate on every posts read in
 * the API. A key without it reads what a signed-out visitor could: a
 * teammate's key would otherwise open any published post on a team board.
 */
export async function resolveFileReader(request: Request): Promise<Actor | null> {
  const authorization = request.headers.get('authorization') ?? ''
  if (API_KEY_BEARER.test(authorization)) {
    const { withApiKeyAuth, apiKeyHolds } = await import('@/lib/server/domains/api/auth')
    const auth = await withApiKeyAuth(request)
    if (apiKeyHolds(auth, PERMISSIONS.POST_VIEW_PRIVATE)) {
      const { serviceActorFromApiAuth } = await import('@/lib/server/domains/api/service-actor')
      return serviceActorFromApiAuth(auth)
    }
    return (await portalOpenToRequest()) ? ANONYMOUS_ACTOR : null
  }

  return resolveSessionReader(authorization ? 'widget' : 'session')
}

async function portalOpenToRequest(): Promise<boolean> {
  const { resolvePortalAccessForRequest } = await import('@/lib/server/functions/portal-access')
  return (await resolvePortalAccessForRequest()).granted
}

/** The widget's own gate, so a widget visitor sees the files on the posts it shows them. */
async function widgetPortalOpenToRequest(): Promise<boolean> {
  const { isPortalOpenToWidgetRequest } = await import('@/lib/server/widget/portal-gate')
  return isPortalOpenToWidgetRequest()
}

function variantOf(url: URL): FileVariant | undefined | null {
  const v = url.searchParams.get('v')
  if (v === null) return undefined
  return v === 'thumb' || v === 'rendition' ? v : null
}

/**
 * The query a return path keeps: the link options this route reads, nothing
 * else, so a return path is always this route's own address.
 */
const RETURN_PARAMS = ['download', 'proxy'] as const

/**
 * On a return from the section handoff: a reader still signed out is asked to
 * sign in, never handed off again.
 */
const HANDOFF_RETURN_PARAM = 'signin'

/** A browser opening the link as a page: an email's link, not a fetch for data. */
function isPageNavigation(request: Request): boolean {
  return request.method === 'GET' && (request.headers.get('accept') ?? '').includes('text/html')
}

/**
 * Nobody is signed in: no API key or widget session (those take the 404), and
 * no session or only an anonymous one. A signed-in reader who is refused takes
 * the 404 too: signing in again would change nothing.
 */
async function signedOut(request: Request): Promise<boolean> {
  if (request.headers.get('authorization')) return false
  const { hasAuthCredentials, getOptionalAuth, policyActorFromAuth } =
    await import('@/lib/server/functions/auth-helpers')
  if (!hasAuthCredentials()) return true
  const actor = await policyActorFromAuth(await getOptionalAuth())
  return !actor.principalId || actor.principalType === 'anonymous'
}

/**
 * Where a signed-out reader goes: sessions are host-only cookies, so on a
 * section's own host first through the handoff from the primary domain (a
 * reader signed in there comes back signed in), then to the sign-in prompt,
 * which returns them to the file. Built from the route's own params, so the
 * answer is the same for a file that exists and one that does not, and it
 * names nowhere but this origin. Null for ids that cannot be ids.
 */
async function signInRedirect(
  request: Request,
  owner: AttachmentOwner,
  fileId: string,
  variant: FileVariant | undefined
): Promise<Response | null> {
  const ownerOk =
    'postId' in owner
      ? isValidTypeId(owner.postId, 'post')
      : isValidTypeId(owner.commentId, 'post_comment')
  if (!ownerOk || !isValidTypeId(fileId, 'file')) return null

  const url = new URL(request.url)
  const params = new URLSearchParams()
  if (variant) params.set('v', variant)
  for (const name of RETURN_PARAMS) {
    if (url.searchParams.get(name) === '1') params.set(name, '1')
  }
  const base = ownerFileUrl(owner, fileId)
  const path = params.size > 0 ? `${base}?${params}` : base

  let location = `/?${new URLSearchParams({ auth: 'signin', callbackUrl: path })}`
  if (url.searchParams.get(HANDOFF_RETURN_PARAM) !== '1') {
    const [{ requestWorkspaceHost }, { sectionHostOrigin, getSignInSectionOrigins }] =
      await Promise.all([
        import('@/lib/server/workspaces/saas-edge-host'),
        import('@/lib/server/domains/settings/section-links'),
      ])
    const sectionOrigin = await sectionHostOrigin(requestWorkspaceHost(request))
    const primaryHost = hostOfOrigin((await getSignInSectionOrigins()).primary)
    if (sectionOrigin && primaryHost) {
      const back = new URLSearchParams(params)
      back.set(HANDOFF_RETURN_PARAM, '1')
      location = sectionHandoffUrl({
        // Relative: this host, as the request reached it.
        targetOrigin: '',
        fromHost: primaryHost,
        returnTo: `${base}?${back}`,
      })
    }
  }
  return new Response(null, {
    status: 302,
    headers: { Location: location, 'Cache-Control': 'private, no-store' },
  })
}

/** The answer to a refused read: a sign-in for a signed-out page view, else the 404. */
async function refusal(
  request: Request,
  owner: AttachmentOwner,
  fileId: string,
  variant: FileVariant | undefined
): Promise<Response> {
  if (isPageNavigation(request) && (await signedOut(request))) {
    const redirect = await signInRedirect(request, owner, fileId, variant)
    if (redirect) return redirect
  }
  return notFoundResponse()
}

export async function serveOwnerFile(
  request: Request,
  owner: AttachmentOwner,
  fileId: string
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const variant = variantOf(url)
    if (variant === null) return notFoundResponse()

    const actor = await resolveFileReader(request)
    if (!actor) return refusal(request, owner, fileId, variant)

    let link: Awaited<ReturnType<typeof resolveOwnerFileLink>>
    try {
      link = await resolveOwnerFileLink(owner, fileId, actor, {
        variant,
        ttlSeconds: REDIRECT_LINK_SECONDS,
      })
    } catch (error) {
      if (error instanceof NotFoundError) return refusal(request, owner, fileId, variant)
      throw error
    }
    const pass = new URLSearchParams()
    // The name is the file's own: a link cannot rename what it downloads.
    if (url.searchParams.get('download') === '1') {
      pass.set('download', '1')
      pass.set('filename', link.name)
    }
    if (url.searchParams.get('proxy') === '1') pass.set('proxy', '1')
    // A minted storage link always carries its read token, so it has a query.
    const location = pass.size > 0 ? `${link.url}&${pass}` : link.url

    return new Response(null, {
      status: 302,
      headers: { Location: location, 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    if (error instanceof NotFoundError) return notFoundResponse()
    const status = (error as { statusCode?: number } | null)?.statusCode
    if (status === 401 || status === 403 || status === 429) {
      const { handleDomainError } = await import('@/lib/server/domains/api/responses')
      return handleDomainError(error)
    }
    log.error({ err: error }, 'owner file link failed')
    return Response.json({ error: 'Failed to resolve file' }, { status: 500 })
  }
}

/**
 * What the file viewer's server functions answer: the owner's files with
 * links to read from, for a reader who may see the owner. The same check as
 * the stable link, with the refusal as a value.
 */
export async function ownerAttachmentLinksForRequest(
  owner: AttachmentOwner,
  kind: ReaderSession
): Promise<AttachmentLinksResult> {
  try {
    const actor = await resolveSessionReader(kind)
    if (!actor) return { ok: false, code: 'NOT_FOUND' }
    return { ok: true, attachments: await freshOwnerAttachments(owner, actor) }
  } catch (error) {
    if (error instanceof NotFoundError) return { ok: false, code: 'NOT_FOUND' }
    log.error({ err: error }, 'owner file links failed')
    return { ok: false, code: 'UNAVAILABLE' }
  }
}
