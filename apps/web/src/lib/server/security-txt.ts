/**
 * The body of `/.well-known/security.txt` (RFC 9116).
 *
 * Every install serves the same file: it tells a researcher how to report a
 * problem in the Quackback software, which is the project's to fix whoever
 * runs the site. The contact details are the ones in SECURITY.md.
 */

const CONTACT_EMAIL = 'security@quackback.io'
const REPOSITORY_URL = 'https://github.com/QuackbackIO/quackback'

/**
 * How far ahead `Expires` is set. RFC 9116 recommends less than a year. The
 * date is worked out from the current day on each request, so a running
 * install never serves an expired file.
 */
export const SECURITY_TXT_VALID_DAYS = 360

const DAY_MS = 24 * 60 * 60 * 1000

export function buildSecurityTxt(now: Date): string {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const expires = new Date(today + SECURITY_TXT_VALID_DAYS * DAY_MS)
  return [
    '# Report security problems in the Quackback software here.',
    `Contact: mailto:${CONTACT_EMAIL}`,
    `Contact: ${REPOSITORY_URL}/security/advisories/new`,
    `Expires: ${expires.toISOString()}`,
    'Preferred-Languages: en',
    `Policy: ${REPOSITORY_URL}/blob/main/SECURITY.md`,
    '',
  ].join('\n')
}
