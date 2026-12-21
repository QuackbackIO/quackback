/** Headers the probe sets itself or that control framing; a caller may not set them. */
const RESERVED_HEADERS = new Set([
  'accept-encoding',
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
])

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export function isHttpHeaderName(name: string): boolean {
  return HEADER_NAME.test(name)
}

/** Shared by the draft editor and the probe, which always checks the request again. */
export function isProbeHeaderName(name: string): boolean {
  const lower = name.toLowerCase()
  return isHttpHeaderName(name) && !RESERVED_HEADERS.has(lower) && !lower.startsWith('proxy-')
}

export function hasBadHeaderValue(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) return true
  }
  return false
}
