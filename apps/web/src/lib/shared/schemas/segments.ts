/**
 * The format of a segment slug. The slug is the stable key widget tokens and
 * REST callers address a segment by, so it is shared by the server checks and
 * the admin form.
 */
export const SEGMENT_SLUG_RE = /^[a-z0-9-]+$/
export const SEGMENT_SLUG_MAX = 100

export function isValidSegmentSlug(slug: string): boolean {
  return slug.length <= SEGMENT_SLUG_MAX && SEGMENT_SLUG_RE.test(slug)
}
