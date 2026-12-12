/**
 * Character-set decoding for inbound email.
 *
 * A MIME text part, an RFC 2047 encoded-word and an RFC 2231 parameter each
 * name the character set their bytes are written in. Reading those bytes as
 * UTF-8 regardless turns every non-ASCII character of a Latin-1, GB18030 or
 * Shift_JIS message into U+FFFD, which is unrecoverable once stored.
 *
 * Decoding goes through the runtime's `TextDecoder`, which implements the
 * WHATWG encoding set (the ISO-8859 and Windows code pages, KOI8, the CJK
 * multi-byte encodings, ISO-2022-JP, UTF-16), so no conversion tables ship
 * with the app. Every function here is a single pass over its input.
 */

import { isUtf8 } from 'node:buffer'

/** A declared charset longer than this (quotes and language suffix included)
 *  is not a label; it is ignored before anything else looks at it. */
export const MAX_CHARSET_LABEL_CHARS = 40

/** Labels meaning "UTF-16, byte order given by the BOM". `TextDecoder` reads
 *  all of them as little-endian whatever the BOM says. */
const UTF16_LABELS = new Set([
  'utf-16',
  'utf16',
  'unicode',
  'ucs-2',
  'iso-10646-ucs-2',
  'csunicode',
])

/** Names mail clients use that `TextDecoder` does not know. */
const CHARSET_ALIASES: Record<string, string> = {
  'latin-1': 'windows-1252',
  'cp-1252': 'windows-1252',
  'win-1252': 'windows-1252',
  cp932: 'shift_jis',
  cp936: 'gbk',
  'euc-cn': 'gbk',
  cp949: 'euc-kr',
  ms949: 'euc-kr',
  ks_c_5601: 'euc-kr',
  cp950: 'big5',
  cp65001: 'utf-8',
}

/**
 * The bare lower-cased charset name from a declared value: quotes (double or
 * single) and surrounding space removed, and an RFC 2231 language suffix
 * (`iso-8859-1*en`) dropped. Null when nothing usable is left.
 */
export function normalizeCharsetLabel(raw: string | null | undefined): string | null {
  // The length is checked first: everything below then runs on a short string,
  // whatever the sender put in the header.
  if (!raw || raw.length > MAX_CHARSET_LABEL_CHARS) return null
  let label = raw
    .trim()
    .replace(/^["']+/, '')
    .replace(/["']+$/, '')
    .trim()
    .toLowerCase()
  const star = label.indexOf('*')
  if (star !== -1) label = label.slice(0, star).trim()
  return label || null
}

/** What Windows-1252 puts at 0x80 to 0x9F, where ISO-8859-1 has control
 *  codes. The five bytes it leaves unassigned keep their control code. */
const WINDOWS_1252_HIGH = String.fromCharCode(
  // prettier-ignore
  ...[
    0x20ac, 0x0081, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
    0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x008d, 0x017d, 0x008f,
    0x0090, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
    0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x009d, 0x017e, 0x0178,
  ]
)

/**
 * Windows-1252, which is also what the labels `iso-8859-1`, `latin1` and
 * `us-ascii` mean on the web and in mail. Done here instead of through
 * `TextDecoder` because one runtime's decoder leaves 0x80 to 0x9F as control
 * codes, which loses curly quotes, dashes and the euro sign.
 */
function decodeWindows1252(bytes: Uint8Array): string {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  // Outside 0x80 to 0x9F the two character sets are the same.
  if (!/[\u0080-\u009f]/.test(text)) return text
  const units = Buffer.allocUnsafe(bytes.length * 2)
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!
    const unit = byte >= 0x80 && byte <= 0x9f ? WINDOWS_1252_HIGH.charCodeAt(byte - 0x80) : byte
    units[2 * i] = unit & 0xff
    units[2 * i + 1] = unit >> 8
  }
  return units.toString('utf16le')
}

/** Shared by every piece of undeclared text; it runs once per header line. */
const UTF8 = new TextDecoder('utf-8')

/**
 * Decode bytes under a normalized label. Null when the runtime has no decoder
 * for the label, or when `fatal` is set and the bytes are not valid in it.
 *
 * A Windows-1252 label (which `iso-8859-1`, `latin1` and `us-ascii` all are)
 * is taken at its word only when `fatal` is set. Otherwise bytes that are valid
 * UTF-8 are read as UTF-8: mail software that writes UTF-8 under one of these
 * labels is common, and real Windows-1252 text is almost never valid UTF-8.
 */
function decodeWithLabel(bytes: Uint8Array, label: string, fatal: boolean): string | null {
  let name = Object.hasOwn(CHARSET_ALIASES, label) ? CHARSET_ALIASES[label]! : label
  // UTF-16 with the byte order taken from the BOM, big-endian without one
  // (RFC 2781 section 4.3).
  if (UTF16_LABELS.has(name)) {
    name = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-16be'
  }
  try {
    const decoder = new TextDecoder(name, { fatal })
    if (decoder.encoding !== 'windows-1252') return decoder.decode(bytes)
    return fatal ? decodeWindows1252(bytes) : decodeUndeclaredText(bytes)
  } catch {
    return null
  }
}

/**
 * Text whose character set is not known: UTF-8 when the bytes are valid UTF-8
 * (which includes plain ASCII), otherwise Windows-1252. Windows-1252 assigns a
 * character to every byte and is a superset of ISO-8859-1, so it never loses
 * the ASCII part of a message and is right for most Western legacy mail.
 */
export function decodeUndeclaredText(bytes: Uint8Array): string {
  // Checked without throwing: this runs once per 8-bit header line, and an
  // exception per line is most of the cost of a message full of them.
  return isUtf8(bytes) ? UTF8.decode(bytes) : decodeWindows1252(bytes)
}

/**
 * Decode bytes in a declared character set, strictly: null when the charset is
 * unknown to the runtime or the bytes are not valid in it. For short header
 * tokens, where the caller would rather keep the original than guess.
 */
export function decodeCharsetStrict(bytes: Uint8Array, charset: string | null): string | null {
  const label = normalizeCharsetLabel(charset)
  return label ? decodeWithLabel(bytes, label, true) : null
}

/**
 * Decode the bytes of a text body in its declared character set.
 *
 * Never throws and never drops the body: a byte sequence that is invalid in the
 * declared charset becomes U+FFFD in place, and an absent or unknown
 * declaration falls back to `decodeUndeclaredText`.
 */
export function decodeCharset(bytes: Uint8Array, charset: string | null): string {
  const label = normalizeCharsetLabel(charset)
  return (label && decodeWithLabel(bytes, label, false)) ?? decodeUndeclaredText(bytes)
}

/** The value of a hex digit's char code, or -1. */
function hexValue(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x41 && code <= 0x46) return code - 0x37
  if (code >= 0x61 && code <= 0x66) return code - 0x57
  return -1
}

/**
 * Resolve `<marker>XX` hex escapes to bytes: `=XX` for quoted-printable and
 * Q-encoding, `%XX` for RFC 2231. An escape that is not two hex digits stays as
 * written. Every other character contributes its low byte, so the input is
 * expected to be ASCII or a byte-per-character (latin1) string. `underscoreIsSpace`
 * is the one extra rule of Q-encoding.
 */
export function decodeHexEscapes(
  input: string,
  marker: '=' | '%',
  underscoreIsSpace = false
): Buffer {
  const markerCode = marker.charCodeAt(0)
  const out = Buffer.allocUnsafe(input.length)
  let n = 0
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code === markerCode && i + 2 < input.length) {
      const hi = hexValue(input.charCodeAt(i + 1))
      const lo = hexValue(input.charCodeAt(i + 2))
      if (hi !== -1 && lo !== -1) {
        out[n++] = (hi << 4) | lo
        i += 2
        continue
      }
    }
    out[n++] = underscoreIsSpace && code === 0x5f ? 0x20 : code & 0xff
  }
  return out.subarray(0, n)
}
