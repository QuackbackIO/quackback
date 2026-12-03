/**
 * The admin sweep (area LANG-SWEEP-ADMIN), Languages plan final end-to-end
 * step: every translated admin page, as each area opens it with no record
 * chosen, in all thirteen languages. Each page carries the teammate's `lang`
 * and `dir`, shows no English from the catalogue, no raw message ids, no
 * unfilled placeholders and (in a non-Latin script) no stray Latin words, never
 * scrolls sideways, and keeps its tabs, menu items and table headers within
 * two lines. In Arabic the rail sits on the right of every page.
 *
 * The list of pages is checked against the localized routes the server knows
 * (src/lib/shared/document-locale.ts), so a newly translated page with no
 * sweep entry fails LANG-SWEEP-ADMIN-0. Pages that need a record in the URL
 * (a role, a domain, an identity provider, a workflow, a provider) are
 * covered by their area specs.
 *
 * Text the workspace or other tests wrote (names, descriptions, attribute
 * keys) is data, not a leftover. The help center and the status page are
 * modules, so the sweep turns them on and runs in the isolated job.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import { RTL_LOCALES, catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { PROVIDER_NAMES, PROVIDER_TERMS } from '../../support/languages-admin-integrations'
import {
  KEPT_AS_WRITTEN,
  MADE_NAMES,
  WORKSPACE_DATA,
} from '../../support/languages-admin-workspace'
import {
  OTHER_LOCALES,
  adminLeftovers,
  adminPage,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

/** Every translated admin page reachable with no record in its URL. */
const SWEEP = [
  '/admin',
  '/admin/getting-started',
  '/admin/settings',
  '/admin/notifications',
  '/admin/search?q=86753090',
  '/admin/settings/notifications',
  '/admin/inbox',
  '/admin/feedback',
  '/admin/feedback/moderation',
  '/admin/roadmap',
  '/admin/changelog',
  '/admin/analytics',
  '/admin/users',
  '/admin/help-center',
  '/admin/status',
  '/admin/settings/ai/setup',
  '/admin/settings/ai/skills',
  '/admin/settings/ai/actions',
  '/admin/settings/workflows',
  '/admin/settings/general',
  '/admin/settings/domains',
  '/admin/settings/members',
  '/admin/settings/members/roles/new',
  '/admin/settings/security/authentication',
  '/admin/settings/security/sso/new',
  '/admin/settings/labs',
  '/admin/settings/boards',
  '/admin/settings/statuses',
  '/admin/settings/tags',
  '/admin/settings/help-center',
  '/admin/settings/widget',
  '/admin/settings/widget/install',
  '/admin/settings/channels',
  '/admin/settings/channels/email',
  '/admin/settings/channels/messenger',
  '/admin/settings/channels/github',
  '/admin/settings/portal',
  '/admin/settings/developers',
  '/admin/settings/developers/workspace-keys/new',
  '/admin/settings/imports',
  '/admin/settings/people',
  '/admin/settings/companies',
  '/admin/settings/conversation-data',
  '/admin/settings/integrations',
  '/admin/settings/changelog',
  '/admin/settings/email',
  '/admin/settings/office-hours',
  '/admin/settings/sla',
  '/admin/settings/macros',
  '/admin/settings/moderation',
  '/admin/settings/status',
  '/admin/settings/ticket-statuses',
  '/admin/settings/ticket-types',
] as const

/**
 * Localized routes the sweep leaves to an area spec: a full-page editor with
 * no rail (Customise, LANG-ADMIN-PORTAL-1), Plan & billing, which a workspace
 * shows only with plan billing switched on (LANG-ADMIN-WORKSPACE-6), and the
 * SSO list, which leads straight to its detail pages (LANG-ADMIN-WORKSPACE-3).
 */
const LEFT_TO_AREA_SPECS = new Set([
  // Quackback AI > Training: its sources and guidance are read by
  // LANG-ADMIN-AUTOMATION-1; its document, website and Q&A libraries are
  // main's own English, for the next translation step.
  '/admin/settings/ai/training',
  '/admin/settings/portal/customise',
  '/admin/settings/billing',
  '/admin/settings/billing/checkout',
  '/admin/settings/billing/limits',
  '/admin/settings/security/sso',
])

/** Brand, format and code words the admin keeps as written in every language. */
const KEPT = [
  // A sender as a mail program writes it ("Acme Support <support@acme.test>"),
  // then addresses, web addresses and host names whole, before a word below
  // cuts one up ("acme.localhost").
  /\b[A-Z][\w&.' -]{0,40} <[\w.+-]+@[\w-]+(?:\.[\w-]+)+>/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /https?:\/\/\S+/g,
  /\b[\w-]+(\.[\w-]+)+\b/g,
  /\b(JSON|CSV|ZIP|CDP|CRM|USD|EUR|GBP|AI|KB|MB|HTML|HMAC|SHA-256|RSS|Webhook|Webhooks|Messenger|Zapier|Make|n8n|VS Code|Cursor|Claude|ChatGPT|Windsurf|Bearer|POST|GET|HTTPS?|IMAP|DKIM|SPF|DMARC|MX|CSAT|SLA|BCP-47|en-US)\b/g,
  /\bqb_[0-9a-f]+\b|\bqb_\b/g,
  // Developer and GitHub terms the catalogues keep in Latin letters, the
  // example teammate in the widget's tab title hint, a font name, hex codes
  // and the CSV columns an import reads (the changelog subscriber import's
  // Email column among them).
  /\b(SDK|npm|Issues?|Alex|Inter|localhost)\b/g,
  // The status badge's hint names a README and its ?uptime=30d option as typed.
  /\bREADME\b|\?uptime=30d/g,
  /#[0-9a-f]{6}\b/gi,
  /(?<![\w-])(title|content|author_email|author_name|source_id|board|status|Email)(?![\w-])/g,
  // The kind of email as the activity log records it (VerifyAddressEmail).
  /\b(?:[A-Z][a-z]+){2,}Email\b/g,
  // The messenger's starting texts, stored as written until the workspace edits them.
  'Hi! 👋 How can we help you today?',
  "We're away right now. Leave a message and we'll get back to you by email.",
  // A language picker names each language in itself beside its name in the
  // teammate's language: "Englisch (English)".
  /[（(](English|Deutsch|Français|Español|Nederlands|Polski|Português \(Brasil\)|Português)[)）]/g,
]

/**
 * Role names, the built-in ones included, are the workspace's records and show
 * as written. They are matched only as a whole text (a role picker's label), so
 * a built-in name such as "Admin" cannot hide inside a translated sentence.
 */
async function roleNames(): Promise<string[]> {
  const rows = await supportDb()<{ name: string }[]>`SELECT name FROM roles`
  return rows.map((row) => row.name)
}

/** Text the workspace and the other suites wrote that these pages list. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql<{ text: string | null }[]>`
    SELECT name AS text FROM boards WHERE deleted_at IS NULL
    UNION ALL SELECT description FROM boards WHERE deleted_at IS NULL
    UNION ALL SELECT name FROM post_statuses
    UNION ALL SELECT name FROM ticket_statuses
    UNION ALL SELECT name FROM post_tags
    UNION ALL SELECT name FROM segments
    UNION ALL SELECT name FROM conversation_tags
    UNION ALL SELECT name FROM changelog_categories
    UNION ALL SELECT label FROM conversation_attribute_definitions
    UNION ALL SELECT description FROM conversation_attribute_definitions
    UNION ALL SELECT key FROM conversation_attribute_definitions
    UNION ALL SELECT label FROM user_attribute_definitions
    UNION ALL SELECT description FROM user_attribute_definitions
    UNION ALL SELECT key FROM user_attribute_definitions
    UNION ALL SELECT label FROM company_attribute_definitions
    UNION ALL SELECT description FROM company_attribute_definitions
    UNION ALL SELECT key FROM company_attribute_definitions`
  return [...new Set(rows.map((row) => row.text ?? '').filter((text) => text.trim()))]
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Labels that must not wrap past two lines (tabs, menu items, table headers). */
const LABELS = '[role="tab"], [role="menuitem"], th, [role="columnheader"]'

/** The static admin route ids the server reads in the teammate's language. */
function localizedAdminRoutes(): string[] {
  const file = fileURLToPath(new URL('../../../src/lib/shared/document-locale.ts', import.meta.url))
  const source = readFileSync(file, 'utf8')
  const block = source.slice(source.indexOf('LOCALIZED_ROUTE_IDS'), source.indexOf('])'))
  return [...block.matchAll(/'(\/admin[^']*)'/g)]
    .map(([, id]) => id!)
    .filter((id) => !id.includes('$'))
    .map((id) => id.replace(/_(?=\/|$)/g, '').replace(/\/$/, ''))
}

/**
 * Whether the server reads a route in the teammate's language: its id is
 * listed, a layout it renders under is listed (the server checks every
 * matched route), or it is a Quackback AI tab (AI_TABS).
 */
function isLocalizedRoute(id: string): boolean {
  const file = fileURLToPath(new URL('../../../src/lib/shared/document-locale.ts', import.meta.url))
  const source = readFileSync(file, 'utf8')
  const block = source.slice(source.indexOf('LOCALIZED_ROUTE_IDS'), source.indexOf('])'))
  const listed = new Set([...block.matchAll(/'(\/admin[^']*)'/g)].map(([, listedId]) => listedId!))
  const aiTabs = /const AI_TABS = '([^']+)'/.exec(source)?.[1]
  if (aiTabs && id.startsWith(aiTabs)) return true
  if (listed.has(id)) return true
  // The layouts above it ('/admin/status' for '/admin/status/monitors/' and
  // for its index '/admin/status/'), by their own ids, which never end in a
  // slash ('/admin/' is the Home page).
  const parts = id.replace(/\/$/, '').split('/')
  for (let end = id.endsWith('/') ? parts.length : parts.length - 1; end > 2; end--) {
    if (listed.has(parts.slice(0, end).join('/'))) return true
  }
  return false
}

/**
 * The route ids of the admin pages: every file under routes/admin that
 * renders a component, apart from a layout that only frames the pages under
 * it (it renders an Outlet) and paths that only redirect.
 */
function adminPageRoutes(): string[] {
  const root = fileURLToPath(new URL('../../../src/routes/admin', import.meta.url))
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(
    (name) => name.endsWith('.tsx') && !name.includes('__tests__')
  )
  return files.flatMap((name) => {
    const source = readFileSync(join(root, name), 'utf8')
    const id = /createFileRoute\('([^']+)'\)/.exec(source)?.[1]
    if (!id || !/\n {2}component: /.test(source) || source.includes('<Outlet')) return []
    return [id]
  })
}

async function sweepPage(
  page: Page,
  locale: string,
  path: string,
  allow: (string | RegExp)[]
): Promise<void> {
  await openAdminIn(page, path, locale)
  // Lists and counts fill in after the first paint.
  await page.waitForLoadState('networkidle')
  // Soft checks: one run reports every page's findings, not only the first.
  const found = await adminLeftovers(page, locale, { allow })
  expect.soft(found, `${locale} ${path}`).toEqual([])
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  )
  expect.soft(overflow, `${locale} ${path}: sideways scroll`).toBeLessThanOrEqual(0)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect.soft(lines, `${locale} ${path}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
  if (RTL_LOCALES.has(locale)) {
    // The rail sits on the reader's start side: the right.
    const rail = (await page.locator('[data-admin-rail]').first().boundingBox())!
    const width = page.viewportSize()!.width
    expect.soft(rail.x + rail.width / 2, `${locale} ${path}: rail side`).toBeGreaterThan(width / 2)
  }
}

test.describe('the admin sweep list', () => {
  test(
    'LANG-SWEEP-ADMIN-0 every localized admin route with no record in its URL is swept',
    { tag: '@core' },
    () => {
      const routes = localizedAdminRoutes()
      // The server's list was read at all (an unreadable file must not pass).
      expect(routes.length).toBeGreaterThan(30)
      const swept = new Set(SWEEP.map((path) => path.split('?')[0]))
      const missing = routes.filter((route) => !swept.has(route) && !LEFT_TO_AREA_SPECS.has(route))
      expect(missing).toEqual([])
    }
  )

  test(
    'LANG-SWEEP-ADMIN-2 no admin page is left untranslated: every admin route that renders a page is localized',
    { tag: '@core' },
    () => {
      const pages = adminPageRoutes()
      // The route files were read at all (an unreadable tree must not pass).
      expect(pages.length).toBeGreaterThan(50)
      expect(pages.filter((id) => !isLocalizedRoute(id))).toEqual([])
    }
  )
})

test.describe('the admin pages in the teammate language', { tag: '@isolated' }, () => {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
    await patchSettings({ feature_flags: { helpCenter: true, statusPage: true } })
  })
  test.afterEach(() => baseline.restore())

  for (const locale of ['en', ...OTHER_LOCALES] as const) {
    test(
      `LANG-SWEEP-ADMIN-1-${locale} every translated admin page reads in ${locale}`,
      { tag: locale === 'ar' ? '@core' : '@nightly' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(420_000)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const words = catalogue(locale)
        const written = await writtenTexts()
        const allow = [
          // The widget greeting's placeholder shows the {name} token the
          // widget fills in.
          words['admin.settings.widget.settingsPage.greetingPlaceholder']!.replace(
            '{token}',
            '{name}'
          ),
          workspace,
          mate.name,
          mate.email,
          // A text that is a written name, whole, before any pattern can cut
          // a word out of it ("a-board-with"); then product and protocol
          // names, before a written word can cut one up ("OpenID Connect");
          // then written names inside sentences.
          ...[...written, ...(await roleNames())].map(
            (text) => new RegExp(`^${escapeRegExp(text)}$`)
          ),
          ...KEPT_AS_WRITTEN,
          ...written,
          // Portuguese "Use" (as in "Use o código") starts a sentence split
          // around code, and reads the same as the English button.
          ...(locale === 'pt-br' ? ['Use'] : []),
          MADE_NAMES,
          PROVIDER_NAMES,
          ...PROVIDER_TERMS,
          ...WORKSPACE_DATA,
          ...KEPT,
        ]
        try {
          for (const path of SWEEP) {
            await test.step(path, async () => {
              await sweepPage(page, locale, path, allow)
              const name = path.replace(/^\/admin\/?/, '').replace(/[/?=]+/g, '-') || 'home'
              await snap(page, `sweep-${locale}-${name}`)
            })
          }
        } finally {
          await context.close()
        }
      }
    )
  }
})
