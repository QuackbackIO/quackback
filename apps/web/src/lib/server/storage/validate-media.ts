import { SVG_LOGO_PREFIX, SVG_TYPE } from './serve-policy'
import { isAllowedImageType } from './s3'
import { sniffImageMime, sniffFontFormat } from '../content/magic-bytes'
import { sanitizeSvg } from '../content/svg-sanitize'
import {
  FONT_FORMATS,
  FONT_UPLOADS,
  fontExtension,
  fontTypeExtension,
} from '@/lib/shared/theme/font-uploads'
import { MAX_SVG_UPLOAD_BYTES } from '@/lib/shared/storage-config'

type Result =
  { ok: true; bytes: Uint8Array } | { ok: false; status: 400 | 413; code?: string; error: string }

/** The dashboard's signed PUT and the API must enforce the same media policy. */
export function validateMedia(key: string, ct: string, body: Uint8Array): Result {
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
      return { ok: false, status: 400, error: 'File content does not match its type' }
    }
    if (bytes.byteLength > FONT_FORMATS[fontType].maxBytes) {
      return { ok: false, status: 413, error: 'File too large' }
    }
  } else if (ct === SVG_TYPE) {
    const clean = key.startsWith(SVG_LOGO_PREFIX)
      ? sanitizeSvg(bytes.toString('utf8'), { maxBytes: MAX_SVG_UPLOAD_BYTES })
      : null
    if (!clean) {
      // Said in words for the person uploading: the editor shows `error` as is.
      return {
        ok: false,
        status: 400,
        code: 'SVG_NOT_SAFE',
        error: "This SVG can't be used. Try a PNG or a simpler SVG.",
      }
    }
    stored = new TextEncoder().encode(clean)
  } else if (!isAllowedImageType(ct) || sniffImageMime(bytes) !== ct) {
    return { ok: false, status: 400, error: 'File content does not match its type' }
  }

  return { ok: true, bytes: stored }
}
