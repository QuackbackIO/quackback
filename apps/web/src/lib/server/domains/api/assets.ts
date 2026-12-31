import {
  isS3Usable,
  generateStorageKey,
  MAX_FILE_SIZE,
  uploadObject,
} from '@/lib/server/storage/s3'
import { validateMedia } from '@/lib/server/storage/validate-media'
import { avatarFolderFor } from '@/lib/server/storage/avatar-keys'
import { readBodyWithLimit } from '@/lib/server/utils/read-body'
import { DomainException, ValidationError, ServiceUnavailableError } from '@/lib/shared/errors'
import { typeForExtension } from '@/lib/shared/files/file-types'
import { FONT_FORMATS, fontExtension } from '@/lib/shared/theme/font-uploads'
import {
  recordStagedUpload,
  STAGED_UPLOAD_GRACE_MS,
  isStageableKey,
} from '../settings/settings.staged-uploads'
import { changeOwnAvatar } from '../principals/own-avatar'
import { saveWidgetHeroImageKey, deleteWidgetHeroImage } from '../settings/settings.widget'
import { assetQuery } from './assets-contract'
import { assetFonts, assetUploadLimits } from './asset-upload-limits'
import { validatedQuery } from './query'
import { profileRow } from './account'
import type { ApiAuthContext } from './auth'

const images = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico']
class AssetTooLarge extends DomainException {
  readonly statusCode = 413
  constructor(limit: number) {
    super('PAYLOAD_TOO_LARGE', 'This asset exceeds its limit of ' + limit + ' bytes.')
  }
}

export function assetLimits() {
  return {
    configured: isS3Usable(),
    imageTypes: images,
    maxImageBytes: assetUploadLimits.maxImageBytes,
    maxHeaderSvgBytes: assetUploadLimits.maxHeaderSvgBytes,
    fonts: assetFonts,
    stageHours: STAGED_UPLOAD_GRACE_MS / 3600000,
  }
}

async function upload(request: Request, prefix: string) {
  const { fileName } = validatedQuery(new URL(request.url), assetQuery)
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : ''
  const font = fontExtension(fileName)
  const svg = ext === 'svg' && prefix === 'header-logos'
  if (prefix === 'fonts' ? !font : !svg && !images.includes(ext))
    throw new ValidationError(
      'ASSET_FILE_TYPE',
      prefix === 'fonts'
        ? 'Use a WOFF2, WOFF, TTF or OTF font.'
        : 'Use a supported image extension. Only header logos accept SVG.'
    )
  const contentType = font ? FONT_FORMATS[font].type : typeForExtension(fileName)?.mime
  if (!contentType) throw new ValidationError('ASSET_FILE_TYPE', 'Unknown file extension.')
  if (!isS3Usable())
    throw new ServiceUnavailableError(
      'STORAGE_NOT_CONFIGURED',
      'Configure file storage before uploading assets.'
    )
  const limit = font
    ? FONT_FORMATS[font].maxBytes
    : svg
      ? assetUploadLimits.maxHeaderSvgBytes
      : MAX_FILE_SIZE
  const body = await readBodyWithLimit(request, limit)
  if (body === null) throw new AssetTooLarge(limit)
  if (!body.length) throw new ValidationError('VALIDATION_ERROR', 'Upload a nonempty file.')
  // Keep local names out of permanent public URLs. The folder, owner and
  // object name are chosen by the server, never by a request field.
  const key = generateStorageKey(prefix, 'asset.' + ext)
  const media = validateMedia(key, contentType, body)
  if (!media.ok) {
    if (media.status === 413) throw new AssetTooLarge(limit)
    throw new ValidationError(media.code ?? 'ASSET_FILE_TYPE', media.error)
  }
  const staged = isStageableKey(key)
  if (staged) await recordStagedUpload(key)
  const url = await uploadObject(key, media.bytes, contentType)
  return { key, url, size: media.bytes.length, contentType, staged }
}
export function icon(request: Request) {
  return upload(request, 'logos')
}
export function favicon(request: Request) {
  return upload(request, 'favicons')
}
export function headerLogo(request: Request) {
  return upload(request, 'header-logos')
}
export function font(request: Request) {
  return upload(request, 'fonts')
}
export function agentAvatar(request: Request) {
  return upload(request, 'assistant-avatars')
}
export function articleImage(request: Request) {
  return upload(request, 'help-center')
}
export function changelogImage(request: Request) {
  return upload(request, 'changelog-images')
}
export function postImage(request: Request) {
  return upload(request, 'post-images')
}

export async function setHero(request: Request) {
  const asset = await upload(request, 'widget-hero')
  await saveWidgetHeroImageKey(asset.key)
  return asset
}
export async function clearHero() {
  await deleteWidgetHeroImage()
  return { removed: true }
}
export async function setAvatar(auth: ApiAuthContext, request: Request) {
  const { userId } = await profileRow(auth)
  const asset = await upload(request, avatarFolderFor(userId))
  await changeOwnAvatar(userId, asset.key)
  return asset
}
export async function clearAvatar(auth: ApiAuthContext) {
  await changeOwnAvatar((await profileRow(auth)).userId, null)
  return { removed: true }
}
