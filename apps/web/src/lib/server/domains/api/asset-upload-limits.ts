import { DEFAULT_REQUEST_BODY_LIMIT, requestBodyLimit } from '@/lib/server/request-body-limit'
import { MAX_FILE_SIZE, MAX_SVG_UPLOAD_BYTES } from '@/lib/shared/storage-config'
import { FONT_FORMATS } from '@/lib/shared/theme/font-uploads'

const fontRequestBytes = requestBodyLimit('/api/v1/assets/font')
export const assetFonts = Object.fromEntries(
  Object.entries(FONT_FORMATS).map(([extension, font]) => [
    extension,
    { ...font, maxBytes: Math.min(font.maxBytes, fontRequestBytes) },
  ])
)

// Image routes take raw bytes and share the default request limit. Keep
// storage configuration and workspace permissions out of the public sizes.
export const assetUploadLimits = {
  maxImageBytes: Math.min(MAX_FILE_SIZE, DEFAULT_REQUEST_BODY_LIMIT),
  maxHeaderSvgBytes: Math.min(MAX_SVG_UPLOAD_BYTES, requestBodyLimit('/api/v1/assets/header-logo')),
  maxFontBytes: Object.fromEntries(
    Object.entries(assetFonts).map(([extension, font]) => [extension, font.maxBytes])
  ),
}
