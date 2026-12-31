interface HeadMatch {
  context?: unknown
}

/**
 * Portal social share (OG) image resolution.
 *
 * Always the workspace logo, then the bundled default. A stored custom OG
 * image is no longer read (`portal_og_image_key` is leftover). Relative
 * fallbacks are joined to `origin` so crawlers receive an absolute URL.
 */
export function resolvePortalOgImageUrl(
  branding: { logoUrl?: string | null } | null | undefined,
  origin?: string | null
): string {
  const src = branding?.logoUrl || '/logo.png'
  if (!origin) return src
  try {
    return new URL(src, origin.endsWith('/') ? origin : `${origin}/`).toString()
  } catch {
    return src
  }
}

/**
 * The og:image tag of a portal page, or none: a workspace that bought branding
 * removal and has no logo shares no image rather than Quackback's.
 */
export function portalOgImageMeta(imageUrl: string, matches: readonly HeadMatch[]) {
  const context = matches[0]?.context as
    | {
        brandingRemoved?: boolean
        settings?: { brandingData?: { logoUrl?: string | null } } | null
      }
    | undefined
  if (context?.brandingRemoved && !context.settings?.brandingData?.logoUrl) return []
  return [{ property: 'og:image', content: imageUrl }]
}
