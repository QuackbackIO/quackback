/**
 * Helpers for the email brand journeys (EML-BRAND-*),
 * e2e/tests/platform/email-brand.isolated.spec.ts.
 *
 * The brand is workspace-wide (the portal theme and the square logo), so these
 * run only in the isolated job and always put the settings back. An email is
 * a portal invite to an address only the test uses: its button, its fallback
 * link and its header carry the brand.
 */
import type { APIRequestContext } from '@playwright/test'
import { ISOLATED } from '../support/automation'
import { bustSettingsCache } from '../support/isolated-settings'
import { supportDb } from '../support/db'
import { callServerFn } from '../support/server-fns'
import { waitForMail, type MailpitMessage } from '../support/mailpit'
import type { ThemeConfig } from '../../src/lib/shared/theme/types'

/**
 * The settings columns the email brand reads. The metadata bag holds the
 * verdicts on which logos are too pale for the white card, so it goes back too.
 */
const BRAND_COLUMNS = [
  'branding_config',
  'logo_key',
  'header_display_mode',
  'header_logo_key',
  'metadata',
] as const
type BrandColumn = (typeof BRAND_COLUMNS)[number]
type BrandSnapshot = Record<BrandColumn, string | null>

/** The look a workspace with no brand gets: today's gold button and amber links. */
export const DEFAULT_LOOK = {
  fill: '#ffd43b',
  ink: '#09090b',
  link: '#b45309',
  logo: 'https://quackback.io/logo.png',
}

/**
 * Set the portal theme (stored as `branding_config`), the square logo and,
 * when given, the portal wordmark shown in the header, run `body`, then write
 * the columns back exactly as they were.
 */
export async function withBrand<T>(
  brand: { theme: ThemeConfig; logoKey?: string | null; wordmarkKey?: string },
  body: () => Promise<T>
): Promise<T> {
  if (!ISOLATED) throw new Error('withBrand outside the isolated job')
  const [snapshot] = await supportDb()<BrandSnapshot[]>`
    SELECT ${supportDb()([...BRAND_COLUMNS])} FROM settings LIMIT 1`
  if (!snapshot) throw new Error('no settings row')
  try {
    await supportDb()`UPDATE settings SET ${supportDb()({
      branding_config: JSON.stringify(brand.theme),
      logo_key: brand.logoKey ?? null,
      // Emails show the wordmark only when the portal header shows it.
      header_display_mode: brand.wordmarkKey ? 'custom_logo' : 'logo_and_name',
      header_logo_key: brand.wordmarkKey ?? null,
    })}`
    await bustSettingsCache()
    return await body()
  } finally {
    await supportDb()`UPDATE settings SET ${supportDb()(snapshot)}`
    await bustSettingsCache()
  }
}

/** Send a portal invite to `email` and return the delivered message. */
export async function inviteMail(admin: APIRequestContext, email: string): Promise<MailpitMessage> {
  const res = await callServerFn<{ results: { ok: boolean; error?: string }[] }>(
    admin,
    'sendPortalInviteFn',
    { emails: [email] }
  )
  if (!res.ok || !res.data.results[0]?.ok) {
    throw new Error(`sendPortalInviteFn failed: ${res.raw.slice(0, 400)}`)
  }
  return waitForMail({ to: email })
}

/** The inline style of the filled button (the call to action). */
export function buttonStyle(html: string): string {
  const style = (html.match(/style="[^"]*"/g) ?? []).find((s) => s.includes('padding:14px 28px'))
  if (!style) throw new Error('no button in the email')
  return style
}

/** One CSS property's value in an inline style, lowercased. */
export function cssValue(style: string, property: string): string | null {
  const match = style.match(new RegExp(`(?:^|[;"])${property}:([^;"]+)`))
  return match ? match[1].trim().toLowerCase() : null
}

/** The inline style of the "or copy this link" fallback: the link whose text is its own address. */
export function fallbackLinkStyle(html: string): string {
  const match = html.match(/<a [^>]*style="([^"]*)"[^>]*>https?:\/\/[^<]+<\/a>/)
  if (!match) throw new Error('no fallback link in the email')
  return match[1]
}

/** WCAG contrast of two `#rrggbb` colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** The colour-scheme metas in a message's head (what dark-mode mail apps read), name to content. */
export function colourSchemeMetas(html: string): Record<string, string> {
  const head = html.slice(0, Math.max(0, html.indexOf('</head>')))
  const out: Record<string, string> = {}
  for (const tag of head.match(/<meta\b[^>]*>/g) ?? []) {
    const name = tag.match(/\bname="([^"]*)"/)?.[1]
    const content = tag.match(/\bcontent="([^"]*)"/)?.[1]
    if (name && content !== undefined && /color-schemes?$/.test(name)) out[name] = content
  }
  return out
}

/**
 * The rating links in a message, each with the words a reader and a screen
 * reader get: the link text without the face, which is hidden from screen
 * readers.
 */
export function ratingLinks(html: string): Array<{ rating: string | null; words: string }> {
  return [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map((m) => ({ href: m[1].replace(/&amp;/g, '&'), inner: m[2] }))
    .filter((a) => a.href.includes('/csat?token='))
    .map((a) => ({
      rating: new URL(a.href).searchParams.get('rating'),
      words: a.inner
        // Text between the tags, with the screen-reader-hidden face left out.
        .split(/<span[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/span>/)
        .join('')
        .split(/<[^>]*>/)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    }))
}

/**
 * Upload `png` as the portal's wide header logo the way the logo editor does
 * (a presigned upload), and return its storage key.
 */
export async function uploadWordmark(
  admin: APIRequestContext,
  filename: string,
  png: Buffer
): Promise<string> {
  const res = await callServerFn<{ uploadUrl: string; key: string }>(
    admin,
    'getHeaderLogoUploadUrlFn',
    { filename, contentType: 'image/png', fileSize: png.length }
  )
  if (!res.ok) throw new Error(`getHeaderLogoUploadUrlFn failed: ${res.raw.slice(0, 400)}`)
  const put = await admin.put(res.data.uploadUrl, {
    headers: { 'content-type': 'image/png' },
    data: png,
  })
  if (put.status() >= 300) throw new Error(`upload failed: ${put.status()} ${await put.text()}`)
  return res.data.key
}

/** The verdict stored for one logo image: whether it reads on the white email card. */
export async function storedLogoTone(key: string): Promise<string | null> {
  const [row] = await supportDb()<{ tone: string | null }[]>`
    SELECT metadata::jsonb -> 'emailLogoTones' ->> ${key} AS tone FROM settings LIMIT 1`
  return row?.tone ?? null
}

/** The `src` of each image in a message, in order. */
export function imageSources(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))
}
