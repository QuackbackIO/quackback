/**
 * What the workspace settings language specs (languages-admin-workspace*.spec.ts)
 * allow as written, and the one check every page and dialog there passes: no
 * English, no raw ids or placeholders, no Latin leftovers in Arabic, no
 * sideways scroll, and labels within two lines.
 */
import { expect, type Page } from '@playwright/test'
import { adminLeftovers, expectNoSidewaysScroll, lineCounts } from './languages-admin'

/** Other teammates the suite makes, named in the members list. */
export const MADE_NAMES = /(Teammate|Customer) [0-9a-z]{6,12}/

/**
 * Names the pages keep as written in every language: products, protocols,
 * plan names, and example values such as claim paths. Role names are
 * workspace data, which the pages mark dir="auto" (and the scan skips); the
 * preset tier words (Admin, Member) are translated, so they are not listed.
 */
export const KEPT_AS_WRITTEN = [
  /\b(SSO|DNS|OAuth|OIDC|OpenID Connect|IdP|URL|URI|SMTP|SES|CSS|API|MCP|TXT|CNAME|JWKS|JWT|REST|2FA)\b/g,
  /\b(Quackback|Stripe|Google Workspace|Google|GitHub|GitLab|Microsoft|Entra|Okta|Auth0|Keycloak|Amazon|Resend|Apple|Discord|Slack|Copilot|Facebook|LinkedIn|Reddit|Twitter \/ X)\b/g,
  /\b(Free|Pro|Business|Enterprise)\b/g,
  /\b(UserInfo|groups|Realm|openid email profile)\b/g,
]

/**
 * The audit log lists event codes (company.created), record ids, sign-in
 * method codes (api_key) and API key names as recorded, in a fixed-width face.
 */
export const AUDIT_RECORDS = [
  // Who acted, by email, before the dotted codes below can cut it up.
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  // A domain the workspace settings spec adds and removes, named on the rows
  // that record it.
  /\blang[0-9a-z]+-[a-z-]+\.com\b/g,
  /\b[a-z]+(?:[._][a-z]+)+\b/g,
  /\b[a-z_]+_[0-9a-z]{26}\b/g,
  /support e2e (personal|workspace) key \d+/g,
  // INB-93's personal key records the teammate as Kim + the last six
  // characters of the test marker (base36 timestamp, worker and retry).
  /\bKim (?=[a-z0-9-]{6}\b)[a-z0-9]+-\d{2,4}\b/g,
]

/**
 * One-word codes a log's own rows show as recorded: a sign-in method after the
 * actor's role ("Member · oauth") and a record id or kind that is a cell's
 * whole text (a settings section such as "languages", an email kind such as
 * "reply"). Only the scans of the audit log and the email log take these, so
 * a lowercase English word elsewhere still fails.
 */
export const AUDIT_ONE_WORD_CODES = [/· [a-z]+$/g, /^[a-z]+$/g]

/**
 * Written by the workspace or by other tests: the seeded teammates' names, a
 * team other suites make ("support e2e"), and the DNS record values a domain
 * is proven with.
 */
export const WORKSPACE_DATA = [
  /\b(Ada Admin|Ben Agent|Cora Contributor|Demo User|Emily Davis|Jordan Moore|Morgan Taylor|Nico Noaccess|Sam Scoped)\b/g,
  /support e2e/g,
  // The seeded custom roles, named inside sentences such as "Change role to {role}?".
  /E2E (No support access|Scoped agent)/g,
  /_quackback|quackback-domain-verification=[0-9a-f]+/g,
  // Identity provider domains other specs make, on a domain only tests use.
  /[\w.-]+\.e2e-sso\.com/g,
  // Match a generated teammate address before the marker rule splits it
  // into a prefix such as "ticket-writer-" and an orphaned "@team.example".
  /\b[a-z0-9-]+-e2e-[a-z0-9-]+@team\.example\b/g,
  // People and clients other specs make, named after their test, with the one
  // trailing word a recorded name has been seen with ("e2e-lang-api-2-... settings").
  /\be2e-[a-z0-9-]+(?: settings)?/g,
]

/** Labels that must not wrap past two lines (tabs, menu items, table headers). */
const LABELS = '[role="tab"], [role="menuitem"], th, [role="columnheader"]'

export async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string
): Promise<void> {
  // Lists and counts fill in after the first paint.
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, {
    allow: [...allow, ...WORKSPACE_DATA, ...KEPT_AS_WRITTEN],
  })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect(lines, `${locale} ${where}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
}
