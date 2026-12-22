import { domainToASCII } from '@/lib/shared/domain-to-ascii'
import { z } from 'zod'

/**
 * RFC 6761 reserved suffixes — never legitimate verifiable domains.
 * `.localhost` and `.example` are commonly forgotten alongside the
 * better-known `.test` / `.invalid`.
 */
const RESERVED_SUFFIXES = ['.test', '.example', '.invalid', '.localhost']

/**
 * Canonicalise a domain string for storage and comparison.
 *
 * Rules:
 *  - Trim and strip a single trailing dot (`acme.com.` → `acme.com`).
 *  - Run through `domainToASCII` so IDN labels become punycode.
 *  - Lowercase the ASCII form.
 *  - Reject single-label hostnames (must contain at least one dot).
 *  - Reject IP literals (v4 dotted-quad, v6 colons).
 *  - Reject RFC 6761 reserved suffixes.
 *
 * Returns null when the input fails any rule. Callers treat null as
 * "invalid domain" — never persist or compare against a null result.
 *
 * Used both at write time (`setSsoDomainFn`) and at read time
 * (`isEmailAtVerifiedDomain`) so a stored canonical name matches a
 * mixed-case or trailing-dot email without ambiguity.
 */
export function normalizeDomain(input: string | undefined | null): string | null {
  if (!input) return null
  const trimmed = input.trim().replace(/\.$/, '')
  if (!trimmed) return null

  // IPv4 literal — `domainToASCII` would happily echo it back, but
  // we want explicit rejection.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(trimmed)) return null
  // A hostname must stand on its own. The URL-based IDN conversion would
  // otherwise discard path/query/fragment text or decode escaped input.
  if (/[\\/:@?#%]/.test(trimmed)) return null

  const ascii = domainToASCII(trimmed)
  if (!ascii) return null

  const lower = ascii.toLowerCase()
  if (!lower.includes('.') || lower.length > 253) return null
  // The URL parser canonicalizes some numeric hostnames into IPv4.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(lower)) return null
  if (lower.split('.').some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    return null

  for (const suffix of RESERVED_SUFFIXES) {
    if (lower === suffix.slice(1) || lower.endsWith(suffix)) return null
  }

  return lower
}

/**
 * Extract and canonicalise the domain portion of an email address.
 * `Foo+PostTag@ACME.COM.` → `acme.com`. Returns null if the input doesn't
 * contain a single `@` or the domain part fails normalisation.
 */
export function emailDomain(email: string | undefined | null): string | null {
  if (!email) return null
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) return null
  return normalizeDomain(email.slice(at + 1))
}

/**
 * Verifiable domain name — what an admin pastes when claiming `acme.com`
 * for SSO. Validates AND normalises in one step via the transformer;
 * downstream callers always see the canonical lowercase ASCII form.
 *
 * Lives here with the server's other domain rules. `normalizeDomain` itself
 * runs in either environment (see `@/lib/shared/domain-to-ascii`), but SSO
 * domains are only ever validated on the server.
 */
/** The refusal code for a name that is not a domain anyone can prove. */
export const DOMAIN_NOT_PUBLIC = 'DOMAIN_NOT_PUBLIC'

/**
 * A failed `verifiableDomain` parse as a refusal code and its English: a name
 * that is not a public domain gets its own code, so the page words it in the
 * teammate's language; an empty or overlong name stays `INVALID_DOMAIN`.
 */
export function domainRefusal(issues: readonly { code: string; message: string }[]): {
  code: 'INVALID_DOMAIN' | typeof DOMAIN_NOT_PUBLIC
  message: string
} {
  const issue = issues[0]
  if (issue?.code === 'custom') return { code: DOMAIN_NOT_PUBLIC, message: issue.message }
  return { code: 'INVALID_DOMAIN', message: issue?.message ?? 'Enter a domain like acme.com.' }
}

export const verifiableDomain = z
  .string()
  .min(1, 'Domain is required')
  .max(253, 'Domain too long')
  .transform((v, ctx) => {
    const norm = normalizeDomain(v)
    if (norm === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Must be a public FQDN (e.g. "acme.com")',
      })
      return z.NEVER
    }
    return norm
  })
