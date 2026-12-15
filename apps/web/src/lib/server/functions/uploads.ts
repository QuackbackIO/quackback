/**
 * Upload Server Functions
 *
 * Server functions for file upload operations (presigned URLs, etc.).
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { getWidgetSession } from './widget-auth'
import {
  isS3Usable,
  generatePresignedUploadUrl,
  generateStorageKey,
  isAllowedImageType,
  MAX_FILE_SIZE,
} from '../storage/s3'
import { avatarFolderFor } from '../storage/avatar-keys'
import { logger } from '@/lib/server/logger'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { nameForMediaType } from '@/lib/shared/files/file-types'
import { UnauthorizedError, ValidationError, ServiceUnavailableError } from '@/lib/shared/errors'

const log = logger.child({ component: 'uploads' })

// ============================================================================
// Schemas
// ============================================================================

/**
 * The prefixes the generic upload URL signs: the media the editors upload
 * (the same set as /api/upload/image). Branding keys (header-logos/, logos/,
 * fonts/) have upload functions of their own behind the branding permission.
 */
const GENERIC_UPLOAD_PREFIXES = [
  'uploads',
  'changelog-images',
  'changelog',
  'post-images',
  'post-media',
  'comment-media',
  'help-center',
  'chat-images',
] as const

const getPresignedUploadUrlSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(100),
  fileSize: z.number().int().positive().max(MAX_FILE_SIZE),
  prefix: z.enum(GENERIC_UPLOAD_PREFIXES).default('uploads'),
})

/** Shared shape for every fixed-prefix image upload. */
const imageUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(100),
  fileSize: z.number().int().positive().max(MAX_FILE_SIZE),
})

/**
 * The post-authorization body every fixed-prefix image upload shares: confirm
 * storage is configured, reject non-images, and hand back a presigned PUT for a
 * prefix-scoped key. Only the key prefix and the log label differ.
 *
 * Authorization deliberately stays at each endpoint rather than moving in here.
 * The authz-matrix scanner (lib/server/policy/authz-matrix) parses every
 * `requireAuth` gate statically to build MATRIX.md, and a gate behind a
 * parameter reads as an unparseable site — the permission for those endpoints
 * would silently drop out of the audit surface.
 *
 * A factory returning a whole server fn is not possible either: the Start
 * compiler requires every `createServerFn` to be assigned to its own top-level
 * variable, deriving the function id from that variable's name.
 */
async function presignedImageUpload(
  data: z.infer<typeof imageUploadSchema>,
  opts: {
    label: string
    prefix: string
    /**
     * Also SVG, for a wide logo. The upload route stores only the sanitiser's
     * rebuild of it, and only under header-logos/.
     */
    svg?: boolean
    /**
     * Not saved by this upload: a later publish saves it. The key is recorded
     * as staged first, so the daily sweep removes it if it is never published.
     */
    stage?: boolean
  }
) {
  log.debug(
    { content_type: data.contentType, file_size: data.fileSize },
    `${opts.label} upload url requested`
  )

  if (!isS3Usable()) {
    throw new ServiceUnavailableError(
      'STORAGE_NOT_CONFIGURED',
      'File storage is not configured. Contact your administrator.'
    )
  }

  const svg = opts.svg === true && data.contentType === 'image/svg+xml'
  if (!svg && !isAllowedImageType(data.contentType)) {
    throw new ValidationError(
      'INVALID_FILE_TYPE',
      `Invalid image type: ${data.contentType}. Allowed types: JPEG, PNG, GIF, WebP${opts.svg ? ', SVG' : ''}.`
    )
  }

  // The upload route checks the bytes against this type, so the key ends in its extension.
  const key = generateStorageKey(opts.prefix, nameForMediaType(data.filename, data.contentType))
  if (opts.stage) {
    const { recordStagedUpload } =
      await import('@/lib/server/domains/settings/settings.staged-uploads')
    await recordStagedUpload(key)
  }
  return await generatePresignedUploadUrl(key, data.contentType)
}

// ============================================================================
// Server Functions
// ============================================================================

/**
 * Check if S3 storage is configured.
 * Use this to conditionally show/hide upload features in the UI.
 */
export const checkS3ConfiguredFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('s3 configured check')
  return { configured: isS3Usable() }
})

/**
 * Get a presigned URL for uploading a file to S3-compatible storage.
 *
 * Returns:
 * - uploadUrl: PUT this URL with the file data
 * - publicUrl: The URL to access the file after upload
 * - key: The storage key for reference
 *
 * Requires authentication (admin or member role).
 */
export const getPresignedUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(getPresignedUploadUrlSchema)
  .handler(async ({ data: raw }) => {
    // Checked here as well, so the prefix allowlist holds whatever calls the handler.
    const data = getPresignedUploadUrlSchema.parse(raw)
    log.debug(
      { prefix: data.prefix, content_type: data.contentType, file_size: data.fileSize },
      'presigned upload url requested'
    )
    // Require admin or member authentication
    await requireAuth({ permission: PERMISSIONS.POST_CREATE })

    // Check S3 is configured
    if (!isS3Usable()) {
      throw new ServiceUnavailableError(
        'STORAGE_NOT_CONFIGURED',
        'File storage is not configured. Contact your administrator.'
      )
    }

    // Validate content type for images
    if (data.prefix.includes('image') && !isAllowedImageType(data.contentType)) {
      throw new ValidationError(
        'INVALID_FILE_TYPE',
        `Invalid file type: ${data.contentType}. Allowed types: JPEG, PNG, GIF, WebP.`
      )
    }

    // Generate storage key
    const key = generateStorageKey(data.prefix, nameForMediaType(data.filename, data.contentType))

    // Generate presigned URL
    const result = await generatePresignedUploadUrl(key, data.contentType)

    return result
  })

/**
 * Get a presigned URL specifically for changelog images.
 * Validates that the file is an allowed image type.
 */
export const getChangelogImageUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.CHANGELOG_MANAGE })
    return presignedImageUpload(data, { label: 'changelog image', prefix: 'changelog-images' })
  })

/**
 * Get a presigned URL specifically for admin feedback post images.
 * Validates that the file is an allowed image type.
 */
export const getPostImageUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.POST_CREATE })
    return presignedImageUpload(data, { label: 'post image', prefix: 'post-images' })
  })

/**
 * Get a presigned URL for widget feedback submission images.
 * Requires an active widget Bearer token session — anonymous users are blocked server-side.
 */
export const getWidgetImageUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    log.debug(
      { content_type: data.contentType, file_size: data.fileSize },
      'widget image upload url requested'
    )
    const session = await getWidgetSession()
    if (!session) {
      throw new UnauthorizedError('Authentication required to upload images.')
    }
    if (session.principal.type === 'anonymous') {
      throw new UnauthorizedError('Authentication required to upload images.')
    }

    if (!isS3Usable()) {
      throw new ServiceUnavailableError(
        'STORAGE_NOT_CONFIGURED',
        'File storage is not configured. Contact your administrator.'
      )
    }

    if (!isAllowedImageType(data.contentType)) {
      throw new ValidationError(
        'INVALID_FILE_TYPE',
        `Invalid image type: ${data.contentType}. Allowed types: JPEG, PNG, GIF, WebP.`
      )
    }

    const key = generateStorageKey(
      'widget-images',
      nameForMediaType(data.filename, data.contentType)
    )
    return await generatePresignedUploadUrl(key, data.contentType)
  })

// ============================================================================
// Branding Image Upload Functions
// ============================================================================

/**
 * Get a presigned URL for uploading the workspace logo.
 */
export const getLogoUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return presignedImageUpload(data, { label: 'logo', prefix: 'logos' })
  })

/**
 * Presigned URLs for a new workspace icon and the favicon made from it, both
 * staged: Customise publishes them together (`logo.icon`), and the daily
 * sweep removes them if it never does. Raster only, as emails carry the icon.
 */
export const getIconUploadUrlsFn = createServerFn({ method: 'POST' })
  .validator(z.object({ icon: imageUploadSchema, favicon: imageUploadSchema }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const icon = await presignedImageUpload(data.icon, {
      label: 'icon',
      prefix: 'logos',
      stage: true,
    })
    const favicon = await presignedImageUpload(data.favicon, {
      label: 'favicon',
      prefix: 'favicons',
      stage: true,
    })
    return { icon, favicon }
  })

/**
 * Get a presigned URL for uploading the workspace favicon.
 */
export const getFaviconUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return presignedImageUpload(data, { label: 'favicon', prefix: 'favicons' })
  })

/**
 * Get a presigned URL for uploading the portal's wide (header) logo. Part of
 * the portal look, so a branding permission; unlike the square logo, which
 * emails carry, it may be an SVG. The upload is staged: publishing the portal
 * look saves it.
 */
export const getHeaderLogoUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_BRANDING })
    return presignedImageUpload(data, {
      label: 'header logo',
      prefix: 'header-logos',
      svg: true,
      stage: true,
    })
  })

/**
 * Get a presigned URL for uploading a custom OIDC identity provider's logo.
 */
export const getIdentityProviderLogoUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    return presignedImageUpload(data, { label: 'idp logo', prefix: 'idp-logos' })
  })

/**
 * Get a presigned URL for uploading the widget Home hero image.
 */
export const getWidgetHeroUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return presignedImageUpload(data, { label: 'widget hero', prefix: 'widget-hero' })
  })

/**
 * Get a presigned URL for uploading user avatars. The key sits in the
 * uploader's own avatar folder, which is the only place saveAvatarKeyFn
 * accepts a new avatar from.
 */
export const getAvatarUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    return presignedImageUpload(data, { label: 'avatar', prefix: avatarFolderFor(auth.user.id) })
  })

/**
 * Get a presigned URL for uploading the AI agent's avatar. Gated on
 * ai.customer.manage; the returned publicUrl is stored in identity.avatarUrl.
 */
export const getAssistantAvatarUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(imageUploadSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.AI_CUSTOMER_MANAGE })
    return presignedImageUpload(data, { label: 'assistant avatar', prefix: 'assistant-avatars' })
  })

const fontUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  fileSize: z.number().int().positive(),
})

export type FontUploadResult =
  | { ok: true; uploadUrl: string; key: string; contentType: string }
  | {
      ok: false
      code: 'STORAGE_UNAVAILABLE' | 'NOT_A_FONT' | 'TOO_LARGE' | 'TOO_MANY_STAGED_UPLOADS'
      message: string
    }

/**
 * Get a presigned URL for uploading one file of a portal font: woff2 (up to
 * 400 KB), woff (600 KB), ttf or otf (1 MB). The upload itself checks the
 * file's signature. Allowed on every plan.
 */
export const getFontUploadUrlFn = createServerFn({ method: 'POST' })
  .validator(fontUploadSchema)
  .handler(async ({ data }): Promise<FontUploadResult> => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_BRANDING })
    const { FONT_FORMATS, FONT_UPLOADS, fontExtension, sizeLabel } =
      await import('@/lib/shared/theme/font-uploads')
    if (!isS3Usable()) {
      return {
        ok: false,
        code: 'STORAGE_UNAVAILABLE',
        message: 'Uploading fonts needs file storage.',
      }
    }
    const ext = fontExtension(data.filename)
    if (!ext) {
      return {
        ok: false,
        code: 'NOT_A_FONT',
        message: `${data.filename} is not a woff2, woff, ttf or otf file.`,
      }
    }
    if (data.fileSize > FONT_FORMATS[ext].maxBytes) {
      return {
        ok: false,
        code: 'TOO_LARGE',
        message: `${data.filename} is over ${sizeLabel(FONT_FORMATS[ext].maxBytes)}.`,
      }
    }
    const key = generateStorageKey(FONT_UPLOADS.prefix, data.filename)
    // Staged until a publish names it in the theme; the daily sweep removes
    // it otherwise. Recorded before the URL is handed out.
    const { recordStagedUpload } =
      await import('@/lib/server/domains/settings/settings.staged-uploads')
    try {
      await recordStagedUpload(key)
    } catch (err) {
      if (err instanceof ValidationError && err.code === 'TOO_MANY_STAGED_UPLOADS') {
        return { ok: false, code: 'TOO_MANY_STAGED_UPLOADS', message: err.message }
      }
      throw err
    }
    const contentType = FONT_FORMATS[ext].type
    const { uploadUrl } = await generatePresignedUploadUrl(key, contentType)
    log.info({ key }, 'font upload url issued')
    return { ok: true, uploadUrl, key, contentType }
  })
