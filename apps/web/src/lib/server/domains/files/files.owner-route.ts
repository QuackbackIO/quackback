/**
 * GET /api/files/post/<postId>/<fileId> and /api/files/comment/<commentId>/<fileId>:
 * the stable link to a file on a post or a comment.
 *
 * The reader is whoever the request says it is: an API key, a signed-in
 * session, the widget's session, or nobody. The link answers a reader who may
 * see the post (or comment) with a redirect to a storage link that lasts a
 * few minutes, and everyone else with the same 404.
 *
 * `?v=thumb` and `?v=rendition` name a derived object. `?download=1` makes the
 * answer a download under the file's own name, and `?proxy=1` streams it
 * through this origin; both are passed on to the storage route.
 */
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import { NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import type { AttachmentLinksResult } from '@/lib/shared/files/attachment-links'
import {
  freshOwnerAttachments,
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
  if (!(await portalOpenToRequest())) return null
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

function variantOf(url: URL): FileVariant | undefined | null {
  const v = url.searchParams.get('v')
  if (v === null) return undefined
  return v === 'thumb' || v === 'rendition' ? v : null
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
    if (!actor) return notFoundResponse()

    const link = await resolveOwnerFileLink(owner, fileId, actor, {
      variant,
      ttlSeconds: REDIRECT_LINK_SECONDS,
    })
    const pass = new URLSearchParams()
    // The name is the file's own: a link cannot rename what it downloads.
    if (url.searchParams.get('download') === '1') {
      pass.set('download', '1')
      pass.set('filename', link.name)
    }
    if (url.searchParams.has('proxy')) pass.set('proxy', '1')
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
