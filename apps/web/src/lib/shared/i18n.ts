import type { IntlShape } from 'react-intl'

export const DEFAULT_LOCALE = 'en' as const

export const SUPPORTED_LOCALES = [
  'en',
  'de',
  'fr',
  'es',
  'ar',
  'ru',
  'pt-br',
  'zh-cn',
  'zh-tw',
  'nl',
  'pl',
  'th',
  'uk',
  'it',
  'pt-pt',
  'sv',
  'da',
  'nb',
  'fi',
  'tr',
  'id',
  'ro',
  'hu',
  'ja',
  'ko',
  'vi',
  'he',
  'fa',
  'ur',
  'hi',
  'bn',
  'ms',
  'fil',
  'cs',
  'sk',
  'el',
  'bg',
  'hr',
  'sr',
  'bs',
  'sl',
  'lt',
  'lv',
  'et',
  'ca',
  'sw',
  'mn',
  'uz',
] as const

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number]

const RTL_LOCALES = new Set(['ar', 'he', 'fa', 'ur'])

/**
 * Tags that name a product language by another code: a bare language whose
 * catalogue is regional, or an old or alternative code (for example `iw`
 * for Hebrew). Matched against the whole tag, then its base language.
 */
const LOCALE_ALIASES: Readonly<Record<string, SupportedLocale>> = {
  // A bare "pt" and the Portuguese regions without a catalogue of their own
  // read Brazilian Portuguese rather than falling back to English; "pt-PT"
  // has its own catalogue.
  pt: 'pt-br',
  // An older code for Hebrew.
  iw: 'he',
  // Tagalog, the language Filipino is based on; browsers may send either.
  tl: 'fil',
  no: 'nb',
  in: 'id',
}

function ownValue<T>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined {
  return key !== undefined && Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined
}

/**
 * Normalizes a locale string to a supported locale, stripping region subtags
 * and lowercasing. Returns null if the locale is not supported.
 */
export function normalizeLocale(locale: string): SupportedLocale | null {
  if (!locale) return null

  const lower = locale.toLowerCase()

  // Try exact match first
  if ((SUPPORTED_LOCALES as readonly string[]).includes(lower)) {
    return lower as SupportedLocale
  }

  // Strip region subtag (e.g. "fr-FR" -> "fr"), but only accept 2-letter base codes
  const parts = lower.split('-')

  // Chinese is script-sensitive: Simplified (zh-cn) and Traditional (zh-tw) are
  // separate catalogs, so the generic "strip to base" rule below would wrongly
  // collapse them to a non-existent "zh". Infer the script from CLDR's
  // likely-subtags data via Intl.Locale.maximize(): an explicit "Hant" script
  // or a Traditional region (TW/HK/MO, etc.) yields "Hant" → zh-tw; everything
  // else under "zh" (bare zh, Hans, CN, SG) maximizes to "Hans" → zh-cn.
  if (parts[0] === 'zh') {
    try {
      return new Intl.Locale(lower).maximize().script === 'Hant' ? 'zh-tw' : 'zh-cn'
    } catch {
      // Irregular tag Intl can't parse (e.g. "zh-min-nan") → Simplified default.
      return 'zh-cn'
    }
  }

  // Another code for a language the product has: an exact tag first, then
  // its base language.
  const alias = ownValue(LOCALE_ALIASES, lower) ?? ownValue(LOCALE_ALIASES, parts[0])
  if (alias) return alias

  if (parts.length >= 2) {
    const base = parts[0]
    // Only treat as a locale if the base is a 2–3 letter code
    if (base.length >= 2 && base.length <= 3 && /^[a-z]+$/.test(base)) {
      if ((SUPPORTED_LOCALES as readonly string[]).includes(base)) {
        return base as SupportedLocale
      }
    }
  }

  return null
}

/**
 * Parses an Accept-Language header and returns the best matching supported
 * locale. An explicit locale override takes precedence when supported.
 * Falls back to DEFAULT_LOCALE if nothing matches.
 */
export function resolveLocale(
  acceptLanguage: string | null | undefined,
  explicitLocale?: string
): SupportedLocale {
  // Explicit locale wins if it's supported
  if (explicitLocale) {
    const normalized = normalizeLocale(explicitLocale)
    if (normalized !== null) return normalized
  }

  return matchAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE
}

/**
 * The first language in an Accept-Language header that the product has, or
 * null when it has none of them.
 */
export function matchAcceptLanguage(
  acceptLanguage: string | null | undefined
): SupportedLocale | null {
  if (!acceptLanguage) return null
  const entries = acceptLanguage
    .split(',')
    .map((entry) => {
      const [tag, qPart] = entry.trim().split(';')
      const q = qPart ? parseFloat(qPart.replace('q=', '').trim()) : 1.0
      return { tag: tag.trim(), q: isNaN(q) ? 1.0 : q }
    })
    // q=0 means "not acceptable" (RFC 7231), so drop those entries entirely.
    .filter((entry) => entry.q > 0)
    .sort((a, b) => b.q - a.q)
  for (const { tag } of entries) {
    const normalized = normalizeLocale(tag)
    if (normalized !== null) return normalized
  }
  return null
}

/**
 * The language of a page for one person: the first step that names one of the
 * product's languages wins, and a step with no value or with a language the
 * product does not have falls through to the next.
 *
 * 1. `chosen`: the language the person chose in Preferences
 * 2. `hostLocale`: the host page's widget `locale` (widget only)
 * 3. `acceptLanguage`: the browser language of the request
 * 4. `mainLanguage`, then English
 *
 * The main language is only a default: it never comes before a language the
 * person chose or their browser's. Emails have their own, shorter order
 * (`emailLocaleOf` in lib/server/email/email-locale.ts).
 */
export function resolvePersonLocale(input: {
  hostLocale?: string | null
  chosen?: string | null
  acceptLanguage?: string | null
  mainLanguage?: string | null
}): SupportedLocale {
  for (const candidate of [input.chosen, input.hostLocale]) {
    const locale = candidate ? normalizeLocale(candidate) : null
    if (locale) return locale
  }
  return (
    matchAcceptLanguage(input.acceptLanguage) ??
    (input.mainLanguage ? normalizeLocale(input.mainLanguage) : null) ??
    DEFAULT_LOCALE
  )
}

/**
 * Returns true if the given locale is written right-to-left.
 */
export function isRtlLocale(locale: string): boolean {
  return RTL_LOCALES.has(locale.toLowerCase())
}

/**
 * `lang` and `dir` for help center text in `contentLocale` (a title, a
 * description, a collection's name or a whole article body), or nothing when
 * its language is not known. Text whose language is known reads in that
 * language's direction, even when it matches the page's: an Arabic title that
 * opens with a Latin word ("API") still reads right to left, and an English
 * title on an Arabic page keeps its end mark at its end. The visitor pages'
 * own-direction rule (globals.css) skips such text, and its lines keep the
 * page's alignment. A body lays out tables, lists and blocks too: an English
 * table on an Arabic page keeps its first column on the left, and its lines
 * and list items start on the left with their bullets beside them. Such text
 * takes no `written`, which would read it by its first letter instead.
 */
export function contentLangProps(contentLocale: string | undefined): {
  lang?: string
  dir?: 'ltr' | 'rtl'
} {
  if (!contentLocale) return {}
  const [language, region] = contentLocale.split('-')
  return {
    lang: region ? `${language}-${region.toUpperCase()}` : language,
    dir: isRtlLocale(contentLocale) ? 'rtl' : 'ltr',
  }
}

/**
 * Returns true if the `?rtl=1` debug query param is set.
 * Safe to call during SSR (returns false when `window` is unavailable).
 * Result is computed once and cached for the lifetime of the page.
 */
export const isRtlForced = (() => {
  let cached: boolean | undefined
  return (): boolean => {
    if (cached !== undefined) return cached
    cached =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('rtl') === '1'
    return cached
  }
})()

async function importMessages(locale: SupportedLocale) {
  const messages = await import(`../../locales/${locale}.json`)
  return messages.default as Record<string, string>
}

const messageCache = new Map<SupportedLocale, Promise<Record<string, string>>>()

/**
 * Dynamically imports the message catalog for the given locale.
 * Falls back to English on error (e.g. locale file doesn't exist yet).
 * Results are cached per locale for the lifetime of the page.
 */
export function loadMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  const cached = messageCache.get(locale)
  if (cached) return cached

  const promise = (async () => {
    try {
      return await importMessages(locale)
    } catch {
      // Locale catalog missing/unparseable — degrade to English rather than crash.
      const fallback = await import('../../locales/en.json')
      return fallback.default as Record<string, string>
    }
  })()

  messageCache.set(locale, promise)
  return promise
}

/**
 * Key prefixes only the file viewer renders. The viewer is a lazy chunk that
 * opens on a click, so no page seeds these strings into its document; the
 * viewer loads them as it opens (see `ViewerMessages`).
 */
export const VIEWER_MESSAGE_PREFIXES = [
  'files.viewer.',
  'files.find.',
  'files.archive.',
  'files.sheet.',
  'files.pdf.',
] as const

export function isViewerMessage(key: string): boolean {
  return VIEWER_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * Copilot and search strings. Their chunks (the Home chat and the search
 * dialog) load them as they open (see `AskMessages`); only the sidebar Search
 * row renders on every page, so its strings stay in the seed.
 */
export function isAskMessage(key: string): boolean {
  return key.startsWith('ask.') && !key.startsWith('ask.search.')
}

/**
 * Key prefix for the standalone /unsubscribe page. That page seeds only these
 * (see {@link loadUnsubscribeMessages}), and no other surface renders them, so
 * the portal slice leaves them out by prefix and the admin catalog drops them
 * (see {@link adminSeedMessages}).
 */
export const UNSUBSCRIBE_MESSAGE_PREFIX = 'unsubscribe.'

export function isUnsubscribeMessage(key: string): boolean {
  return key.startsWith(UNSUBSCRIBE_MESSAGE_PREFIX)
}

/**
 * Key prefixes only the setup wizard renders. The wizard seeds its own slice
 * ({@link loadOnboardingMessages}), so the admin catalog leaves these out
 * rather than carrying them in every admin page.
 */
export const SETUP_WIZARD_MESSAGE_PREFIXES = [
  'onboarding.account.',
  'onboarding.workspace.',
  'onboarding.goals.',
  'onboarding.error.',
  'onboarding.ready.',
  'onboarding.noAccess.',
  'onboarding.steps.',
  'onboarding.signOut',
] as const

export function isSetupWizardMessage(key: string): boolean {
  return SETUP_WIZARD_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * Strings only one area of the app shows. Like the viewer's, pages leave them
 * out of the catalog they seed. An area its routes render on the server loads
 * its strings in the route loader (portal settings, the help center and the
 * status page, the admin notification preferences); one that opens on a click
 * loads them as it opens (the two-factor sign-in steps, the notification
 * lists) or, for the not-found and error pages, as they show. The private portal's gate loads the whole
 * catalog itself, so its strings need no seed at all.
 * See `AreaMessages`.
 *
 * A key belongs to the first area whose prefix it has, so the notification
 * preferences, which admin renders too, are their own area within settings.
 */
export const AREA_MESSAGE_PREFIXES = {
  notificationPreferences: ['portal.settings.notifications.'],
  // A teammate's own API keys page (/settings/api-keys).
  personalApiKeys: ['portal.settings.apiKeys.'],
  settings: ['portal.settings.'],
  helpCenter: ['portal.hc.'],
  // Settings > Languages.
  // Ahead of the admin settings areas, so its keys stay its own.
  languageSettings: ['admin.settings.language.'],
  // The admin areas. Each admin route seeds its area's strings in its loader
  // (see `seedAdminAreas`); the shell (rail, menus, search, notifications,
  // shared dialogs) has no area and rides the admin layout's seed. Keys are
  // `admin.<area>.<component>.<name>`.
  adminInbox: ['admin.inbox.'],
  // The plan limits strip over every admin page and its sidebar line. Only a
  // workspace on plan billing shows them, so the admin layout seeds them only
  // then (see `routes/admin.tsx`).
  adminPlanLimits: ['admin.planLimits.'],
  adminProduct: ['admin.feedback.', 'admin.roadmap.', 'admin.changelog.', 'admin.analytics.'],
  adminPeople: ['admin.people.'],
  // An incident's linked conversations, shown both in the inbox sidebar and on
  // the incident page. Ahead of the help center area, so its keys stay its own.
  adminStatusLinks: [
    'admin.status.links.',
    'admin.status.incidents.isDown',
    'admin.status.incidents.wasDown',
    'admin.status.incidents.notPosted',
  ],
  adminHelpCenter: ['admin.helpCenter.', 'admin.status.'],
  // The workflow builder's own strings, ahead of the automation area so the
  // AI and workflows list pages leave them out.
  adminWorkflowBuilder: ['admin.automation.builder.'],
  adminAutomation: ['admin.automation.'],
  // The team dialogs (Add people, Change role) and the preset role names. The
  // People page opens the dialogs too, so they are an area of their own, ahead
  // of the workspace settings that hold the rest of their prefix.
  adminTeamDialogs: [
    'admin.settings.workspace.addPeople.',
    'admin.settings.workspace.addPeopleDialog.',
    'admin.settings.workspace.changeRoleDialog.',
    'admin.settings.workspace.roleSelect.',
    'admin.settings.workspace.roleOutcome.',
  ],
  // The Test sign-in result's steps and stop reasons, ahead of the workspace
  // settings: only the Access & Security pages show them.
  adminSsoTest: ['admin.settings.workspace.ssoTestWords.'],
  adminWorkspaceSettings: ['admin.settings.workspace.'],
  // Domains, custom domains and the DNS record table: the Domains pages and
  // every settings page that shows a custom domain or a record to publish.
  adminDomainSettings: ['admin.settings.domains.'],
  // The New board dialog, which Home's and the Launch plan's board task open
  // too (`loadLaunchMessages` adds it to their strings). Ahead of the channel
  // settings that hold the rest of its prefix.
  adminCreateBoard: ['admin.settings.channels.createBoard.'],
  // The widget settings and its install page.
  adminWidgetSettings: ['admin.settings.widget.'],
  // Settings > Changelog: visibility, labels, emails and the subscriber import.
  adminChangelogSettings: ['admin.settings.changelogSettings.'],
  // Settings > Office hours and SLA: the weekly windows, holidays and the SLA
  // policies with their editor.
  adminSupportHours: ['admin.settings.officeHours.', 'admin.settings.sla.'],
  // Settings > Macros: the list and the macro editor with its actions.
  adminMacroSettings: ['admin.settings.macros.'],
  // Settings > Moderation.
  adminModerationSettings: ['admin.settings.moderation.'],
  // Settings > Status: the status page's description, visibility, emails and
  // the incident history reset.
  adminStatusSettings: ['admin.settings.statusPage.'],
  // Settings > Ticket statuses and Ticket types: the status list and its
  // dialog, the customer stage labels, the type list and the type and field
  // editors.
  adminTicketSettings: ['admin.settings.tickets.'],
  // Settings > Portal and its Customise editor.
  adminPortalSettings: ['admin.settings.portal.'],
  // The support channel pages (Channels, Email, Messenger, GitHub). The
  // sending addresses and domains they show are domain settings.
  adminChannelPages: ['admin.settings.channelPages.'],
  adminChannelSettings: ['admin.settings.channels.'],
  // The Developers page: API keys, webhooks and the MCP server.
  adminDeveloperSettings: ['admin.settings.developers.'],
  // Data > Imports & exports.
  adminImportSettings: ['admin.settings.imports.'],
  // The data field pages: user, company and conversation attributes and the
  // conversation tags.
  adminDataFieldSettings: ['admin.settings.dataFields.'],
  // What uses a field, in the dialog that archives one from the data field or
  // the ticket type page.
  adminFieldArchive: ['admin.settings.fieldArchive.'],
  // An integration's connect and disconnect buttons, which the GitHub channel
  // page shows too. Ahead of the integration settings that hold the rest of
  // their prefix.
  adminIntegrationConnect: ['admin.settings.integrations.oauthConnectionActions.'],
  adminIntegrationSettings: ['admin.settings.integrations.'],
  adminIntegrationCatalog: ['admin.integrationCatalog.'],
  // A provider's own settings page: its setup copy, settings panel and
  // connection form.
  adminIntegrationProviders: ['admin.integrationProviders.'],
  twoFactor: ['portal.auth.twoFactor.'],
  notificationText: ['portal.notifications.text.'],
  accessGate: ['portal.accessGate.'],
  errorPage: ['common.errorPage.'],
  // The /device page where a person approves a headless client's sign-in code.
  deviceSignIn: ['oauthDevice.'],
  // The /csat page a rating link in an email opens.
  ratingPage: ['ratingPage.'],
  // The public status page's own strings. The status labels it shares with
  // the admin status pages (componentStatus, hero, impact, lifecycle) stay
  // in the seed.
  statusPage: [
    'portal.status.title',
    'portal.status.description',
    'portal.status.rssFeed',
    'portal.status.subscribe',
    'portal.status.unsubscribe.',
    'portal.status.incidentCard.',
    'portal.status.incidentDetail.',
    'portal.status.uptime.',
    'portal.status.responseTime.',
    'portal.status.section.',
    'portal.status.history.',
    'portal.status.noRecentIncidents',
    'portal.status.notFound.',
    'portal.status.signInRequired.',
  ],
} as const satisfies Record<string, readonly string[]>

export type MessageArea = keyof typeof AREA_MESSAGE_PREFIXES

const MESSAGE_AREAS = Object.entries(AREA_MESSAGE_PREFIXES) as [MessageArea, readonly string[]][]

/** The area a message belongs to, or null for one every page seeds. */
export function messageArea(key: string): MessageArea | null {
  for (const [area, prefixes] of MESSAGE_AREAS) {
    if (prefixes.some((prefix) => key.startsWith(prefix))) return area
  }
  return null
}

/** Strings no shared page seeds: each belongs to one lazy chunk, one page or one area. */
function isPageScopedMessage(key: string): boolean {
  return (
    isViewerMessage(key) ||
    isUnsubscribeMessage(key) ||
    isSetupWizardMessage(key) ||
    messageArea(key) !== null
  )
}

/**
 * A catalog without the strings one page, lazy chunk or area seeds for itself,
 * for seeding a page.
 */
export function withoutPageScopedMessages(all: Record<string, string>): Record<string, string> {
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (!isPageScopedMessage(key)) subset[key] = value
  }
  return subset
}

/**
 * The /unsubscribe page's strings in a locale, which is all that page renders.
 * None in English, which renders from the code (see {@link loadAdminMessages}).
 */
export async function loadUnsubscribeMessages(
  locale: SupportedLocale
): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isUnsubscribeMessage(key)) subset[key] = value
  }
  return subset
}

/** The Copilot and search strings in a locale. */
export async function loadAskMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isAskMessage(key)) subset[key] = value
  }
  return subset
}

/** The strings of one or more areas in a locale. */
export async function loadAreaMessages(
  locale: SupportedLocale,
  ...areas: MessageArea[]
): Promise<Record<string, string>> {
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    const area = messageArea(key)
    if (area !== null && areas.includes(area)) subset[key] = value
  }
  return subset
}

/**
 * An area's strings for a route loader to seed: none in English, which
 * `AreaMessages` renders from the code. (Admin's notification preferences read
 * the English on purpose, to keep that page English, so they call
 * {@link loadAreaMessages}.)
 */
export async function seedAreaMessages(
  locale: SupportedLocale,
  area: MessageArea
): Promise<Record<string, string>> {
  return locale === DEFAULT_LOCALE ? {} : loadAreaMessages(locale, area)
}

/**
 * What an admin route's loader returns for its areas, spread into its data:
 * the areas' strings in the admin's language (the route context's
 * `personLocale`) as `areaMessages`, which the admin layout hands to
 * everything the route renders (`AdminAreaMessages`). Nothing in English,
 * which renders from the code, so an English page's data is unchanged.
 */
export async function seedAdminAreas(
  locale: SupportedLocale | undefined,
  ...areas: MessageArea[]
): Promise<{ areaMessages?: Record<string, string> }> {
  if (!locale || locale === DEFAULT_LOCALE) return {}
  return { areaMessages: await loadAreaMessages(locale, ...areas) }
}

/**
 * Import the viewer's locale directly. The page cache can hold an English
 * fallback after an outage. Let the next preview try the real catalog again.
 */
export async function loadViewerMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  const all = await importMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isViewerMessage(key)) subset[key] = value
  }
  return subset
}

/**
 * Key prefixes only the product tour's overlay renders. The tour opens on a
 * click, so admin pages leave these out of the catalog they seed and the tour
 * loads them as it starts (see `ProductTourProvider`). The tour's entry points
 * (`onboarding.tour.replay`, `.offer`, `.notNow`) stay seeded.
 */
export const TOUR_MESSAGE_PREFIXES = [
  'onboarding.tour.stop.',
  'onboarding.tour.end.',
  'onboarding.tour.count',
  'onboarding.tour.skipTour',
  'onboarding.tour.back',
  'onboarding.tour.next',
  'onboarding.tour.finish',
] as const

export function isTourMessage(key: string): boolean {
  return TOUR_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/** The product tour overlay's strings in a locale. */
export async function loadTourMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isTourMessage(key)) subset[key] = value
  }
  return subset
}

/**
 * Strings only the invite-the-team sheet renders. The sheet is a lazy chunk
 * opened on a click, so admin pages leave these out of the catalog they seed
 * and the sheet loads them as it opens (see `SheetMessages`).
 */
const SHEET_MESSAGE_PREFIXES = ['onboarding.live.'] as const

export function isSheetMessage(key: string): boolean {
  return SHEET_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/** The setup sheets' strings in a locale. */
export async function loadSheetMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isSheetMessage(key)) subset[key] = value
  }
  return subset
}

/**
 * Strings only Home and the Launch plan page render: the plan and its steps,
 * the next step and first win cards, the greeting, Home's counts. Those two
 * routes load them as they load (see `LaunchMessages`), so every other admin
 * page leaves them out of its seed. The sidebar dock and the tour's end card,
 * on every page, keep the few they render.
 */
const LAUNCH_MESSAGE_PREFIXES = [
  'onboarding.task.',
  'onboarding.win.',
  'onboarding.home.',
  'onboarding.path.',
  'onboarding.launch.',
  'onboarding.tabs.',
  'onboarding.branding.',
  'admin.overview.',
] as const
const SEEDED_LAUNCH_MESSAGES: ReadonlySet<string> = new Set([
  'onboarding.launch.name',
  'onboarding.launch.done',
  'onboarding.launch.error',
  'onboarding.tabs.dockCount',
])

export function isLaunchMessage(key: string): boolean {
  return (
    LAUNCH_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix)) &&
    !SEEDED_LAUNCH_MESSAGES.has(key)
  )
}

/**
 * Home's and the Launch plan page's strings in a locale, with the New board
 * dialog their board task opens. None in English, which
 * these admin pages render from the code (see {@link loadAdminMessages}).
 */
export async function loadLaunchMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    // The board task opens the New board dialog, so its area rides along.
    if (isLaunchMessage(key) || messageArea(key) === 'adminCreateBoard') subset[key] = value
  }
  return subset
}

/**
 * Key prefixes formatted on the server and never rendered by a page: email copy,
 * and the page a hostname that is not serving answers with
 * (`lib/server/workspaces/unavailable-page.ts`). No page seeds them.
 */
export const SERVER_ONLY_MESSAGE_PREFIXES = ['email.', 'workspaceUnavailable.'] as const

export function isServerOnlyMessage(key: string): boolean {
  return SERVER_ONLY_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/**
 * The catalog an admin page seeds: everything but the strings that load with
 * a lazy surface (the file viewer, the product tour, Copilot and search, the
 * setup sheets) or with their own page (Home and the Launch plan, the wizard,
 * the unsubscribe and Try Messenger pages), each area's strings (they load where
 * they show, see {@link AREA_MESSAGE_PREFIXES}), and server-only copy (see
 * {@link SERVER_ONLY_MESSAGE_PREFIXES}).
 */
export function adminSeedMessages(all: Record<string, string>): Record<string, string> {
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isViewerMessage(key) || isTourMessage(key) || isAskMessage(key)) continue
    if (isSheetMessage(key) || isLaunchMessage(key)) continue
    if (isServerOnlyMessage(key) || isUnsubscribeMessage(key)) continue
    if (isSetupWizardMessage(key) || messageArea(key) !== null) continue
    subset[key] = value
  }
  return subset
}

/**
 * The catalog an admin page seeds in a locale. None in English: every message's
 * English in code is its en.json English, word for word (the default-messages
 * guard in `locales/__tests__`), so an English admin page renders from the code
 * instead of carrying the catalog in every document.
 */
export async function loadAdminMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  return adminSeedMessages(await loadMessages(locale))
}

/**
 * Key prefixes the widget surface renders (widget views plus the shared
 * Ask-AI / ui / common / files strings they embed, and the status impact
 * labels the Home's status banner shares with the status page). Everything
 * else in the catalog is portal/admin copy the iframe never shows.
 */
const WIDGET_MESSAGE_PREFIXES = [
  'widget.',
  'helpAskAi.',
  'ui.',
  'common.',
  'files.',
  'portal.status.impact.',
]

/**
 * The widget's slice of the message catalog. Loaded in the widget layout
 * loader (server-side) and serialized into loader data so the iframe's first
 * client render is already translated — the widget route is `ssr:
 * 'data-only'`, so without this seed the IntlProvider mounts empty, flashes
 * English defaults, and pays a post-mount catalog-chunk fetch. Filtering
 * keeps the serialized payload to the ~200 keys the widget can actually show.
 * None in English, which renders from the code (see {@link loadAdminMessages}).
 */
export async function loadWidgetMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isPageScopedMessage(key)) continue
    if (WIDGET_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) subset[key] = value
  }
  return subset
}

/**
 * Key prefixes the onboarding wizard renders. Ids authored under
 * `routes/onboarding` and `components/onboarding` live under `onboarding.`;
 * `portal.auth.` joins them because the account step renders the shared
 * sign-in form rather than a second copy of it, and those strings are
 * already translated. A unit test (onboarding-message-coverage.test.ts)
 * re-derives the ids from source and fails if one falls outside this list,
 * so a new key can't silently render its English fallback.
 */
const ONBOARDING_MESSAGE_PREFIXES = [
  'onboarding.',
  'portal.auth.',
  // The error notices' words, which the wizard's failed calls show.
  'admin.shell.errorNotice.',
] as const

/** The prefix allowlist as a plain string[], for tests and iteration. */
export const ONBOARDING_MESSAGE_PREFIX_LIST: readonly string[] = ONBOARDING_MESSAGE_PREFIXES

/**
 * The onboarding wizard's slice of the message catalog, loaded in the
 * `/onboarding` layout loader. Mirrors {@link loadPortalMessages} and
 * {@link loadWidgetMessages}: the wizard renders only `onboarding.` ids, so
 * seeding the whole (portal + admin + widget) catalog would add ~80KB to the
 * SSR document of the first screen a new workspace ever sees. Slicing keeps
 * that at the handful of keys the wizard can actually show, and the moment
 * translated onboarding copy lands in the catalogs it is picked up here with no
 * further change. None in English, which renders from the code (see
 * {@link loadAdminMessages}).
 */
export async function loadOnboardingMessages(
  locale: SupportedLocale
): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (ONBOARDING_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) subset[key] = value
  }
  return subset
}

/**
 * Key prefixes the portal surfaces render. Derived from the transitive import
 * closure of the `_portal` route tree plus the standalone `/auth/*` pages and
 * the portal access gate — every react-intl id reachable from those pages
 * lives under one of these prefixes:
 *
 * - `portal.` — the bulk of portal/feedback/roadmap/tickets/help-center copy;
 * - `widget.` — the shared conversation-thread components (messenger/CSAT/
 *   assistant strings) reused on the portal support & ticket pages;
 * - `helpAskAi.` — the help-center Ask-AI search surface under `_portal/hc`;
 * - `ui.` — shared UI primitives (e.g. combobox) embedded in portal forms;
 * - `common.` — cross-surface strings (e.g. common.cancel) used on auth pages;
 * - `files.` — the shared file viewer/card/composer-tray components (gallery
 *   viewer, attachment cards) reused on the portal support & ticket pages;
 * - `oauthDevice.` — CLI approval from personal API key settings. The dialog
 *   loads this area when it opens. The portal layout leaves it out.
 *
 * Everything else in the catalog is admin/inbox copy the portal never renders.
 * A unit test (portal-message-coverage.test.ts) statically re-derives the ids
 * referenced by the portal source and fails CI if any fall outside this list,
 * so a future key can't silently render its English fallback in production.
 */
const PORTAL_MESSAGE_PREFIXES = [
  'portal.',
  'widget.',
  'helpAskAi.',
  'ui.',
  'common.',
  'files.',
  ...AREA_MESSAGE_PREFIXES.deviceSignIn,
] as const

/** The prefix allowlist as a plain string[], for tests and iteration. */
export const PORTAL_MESSAGE_PREFIX_LIST: readonly string[] = PORTAL_MESSAGE_PREFIXES

/**
 * The portal's slice of the message catalog. Loaded in the portal layout loader
 * (server-side) and serialized into loader data so the portal's first render is
 * already translated during SSR. Mirrors {@link loadWidgetMessages}: filtering
 * to the portal prefixes keeps the serialized payload to the strings the portal
 * can actually show, instead of the whole (admin-inclusive) catalog — a large
 * chunk of the portal SSR HTML. See {@link PORTAL_MESSAGE_PREFIXES}. The
 * viewer's strings and each area's are left out too (see
 * {@link AREA_MESSAGE_PREFIXES}); they load where they are shown. None in
 * English, which renders from the code (see {@link loadAdminMessages}).
 */
export async function loadPortalMessages(locale: SupportedLocale): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {}
  const all = await loadMessages(locale)
  const subset: Record<string, string> = {}
  for (const [key, value] of Object.entries(all)) {
    if (isPageScopedMessage(key)) continue
    if (PORTAL_MESSAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) subset[key] = value
  }
  return subset
}

/**
 * Items as a plain list: "A, B, C" in English, as admin pages have always
 * listed names; each other language joins them its own way.
 */
export function plainList(intl: IntlShape, items: readonly string[]): string {
  if (intl.locale.split('-')[0]!.toLowerCase() === 'en') return items.join(', ')
  return intl.formatList(items, { type: 'conjunction' })
}
