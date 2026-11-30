/**
 * Whether a workspace logo can be read on the white email card.
 *
 * A wordmark made for a coloured portal header is often white, and on the
 * white email card it would vanish. Each logo image is judged once, from its
 * own pixels, the first time an email would show it: the verdict is kept in
 * the settings metadata bag, keyed by the image's storage key (every upload
 * gets a new key, so a new logo is judged afresh). Emails then pass over a
 * pale logo to the next mark in the logo rule, ending at the workspace name.
 *
 * The rule is the logo editor's (shared/theme/logo-ink.ts): an ink shows when
 * it stands off the surface by INK_SHOWS (1.6:1), and the logo shows when
 * half of it is drawn in inks that do, or when those inks reach across most
 * of it. 1.6:1 is a little above where light grey stops being seen on white
 * (#d9d9d9 is 1.4:1, #cccccc is 1.6:1): a mid grey (3.9:1) shows, a light
 * grey or white glyph does not. A ground at all four corners (a JPEG's white
 * background) is a plate the logo sits on, not the logo.
 */
import type { SettingsRecord } from '@/lib/server/domains/settings/settings.helpers'
import { logger } from '@/lib/server/logger'
import { sniffImageMime } from '@/lib/server/content/magic-bytes'
import { logoShowsOn, type LogoInkShare } from '@/lib/shared/theme/logo-ink'

const log = logger.child({ component: 'email-pale-logo' })

export type EmailLogoTone = 'pale' | 'shows' | 'unknown'

/**
 * Key inside the `settings.metadata` bag: storage key to verdict, or to the
 * time a read of the image last failed.
 */
export const EMAIL_LOGO_TONES_KEY = 'emailLogoTones'

type StoredTone = EmailLogoTone | { failedAt: string }

/** After a failed read, sends wait this long before reading the image again. */
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000

/** The email card's colour. */
const EMAIL_CARD = '#ffffff'
/** The logo is counted at this size on its longer side, as the editor counts it. */
const COUNT_SIDE = 160
const MAX_INKS = 8
/** Uploads are capped at 5 MB; anything larger is not read. */
const MAX_BYTES = 6 * 1024 * 1024
/**
 * Images claiming more pixels than this are not decoded: decoding runs in the
 * sending process, and a logo is rarely past 3000 by 2000.
 */
const MAX_PIXELS = 6_000_000
/** How long the first send waits for the image before sending without a verdict. */
const READ_TIMEOUT_MS = 3000

/** Formats the decoder reads. WebP and SVG are not among them. */
const DECODABLE = new Set(['image/png', 'image/jpeg', 'image/gif'])

/**
 * The inks in an RGBA pixel buffer, by the share of the logo each draws,
 * counted as the editor counts an upload (logo-ink-count.ts): colours in steps
 * of 16 a channel, each pixel weighted by how solid it is, the ink at all four
 * corners marked as the picture's plate. `premultiplied` pixels carry colour
 * already multiplied by alpha, as the decoder hands them over.
 */
export function inksOfPixels(
  data: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  premultiplied: boolean
): LogoInkShare[] {
  type Ink = { r: number; g: number; b: number; weight: number; box: number[] }
  const pixel = (i: number) => {
    const a = data[i + 3]!
    if (!premultiplied || a === 0) return [data[i]!, data[i + 1]!, data[i + 2]!, a] as const
    const un = (c: number) => Math.min(255, Math.round((c * 255) / a))
    return [un(data[i]!), un(data[i + 1]!), un(data[i + 2]!), a] as const
  }
  const keyOf = (r: number, g: number, b: number) => ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
  const weights = new Map<number, Ink>()
  let total = 0
  for (let p = 0; p < width * height; p++) {
    const [r, g, b, a] = pixel(p * 4)
    const alpha = a / 255
    if (alpha < 0.2) continue
    const key = keyOf(r, g, b)
    const x = p % width
    const y = Math.floor(p / width)
    const entry = weights.get(key) ?? { r: 0, g: 0, b: 0, weight: 0, box: [x, y, x, y] }
    entry.r += r * alpha
    entry.g += g * alpha
    entry.b += b * alpha
    entry.weight += alpha
    if (alpha >= 0.6)
      entry.box = [
        Math.min(entry.box[0]!, x),
        Math.min(entry.box[1]!, y),
        Math.max(entry.box[2]!, x),
        Math.max(entry.box[3]!, y),
      ]
    weights.set(key, entry)
    total += alpha
  }
  if (total === 0) return []
  const cornerKeys = [0, width - 1, (height - 1) * width, height * width - 1].map((p) => {
    const [r, g, b, a] = pixel(p * 4)
    return a / 255 >= 0.6 ? keyOf(r, g, b) : -1
  })
  const ground = cornerKeys.every((key) => key !== -1 && key === cornerKeys[0])
    ? weights.get(cornerKeys[0]!)
    : undefined
  const hex = (value: number) => Math.round(value).toString(16).padStart(2, '0')
  return [...weights.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, MAX_INKS)
    .map((ink) => ({
      color: `#${hex(ink.r / ink.weight)}${hex(ink.g / ink.weight)}${hex(ink.b / ink.weight)}`,
      share: ink.weight / total,
      box: [
        ink.box[0]! / width,
        ink.box[1]! / height,
        (ink.box[2]! + 1) / width,
        (ink.box[3]! + 1) / height,
      ],
      ...(ink === ground ? { plate: true } : {}),
    }))
}

/**
 * Whether a logo image reads on the white email card. Unknown for a format
 * the decoder does not read (WebP, SVG), for bytes that are no image, and for
 * one too large to decode: the logo is then shown, as before.
 */
export async function measureEmailLogoTone(bytes: Uint8Array): Promise<EmailLogoTone> {
  const mime = sniffImageMime(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  if (!mime || !DECODABLE.has(mime) || bytes.byteLength > MAX_BYTES) return 'unknown'
  try {
    const { loadMupdf, destroy } = await import('@/lib/server/domains/files/preview/mupdf')
    const mupdf = await loadMupdf()
    const image = new mupdf.Image(bytes)
    const pixels = image.getWidth() * image.getHeight()
    destroy(image)
    if (!(pixels > 0) || pixels > MAX_PIXELS) return 'unknown'
    const doc = mupdf.Document.openDocument(bytes, mime)
    try {
      const page = doc.loadPage(0)
      try {
        const [x0, y0, x1, y1] = page.getBounds()
        const side = Math.max(x1 - x0, y1 - y0)
        if (!(side > 0)) return 'unknown'
        const scale = Math.min(1, COUNT_SIDE / side)
        const pixmap = page.toPixmap(
          mupdf.Matrix.scale(scale, scale),
          mupdf.ColorSpace.DeviceRGB,
          true,
          false
        )
        try {
          const inks = inksOfPixels(pixmap.getPixels(), pixmap.getWidth(), pixmap.getHeight(), true)
          // Nothing solid, or nothing but a ground that melts into the card
          // (no verdict from the rule), draws nothing there.
          return logoShowsOn(inks, EMAIL_CARD) ? 'shows' : 'pale'
        } finally {
          destroy(pixmap)
        }
      } finally {
        destroy(page)
      }
    } finally {
      destroy(doc)
    }
  } catch (err) {
    log.warn({ err, mime }, 'logo image could not be read; emails show it as it is')
    return 'unknown'
  }
}

/** Many mail clients do not show SVG, so an SVG logo is never sent, nor judged. */
const isSvgKey = (key: string) => /\.svgz?$/i.test(key)

/** The verdicts stored in the metadata bag, read leniently: a bad bag holds none. */
function storedTones(metadata: string | null): Record<string, StoredTone> {
  if (!metadata) return {}
  try {
    const bag = JSON.parse(metadata) as Record<string, unknown> | null
    const tones = bag?.[EMAIL_LOGO_TONES_KEY]
    if (!tones || typeof tones !== 'object' || Array.isArray(tones)) return {}
    return Object.fromEntries(
      Object.entries(tones).filter(
        (e): e is [string, StoredTone] =>
          e[1] === 'pale' ||
          e[1] === 'shows' ||
          e[1] === 'unknown' ||
          (typeof e[1] === 'object' &&
            e[1] !== null &&
            typeof (e[1] as { failedAt?: unknown }).failedAt === 'string')
      )
    )
  } catch {
    return {}
  }
}

/** Whether a key needs reading now: no verdict, or a failed read long enough ago. */
function due(stored: StoredTone | undefined, now: number): boolean {
  if (stored === undefined) return true
  if (typeof stored === 'string') return false
  const failedAt = Date.parse(stored.failedAt)
  return !(now - failedAt < RETRY_AFTER_MS)
}

async function readLogo(key: string): Promise<Uint8Array | null> {
  const { getS3Object } = await import('@/lib/server/storage/s3')
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), READ_TIMEOUT_MS)
  })
  const read = (async () => {
    const object = await getS3Object(key)
    const reader = object.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > MAX_BYTES) {
          // Too large to judge: no bytes, which is judged unknown.
          await reader.cancel()
          return new Uint8Array(0)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks)
  })()
  try {
    return await Promise.race([read, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The storage keys among `keys` whose logo is too pale for the white email
 * card. A key with no verdict yet is judged now, once: the verdict is written
 * to the metadata bag in the background (the send never waits on a settings
 * write, so a send inside an open transaction cannot block on it), keeping
 * only the verdicts of the logos in use. A logo that cannot be fetched gets
 * no verdict and shows; the failed read is noted, and sends try again only
 * once RETRY_AFTER_MS has passed, so a missing image is not read on every send.
 */
export async function paleEmailLogoKeys(
  row: Pick<SettingsRecord, 'metadata'>,
  keys: ReadonlyArray<string | null | undefined>,
  now = Date.now()
): Promise<string[]> {
  const inUse = [...new Set(keys.filter((k): k is string => !!k && !isSvgKey(k)))]
  if (inUse.length === 0) return []
  const tones = storedTones(row.metadata)
  const judged: Record<string, StoredTone> = {}
  const failed = { failedAt: new Date(now).toISOString() }
  await Promise.all(
    inUse
      .filter((key) => due(tones[key], now))
      .map(async (key) => {
        try {
          const bytes = await readLogo(key)
          if (bytes) judged[key] = await measureEmailLogoTone(bytes)
          else {
            judged[key] = failed
            log.warn({ logo_key: key }, 'logo image read timed out; judged on a later send')
          }
        } catch (err) {
          judged[key] = failed
          log.warn({ err, logo_key: key }, 'logo image read failed; judged on a later send')
        }
      })
  )
  if (Object.keys(judged).length > 0) void saveTones(judged, inUse)
  const all = { ...tones, ...judged }
  return inUse.filter((key) => all[key] === 'pale')
}

async function saveTones(judged: Record<string, StoredTone>, inUse: string[]): Promise<void> {
  try {
    const { writeMetadataKey } = await import('@/lib/server/domains/settings/settings.helpers')
    await writeMetadataKey(EMAIL_LOGO_TONES_KEY, (stored: string | null) => {
      const merged = { ...storedTones(stored), ...judged }
      return Object.fromEntries(inUse.filter((k) => k in merged).map((k) => [k, merged[k]!]))
    })
    log.info({ tones: judged }, 'email logo verdicts saved')
  } catch (err) {
    log.warn({ err }, 'email logo verdicts not saved; judged again on a later send')
  }
}
