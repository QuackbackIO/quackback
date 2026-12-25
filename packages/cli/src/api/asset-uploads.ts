import { object, Problem } from '../result'
import type { IdentityResponse } from './wire.generated'

type Limits = NonNullable<IdentityResponse['assetUploadLimits']>
export const assetPath = (path: string) =>
  path.startsWith('/assets/') || path === '/profile/avatar' || path === '/widget/hero'

function size(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

// Older servers omit these numbers. They are size hints, never grants.
export function readAssetLimits(value: unknown): Limits | undefined {
  if (!object(value)) return
  const maxFontBytes: Record<string, number> = {}
  if (object(value.maxFontBytes)) {
    for (const ext of ['woff2', 'woff', 'otf', 'ttf']) {
      const bytes = size(value.maxFontBytes[ext])
      if (bytes) maxFontBytes[ext] = bytes
    }
  }
  return {
    maxImageBytes: size(value.maxImageBytes),
    maxHeaderSvgBytes: size(value.maxHeaderSvgBytes),
    maxFontBytes,
  }
}

export function assetLimit(path: string, fileName: string, limits?: Limits) {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase()
  if (path === '/assets/font')
    return ext && limits?.maxFontBytes && Object.hasOwn(limits.maxFontBytes, ext)
      ? limits.maxFontBytes[ext]
      : undefined
  if (path === '/assets/header-logo' && ext === 'svg') return limits?.maxHeaderSvgBytes
  return limits?.maxImageBytes
}

export function oversizedAsset(
  bytes: number,
  limit: number,
  piped: boolean,
  local: boolean
): never {
  const size = piped
    ? 'The input contains at least ' + bytes + ' bytes.'
    : 'The file is ' + bytes + ' bytes.'
  const limitText = local
    ? ' This CLI reads at most ' + limit + ' bytes. Your workspace may have a lower limit.'
    : ' The upload limit is ' + limit + ' bytes.'
  throw new Problem(local ? 'invalid_usage' : 'too_large', size + limitText, local ? 2 : 1, {
    hint: 'Use a smaller file.',
    max: limit,
    ...(piped ? {} : { current: bytes }),
    retryable: false,
  })
}
