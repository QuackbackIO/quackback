import { createFileRoute } from '@tanstack/react-router'
import { readBodyWithLimit, readUploadBody } from '@/lib/server/utils/read-body'
import { logger } from '@/lib/server/logger'
import { safeStorageKey } from '@/lib/server/storage/asset-url'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'
import { PIPELINE_FILES_PREFIX } from '@/lib/shared/files/file-types'
import {
  downloadHeaders,
  downloadNameFor,
  forcesProxy,
  redirectPolicy,
  servedFileHeaders,
  SVG_LOGO_PREFIX,
  SVG_TYPE,
} from '@/lib/server/storage/serve-policy'

const log = logger.child({ component: 'storage' })

export interface ProxyCacheOptions {
  ttlMs: number
  /** Objects larger than this are served but never cached. */
  maxEntryBytes: number
  /** Total budget across all entries; exceeding it evicts least-recently-used entries. */
  maxTotalBytes: number
}

export interface ProxyCacheEntry {
  data: ArrayBuffer
  contentType: string
}

/**
 * Bounded in-memory cache for proxied assets (e.g. email logos).
 * Each entry buffers a full S3 object, so entries are TTL-expired,
 * size-capped per entry, and LRU-evicted against a total byte budget.
 */
export function createProxyCache(opts: ProxyCacheOptions) {
  // Map iteration order is insertion order; get() re-inserts on hit, so the
  // first keys are always the least recently used.
  const entries = new Map<string, ProxyCacheEntry & { cachedAt: number }>()
  let totalBytes = 0

  const remove = (key: string): void => {
    const entry = entries.get(key)
    if (!entry) return
    entries.delete(key)
    totalBytes -= entry.data.byteLength
  }

  return {
    get(key: string): ProxyCacheEntry | undefined {
      const entry = entries.get(key)
      if (!entry) return undefined
      if (Date.now() - entry.cachedAt >= opts.ttlMs) {
        remove(key)
        return undefined
      }
      entries.delete(key)
      entries.set(key, entry)
      return entry
    },
    set(key: string, data: ArrayBuffer, contentType: string): void {
      if (data.byteLength > opts.maxEntryBytes) return
      remove(key)
      entries.set(key, { data, contentType, cachedAt: Date.now() })
      totalBytes += data.byteLength
      for (const oldestKey of entries.keys()) {
        if (totalBytes <= opts.maxTotalBytes) break
        remove(oldestKey)
      }
    },
    delete(key: string): void {
      remove(key)
    },
    get totalBytes(): number {
      return totalBytes
    },
  }
}

/** Logos are typically < 50 KB; anything past this is streamed, never cached. */
const PROXY_CACHE_MAX_ENTRY_BYTES = 1 * 1024 * 1024

const proxyCache = createProxyCache({
  ttlMs: 60 * 60 * 1000, // 1 hour
  maxEntryBytes: PROXY_CACHE_MAX_ENTRY_BYTES,
  maxTotalBytes: 32 * 1024 * 1024,
})

/**
 * The proxy cache holds file BYTES keyed by storage key, in process memory.
 *
 * Storage keys are per-bucket and the bucket is the workspace boundary, so two
 * workspaces' keys share a namespace in this heap the moment one process serves
 * both — and a hit returns the other workspace's file with a 200 and no error.
 * That is worse than the edge-cache case below: it needs no CDN and no
 * misconfiguration, only a key that appears in two buckets, which is exactly
 * what an import or a migration produces.
 */
export function proxyCacheKey(key: string): string {
  return `${currentWorkspaceNamespace()} ${key}`
}

/**
 * The S3 client reports a missing object two ways depending on the operation and
 * the provider, so both are checked rather than whichever one this provider
 * happened to send today.
 */
function isNotFound(error: unknown): boolean {
  const e = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } }
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404
}

function isRangeNotSatisfiable(error: unknown): boolean {
  const e = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown } }
  return e?.name === 'InvalidRange' || e?.$metadata?.httpStatusCode === 416
}

const KEY_PREFIX = '/api/storage/'

/** A wide logo SVG's cap. A wordmark from a design tool is rarely past 100 KB. */
const MAX_SVG_UPLOAD_BYTES = 512 * 1024

/**
 * The stored key this request is asking for, or null if it is not one.
 *
 * `decodeURIComponent` throws `URIError` on a malformed escape — `%c0%ae`, a
 * lone `%`, a truncated `%2` — and this runs *outside* the try/catch below, so
 * the route answered 500 for input a caller controls. Worse for this change: a
 * 500 here means the storage boundary's own "malformed percent-encoding"
 * refusal is never reached from the only route that decodes, so the refusal
 * looked covered and was unreachable.
 *
 * Undecodable is not a server fault and not a missing object; it is a key that
 * does not name anything, which is the same answer as `..` — null, and the
 * caller sends 400.
 */
function extractKey(url: URL): string | null {
  let key: string
  try {
    key = decodeURIComponent(url.pathname.slice(KEY_PREFIX.length))
  } catch {
    return null
  }
  return safeStorageKey(key)
}

/** How long a browser may keep a proxied private file. */
const PRIVATE_MAX_AGE_SECONDS = 3600

/**
 * How long a redirect's presigned URL stays valid. The redirect marks public
 * keys cacheable for a day, so the URL outlives cached copies with a 2x
 * margin; an expiring link's URL never outlives the link.
 */
const PRESIGN_SECONDS = 172_800

/**
 * Per-client budget for the bucket lookups a token-less private link can
 * cause. A link whose answer is cached spends none of it, so real old links
 * keep working; past the budget a made-up key gets the ordinary 403 without
 * reaching the object store. Fails open with the shared limiter, so a store
 * outage degrades to the bounded caches rather than to refusing old links.
 */
const LEGACY_LOOKUPS_PER_MINUTE = 30

async function mayAskBucketFor(request: Request): Promise<boolean> {
  const [{ getClientIp }, { incrementBucket }] = await Promise.all([
    import('@/lib/server/domains/api/rate-limit'),
    import('@/lib/server/utils/rate-bucket'),
  ])
  const { count } = await incrementBucket({
    key: `storage:legacy-lookup:${getClientIp(request)}`,
    windowSeconds: 60,
  })
  return count === null || count <= LEGACY_LOOKUPS_PER_MINUTE
}

function isSingleByteRange(value: string): boolean {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  return !!match && (match[1] !== '' || match[2] !== '')
}

export async function handleProxyUpload({ request }: { request: Request }): Promise<Response> {
  const {
    isS3Usable,
    getStorageSigningSecret,
    uploadObject,
    verifyProxyUploadToken,
    isAllowedImageType,
    MAX_FILE_SIZE,
  } = await import('@/lib/server/storage/s3')
  const { sniffImageMime, sniffFontFormat } = await import('@/lib/server/content/magic-bytes')
  const {
    KNOWLEDGE_DOCUMENT_MAX_BYTES,
    KNOWLEDGE_DOCUMENT_STORAGE_PREFIX,
    isKnowledgeDocumentMimeType,
    sniffDocumentType,
  } = await import('@/lib/shared/assistant/knowledge-documents')
  const { sanitizeSvg } = await import('@/lib/server/content/svg-sanitize')
  const { FONT_FORMATS, FONT_UPLOADS, fontExtension, fontTypeExtension } =
    await import('@/lib/shared/theme/font-uploads')

  // Browser uploads always come through this route. A 403 "proxy off" used
  // to send the client to a presigned object-store URL, which CORS-fails on
  // every generated workspace host. Credential outages stay 503.
  if (!isS3Usable()) {
    return Response.json({ error: 'Storage not configured' }, { status: 503 })
  }

  const url = new URL(request.url)
  const key = extractKey(url)
  if (!key) return Response.json({ error: 'Invalid storage key' }, { status: 400 })

  const ct = url.searchParams.get('ct')
  if (!ct) return Response.json({ error: 'Missing content-type' }, { status: 400 })

  const exp = url.searchParams.get('exp')
  const sig = url.searchParams.get('sig')
  // Only the signing secret, never the bucket. This route is the surface an
  // unauthenticated request reaches, and it needs an HMAC key, not a capability
  // to address every object in the bucket.
  const secretAccessKey = getStorageSigningSecret()

  if (!verifyProxyUploadToken(secretAccessKey, key, ct, exp, sig)) {
    return Response.json({ error: 'Invalid or expired upload token' }, { status: 401 })
  }

  // A knowledge document (PDF or Word) is the one non-media upload: only
  // under its own prefix, up to its own limit, and only when the bytes are
  // what the signed type says.
  const knowledgeDocument =
    key.startsWith(`${KNOWLEDGE_DOCUMENT_STORAGE_PREFIX}/`) && isKnowledgeDocumentMimeType(ct)
  // A document is held once, at its declared size; it can be 50 MB.
  const body = knowledgeDocument
    ? await readUploadBody(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)
    : await readBodyWithLimit(request, MAX_FILE_SIZE)
  if (!body) {
    // A knowledge document's refusal carries its code, which the admin words.
    return Response.json(
      knowledgeDocument
        ? { error: 'File too large', code: 'too_large' }
        : { error: 'File too large' },
      { status: 413 }
    )
  }
  if (knowledgeDocument) {
    if (sniffDocumentType(body) !== ct) {
      return Response.json(
        { error: 'File content does not match its type', code: 'unsupported_type' },
        { status: 400 }
      )
    }
    await uploadObject(key, body, ct)
    return new Response(null, { status: 200 })
  }

  // The token authenticates which (key, ct) may be written, not that the bytes
  // are that type — apply the same magic-byte check as the multipart path.
  // Every presigned flow signs an allowed image type or, for a portal font, a
  // font file under `fonts/` whose name, type and signature agree, so any
  // other ct is rejected outright.
  // The one image exception is a wide logo, which may be an SVG: only under
  // header-logos/, and what is stored is the sanitiser's rebuild of it, never
  // the bytes sent.
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  let stored: Uint8Array = body
  const fontType = fontTypeExtension(ct)
  if (fontType) {
    if (
      !key.startsWith(`${FONT_UPLOADS.prefix}/`) ||
      fontExtension(key) !== fontType ||
      sniffFontFormat(bytes) !== fontType
    ) {
      return Response.json({ error: 'File content does not match its type' }, { status: 400 })
    }
    if (bytes.byteLength > FONT_FORMATS[fontType].maxBytes) {
      return Response.json({ error: 'File too large' }, { status: 413 })
    }
  } else if (ct === SVG_TYPE) {
    const clean = key.startsWith(SVG_LOGO_PREFIX)
      ? sanitizeSvg(bytes.toString('utf8'), { maxBytes: MAX_SVG_UPLOAD_BYTES })
      : null
    if (!clean) {
      // Said in words for the person uploading: the editor shows `error` as is.
      return Response.json(
        { code: 'SVG_NOT_SAFE', error: "This SVG can't be used. Try a PNG or a simpler SVG." },
        { status: 400 }
      )
    }
    stored = new TextEncoder().encode(clean)
  } else if (!isAllowedImageType(ct) || sniffImageMime(bytes) !== ct) {
    return Response.json({ error: 'File content does not match its type' }, { status: 400 })
  }

  await uploadObject(key, stored, ct)
  proxyCache.delete(proxyCacheKey(key))
  return new Response(null, { status: 200 })
}

interface UserContentCors {
  /** A separate user-content origin is configured, so responses vary on Origin. */
  active: boolean
  /** The origin granted read access to this response, if the request came from it. */
  allowOrigin: string | null
}

/**
 * CORS for the file viewer when files are served from a separate origin
 * (`USER_CONTENT_URL`). The app then fetches bytes cross-origin, so exactly the
 * app's origin may read them. No credentials: the read capability is in the
 * URL, and no cookie belongs on this host.
 */
async function userContentCors(
  request: Request,
  config: { baseUrl: string }
): Promise<UserContentCors> {
  const { userContentOrigin } = await import('@/lib/server/storage/asset-url')
  if (!userContentOrigin()) return { active: false, allowOrigin: null }
  const appOrigin = new URL(config.baseUrl).origin
  return {
    active: true,
    allowOrigin: request.headers.get('origin') === appOrigin ? appOrigin : null,
  }
}

function withUserContentCors(response: Response, cors: UserContentCors): Response {
  if (!cors.active) return response
  response.headers.append('Vary', 'Origin')
  if (cors.allowOrigin) {
    response.headers.set('Access-Control-Allow-Origin', cors.allowOrigin)
    response.headers.set(
      'Access-Control-Expose-Headers',
      'Content-Range, Content-Length, Accept-Ranges'
    )
  }
  return response
}

/**
 * OPTIONS /api/storage/*
 *
 * The preflight a cross-origin Range request may need when files are served
 * from a separate origin. Grants nothing to any other origin, or when no
 * separate origin is configured.
 */
export async function handleStorageOptions({ request }: { request: Request }): Promise<Response> {
  const { config } = await import('@/lib/server/config')
  const cors = await userContentCors(request, config)
  const headers = new Headers()
  if (cors.active) headers.set('Vary', 'Origin')
  if (cors.allowOrigin) {
    headers.set('Access-Control-Allow-Origin', cors.allowOrigin)
    headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
    headers.set('Access-Control-Allow-Headers', 'Range')
    headers.set('Access-Control-Max-Age', '86400')
  }
  return new Response(null, { status: 204, headers })
}

/**
 * GET /api/storage/*
 * Serve files from S3 storage.
 *
 * When S3_PROXY is enabled, streams file bytes through the server — useful when
 * the browser can't reach the S3 endpoint directly (e.g., ngrok, mixed content).
 *
 * Otherwise, redirects to a presigned S3 URL (302) so the browser fetches
 * directly from S3 — no bytes are proxied through the server.
 *
 * Every answer, refusals included, carries the user-content CORS grant when
 * one applies, so the viewer can tell a refusal from a network failure.
 *
 * Download mode (`?download=1`, optionally `&filename=<name>`) answers as an
 * attachment whatever the type, under the name asked for (made safe for a
 * header) or the key's own. The name never changes the extension the file was
 * stored with (`downloadNameFor`). It rides on a read capability and never
 * stands in for one, so a public key, which needs none, ignores it.
 */
export async function handleStorageGet({ request }: { request: Request }): Promise<Response> {
  const { config } = await import('@/lib/server/config')
  const [response, cors] = await Promise.all([
    serveStorageGet(request),
    userContentCors(request, config),
  ])
  return withUserContentCors(response, cors)
}

async function serveStorageGet(request: Request): Promise<Response> {
  const {
    isS3Usable,
    generatePresignedGetUrl,
    getS3Object,
    getStorageSigningSecret,
    isPublicStorageKey,
    isPreNamespaceObject,
    hasExpiringReadToken,
    StorageUnavailableError,
    verifyStorageReadToken,
  } = await import('@/lib/server/storage/s3')
  const { config } = await import('@/lib/server/config')

  // Usability, not addressability. A pooled workspace record always names a bucket,
  // so the addressability question answers `true` while the credential read
  // throws a few lines later — and because that call sits outside the try/catch,
  // the whole route answered **500** for every key of every workspace. A workspace
  // whose storage credentials do not resolve is a configuration state, not a
  // crash, and it has to be distinguishable from one: a 500 tells a caller
  // nothing, and it cost the isolation probe its P03 verdict on top of the
  // feature.
  if (!isS3Usable()) {
    return Response.json({ error: 'Storage not configured' }, { status: 503 })
  }

  const url = new URL(request.url)
  const key = extractKey(url)

  if (!key) {
    return Response.json({ error: 'Invalid storage key' }, { status: 400 })
  }

  const exp = url.searchParams.get('exp')
  const readToken = url.searchParams.get('read')
  // A link with no token at all may predate read tokens; `isPreNamespaceObject`
  // says when that is provably so. A wrong token is never given that chance.
  if (
    !isPublicStorageKey(key) &&
    !verifyStorageReadToken(getStorageSigningSecret(), key, readToken, exp) &&
    !(readToken === null && (await isPreNamespaceObject(key, () => mayAskBucketFor(request))))
  ) {
    return Response.json({ error: 'Invalid storage read token' }, { status: 403 })
  }

  // A private response is cached for an hour, and never past the moment an
  // expiring link stops granting access: the cache must not outlive the
  // capability that fetched it. The verifier above has already checked `exp`.
  const linkSecondsLeft = hasExpiringReadToken(key)
    ? Math.max(0, Math.floor((Number(exp) - Date.now()) / 1000))
    : Infinity
  const privateMaxAge = Math.min(PRIVATE_MAX_AGE_SECONDS, linkSecondsLeft)
  const presignSeconds = Math.max(1, Math.min(PRESIGN_SECONDS, linkSecondsLeft))

  const downloadName =
    url.searchParams.get('download') === '1' && !isPublicStorageKey(key)
      ? downloadNameFor(key, url.searchParams.get('filename'))
      : null
  const fileHeaders = (contentType: string) =>
    downloadName ? downloadHeaders(downloadName) : servedFileHeaders(key, contentType)
  const cacheControl = isPublicStorageKey(key)
    ? 'public, max-age=31536000, immutable'
    : `private, max-age=${privateMaxAge}, immutable`

  // Force proxy for email embeds (?email=1), since email clients don't follow
  // redirects, and for the file viewer's fetch (?proxy=1), since a script
  // cannot read a cross-origin redirect target the bucket has no CORS grant for.
  // Header logos too: one may be an SVG, which the redirect would make a
  // download. And a portal font, fetched in CORS mode by @font-face.
  // A pipeline file (`files/…`) is always proxied: a redirect skips the
  // attachment, sandbox and nosniff headers below, so a stored text/html would
  // open as a page from the bucket.
  const forceProxy =
    url.searchParams.has('email') ||
    url.searchParams.has('proxy') ||
    forcesProxy(key) ||
    key.startsWith(`${PIPELINE_FILES_PREFIX}/`)
  const requestedRange = request.headers.get('range')
  if (requestedRange && !isSingleByteRange(requestedRange)) {
    return new Response(null, { status: 416, headers: { 'Accept-Ranges': 'bytes' } })
  }

  try {
    if (config.s3Proxy || forceProxy) {
      const cached = requestedRange ? undefined : proxyCache.get(proxyCacheKey(key))
      if (cached) {
        const isVideo = cached.contentType.startsWith('video/')
        return new Response(cached.data, {
          status: 200,
          headers: {
            'Content-Type': cached.contentType,
            ...(isVideo
              ? {
                  'Accept-Ranges': 'bytes',
                  'Content-Length': String(cached.data.byteLength),
                }
              : {}),
            'Cache-Control': cacheControl,
            // The key namespace is per-bucket and the bucket is the workspace
            // boundary, so the same path can name a different object per host.
            Vary: 'Host',
            // Stored Content-Types originate from upload requests — never
            // let a browser second-guess them on a same-origin response.
            'X-Content-Type-Options': 'nosniff',
            // Anything a browser could run is a download here, never a page.
            ...fileHeaders(cached.contentType),
          },
        })
      }

      const object = requestedRange
        ? await getS3Object(key, requestedRange)
        : await getS3Object(key)
      const { body, contentType, contentLength, contentRange, acceptRanges } = object

      // Video must stay streaming and byte-range aware. Buffering the whole
      // object before answering makes playback wait for the complete upload and
      // prevents seeking on self-hosted deployments that enable S3_PROXY. A file
      // too large to cache streams too: buffering a 25 MB attachment only to
      // send it on holds the whole file in memory for no benefit.
      const tooLargeToCache =
        contentLength !== undefined && contentLength > PROXY_CACHE_MAX_ENTRY_BYTES
      if (contentType.startsWith('video/') || requestedRange || tooLargeToCache) {
        const headers = new Headers({
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
          Vary: 'Host',
          'X-Content-Type-Options': 'nosniff',
          'Accept-Ranges': acceptRanges || 'bytes',
          ...fileHeaders(contentType),
        })
        if (contentLength !== undefined) headers.set('Content-Length', String(contentLength))
        if (contentRange) headers.set('Content-Range', contentRange)
        return new Response(body, { status: contentRange ? 206 : 200, headers })
      }

      const data = await new Response(body).arrayBuffer()

      proxyCache.set(proxyCacheKey(key), data, contentType)

      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
          Vary: 'Host',
          'X-Content-Type-Options': 'nosniff',
          ...fileHeaders(contentType),
        },
      })
    }

    // The redirect does not see the stored type, so the presigned URL either
    // forces the type its extension names (raster image, audio, video, PDF) or
    // makes the file a download. Download mode makes any file one.
    const policy = redirectPolicy(key)
    const inlineType = 'inlineType' in policy ? policy.inlineType : undefined
    const presignedName =
      downloadName ?? ('downloadName' in policy ? policy.downloadName : undefined)
    const presignedUrl = await generatePresignedGetUrl(
      key,
      presignSeconds,
      presignedName,
      inlineType
    )

    return new Response(null, {
      status: 302,
      headers: {
        Location: presignedUrl,
        'Cache-Control': isPublicStorageKey(key) ? 'public, max-age=86400' : 'private, no-store',
        Vary: 'Host',
      },
    })
  } catch (error) {
    // Second barrier behind the gate above. The gate is the one that fires in
    // practice; this is here so that a credential that becomes unresolvable
    // between the two still reports as a refusal rather than as a crash.
    if (error instanceof StorageUnavailableError) {
      log.error({ err: error }, 'storage credentials unresolvable')
      return Response.json({ error: 'Storage not configured' }, { status: 503 })
    }
    // An object that is not there is not a server fault. It reached this branch
    // as a 500 before, which under pooled workspaces is actively misleading: the
    // three states a caller has to tell apart are "this workspace has no
    // storage" (503), "this object does not exist" (404) and "something broke"
    // (500), and collapsing the middle one into the last makes an ordinary
    // missing asset look like an outage.
    if (isNotFound(error)) {
      return Response.json({ error: 'Not found' }, { status: 404 })
    }
    if (isRangeNotSatisfiable(error)) {
      return new Response(null, { status: 416, headers: { 'Accept-Ranges': 'bytes' } })
    }
    log.error({ err: error }, 'storage object serve failed')
    return Response.json({ error: 'Failed to resolve storage URL' }, { status: 500 })
  }
}

export const Route = createFileRoute('/api/storage/$')({
  server: {
    handlers: {
      /**
       * PUT /api/storage/*
       *
       * Server streams the body to the object store so the browser never
       * needs direct access to the storage endpoint. Requires a valid
       * HMAC-signed token issued by generatePresignedUploadUrl.
       */
      PUT: handleProxyUpload,

      GET: handleStorageGet,

      OPTIONS: handleStorageOptions,
    },
  },
})
