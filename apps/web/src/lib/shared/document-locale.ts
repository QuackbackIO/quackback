import { DEFAULT_LOCALE, isRtlLocale, isRtlForced, type SupportedLocale } from './i18n'

// The portal layout route. Every page rendered under it (`/`, `/hc`, `/roadmap`,
// `/settings`, ...) is wrapped in PortalIntlProvider, so it's localized.
const PORTAL_LAYOUT_ROUTE_ID = '/_portal'

// Standalone routes (outside the portal layout) that render translated content
// from their first paint: every admin page, and a few auth and utility pages.
// Everything NOT in this set and NOT under the portal layout renders
// hard-coded English: onboarding and the auth utility pages like
// /auth/two-factor and /admin/login.
const LOCALIZED_ROUTE_IDS = new Set([
  '/auth/recovery',
  '/auth/reset-password',
  '/widget',
  '/unsubscribe',
  // The rating page a closed conversation's email links to, in the language
  // its loader resolves the same way (chosen, browser, then main language).
  '/csat',
  // The admin shell's own pages: notifications, search and a teammate's
  // notification settings. Every admin page is listed here (the admin sweep's
  // LANG-SWEEP-ADMIN-2 keeps it so).
  '/admin/notifications',
  '/admin/search',
  '/admin/settings/notifications',
  // The inbox (conversations and tickets). Text people wrote, and the few
  // server words it cannot word by value (a snooze notice's time, an external
  // issue's provider, older notices with no structured event), stay as stored.
  '/admin/inbox',
  // Feedback (the list and the moderation queue), roadmap, changelog and
  // analytics. Board, status, tag, segment and roadmap names, and what people
  // wrote, stay as written.
  '/admin/feedback',
  '/admin/feedback/',
  '/admin/feedback/moderation',
  '/admin/roadmap',
  '/admin/changelog',
  '/admin/analytics',
  // People: users, leads, companies, segments and invitations. People's and
  // companies' names, segment and tag names and attribute keys stay as written.
  '/admin/users',
  // The help center (articles, collections, the article editor) and the
  // status page admin. Article, collection, service and incident names, and
  // what people wrote, stay as written.
  '/admin/help-center',
  '/admin/help-center/',
  '/admin/help-center/articles/$articleId',
  '/admin/status',
  // The workspace settings: General, Languages, Domains, Members & Teams with roles,
  // Plan & billing, and Access & Security with single sign-on. Role, team and
  // workspace names, domains and what people wrote stay as written.
  '/admin/settings/general',
  '/admin/settings/languages',
  '/admin/settings/domains',
  '/admin/settings/domains_/$domain',
  '/admin/settings/members',
  '/admin/settings/members_/roles/$roleId',
  '/admin/settings/members_/roles/new',
  '/admin/settings/billing',
  '/admin/settings/billing_/checkout',
  '/admin/settings/billing_/limits',
  '/admin/settings/security/authentication',
  '/admin/settings/security/sso_/$providerId',
  '/admin/settings/security/sso_/new',
  '/admin/settings/labs',
  // The feedback settings: boards with their access, moderation and data,
  // statuses and tags. Board, status, tag and segment names stay as written.
  '/admin/settings/boards/',
  '/admin/settings/boards/$slug',
  '/admin/settings/statuses',
  '/admin/settings/tags',
  // The help center settings: homepage, header links, redirects, indexing,
  // languages and automatic translation. Link labels, paths and article and
  // collection names stay as written.
  '/admin/settings/help-center',
  // The widget settings and its install page. The launcher label, greeting,
  // card titles and board names stay as written; the install snippet and the
  // agent prompt are code and stay as they are.
  '/admin/settings/widget/',
  '/admin/settings/widget/install',
  // The support channels: the hub, the email channel with its sending
  // addresses and domains, the messenger and GitHub. Addresses, domains, DNS
  // values, repository names and what the workspace wrote stay as written.
  '/admin/settings/channels',
  '/admin/settings/channels_/email',
  '/admin/settings/channels_/messenger',
  '/admin/settings/channels_/github',
  // Settings > Portal (design summary and custom domains) and the Customise
  // editor. The portal preview shows the portal in its own language; the
  // workspace's names, tab labels, welcome message and links stay as written.
  '/admin/settings/portal',
  '/admin/settings_/portal/customise',
  // The Developers page (API keys, webhooks, the MCP server) and the new
  // workspace key page. Key names, webhook addresses, event ids, header names
  // and the code samples stay as written.
  '/admin/settings/developers',
  '/admin/settings/developers_/workspace-keys/new',
  // Data > Imports & exports and the data field pages (user, company and
  // conversation attributes, conversation tags). Attribute keys and labels,
  // tag, board, file and column names and what the workspace wrote stay as
  // written.
  '/admin/settings/imports',
  '/admin/settings/people',
  '/admin/settings/companies',
  '/admin/settings/conversation-data',
  // The integrations list and each provider's page with its setup steps,
  // settings panel and connection form. Provider names, the provider's own
  // screen and field names, channel, project and board names and URLs stay
  // as written.
  '/admin/settings/integrations/',
  '/admin/settings/integrations/$type',
  // Home (the counts, rows and Actions menu) and Settings > Changelog.
  // Titles, names, board and status names, label and segment names and what
  // people wrote stay as written.
  '/admin/',
  '/admin/settings/changelog',
  // Settings > Email (which emails the workspace sends and the addresses they
  // come from), Office hours and SLA. Addresses, domains, policy and holiday
  // names, workflow names and timezone ids stay as written.
  '/admin/settings/email',
  '/admin/settings/office-hours',
  '/admin/settings/sla',
  // Settings > Macros, Moderation and Status. Macro, team, tag, attribute and
  // segment names, macro bodies and their {variables}, and the status page's
  // own description stay as written.
  '/admin/settings/macros',
  '/admin/settings/moderation',
  '/admin/settings/status',
  // Settings > Ticket statuses and Ticket types, the Launch plan page and the
  // settings index (the settings menu on a phone). Status, stage, type and
  // field names stay as written.
  '/admin/settings/ticket-statuses',
  '/admin/settings/ticket-types',
  '/admin/getting-started',
  '/admin/settings/',
  // The AI & Automation pages under settings (with every Quackback AI tab,
  // AI_TABS below). The settings layout and the other settings pages stay English.
  '/admin/settings/workflows',
  '/admin/settings_/workflows/$workflowId',
])

/** The Quackback AI tabs and the pages under them: localized, like Workflows. */
const AI_TABS = '/admin/settings/ai_/'

/**
 * The locale the SSR document's `<html lang>`/`dir` should advertise, decided
 * from the matched route IDs rather than the pathname: the path can't tell a
 * localized portal page (`/hc`) from an English standalone one (`/help`), or a
 * localized `/auth/login` from an English `/auth/two-factor`. Mislabeling an
 * English page (e.g. `lang="ar" dir="rtl"`) is worse than the gap it fixes, so
 * only known-localized routes get the resolved locale; everything else stays on
 * the default.
 */
export function documentLocale(
  routeIds: readonly string[],
  resolved: SupportedLocale
): SupportedLocale {
  const localized =
    routeIds.includes(PORTAL_LAYOUT_ROUTE_ID) ||
    routeIds.some((id) => LOCALIZED_ROUTE_IDS.has(id) || id.startsWith(AI_TABS))
  return localized ? resolved : DEFAULT_LOCALE
}

/**
 * The `<html lang>`/`dir` attributes for a locale. `lang` is a canonical BCP-47
 * tag — our locale ids are lowercase (e.g. `zh-cn`), so the region subtag is
 * upper-cased (`zh-CN`, `pt-BR`). `dir` honors the `?rtl=1` debug override.
 * Shared by the root document (SSR) and the widget so both format identically.
 */
export function htmlLangDir(locale: SupportedLocale): { lang: string; dir: 'ltr' | 'rtl' } {
  const [language, region] = locale.split('-')
  return {
    lang: region ? `${language}-${region.toUpperCase()}` : language,
    dir: isRtlForced() || isRtlLocale(locale) ? 'rtl' : 'ltr',
  }
}
