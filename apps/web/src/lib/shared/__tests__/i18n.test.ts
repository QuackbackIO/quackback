import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  normalizeLocale,
  resolveLocale,
  matchAcceptLanguage,
  resolvePersonLocale,
  isRtlLocale,
  SUPPORTED_LOCALES,
  DEFAULT_LOCALE,
  isViewerMessage,
  loadAreaMessages,
  seedAreaMessages,
  loadMessages,
  loadPortalMessages,
  loadViewerMessages,
  loadWidgetMessages,
  loadAskMessages,
  isAskMessage,
  adminSeedMessages,
  loadAdminMessages,
  isServerOnlyMessage,
  isTourMessage,
  loadTourMessages,
  isSheetMessage,
  loadSheetMessages,
  isLaunchMessage,
  loadLaunchMessages,
  isUnsubscribeMessage,
  loadUnsubscribeMessages,
  messageArea,
  withoutPageScopedMessages,
  isSetupWizardMessage,
  loadOnboardingMessages,
  SETUP_WIZARD_MESSAGE_PREFIXES,
} from '../i18n'

describe('normalizeLocale', () => {
  it('returns exact match for supported locale', () => {
    expect(normalizeLocale('en')).toBe('en')
    expect(normalizeLocale('de')).toBe('de')
    expect(normalizeLocale('ru')).toBe('ru')
  })
  it('strips region to find base locale', () => {
    expect(normalizeLocale('fr-FR')).toBe('fr')
    expect(normalizeLocale('de-AT')).toBe('de')
    expect(normalizeLocale('ru-RU')).toBe('ru')
  })
  it('returns null for locales without message catalogs', () => {
    expect(normalizeLocale('eo-001')).toBeNull()
    expect(normalizeLocale('ga')).toBeNull()
  })
  it('returns null for unsupported locale', () => {
    expect(normalizeLocale('zz')).toBeNull()
    expect(normalizeLocale('xx-YY')).toBeNull()
  })
  it('handles case insensitivity', () => {
    expect(normalizeLocale('EN')).toBe('en')
    expect(normalizeLocale('FR-fr')).toBe('fr')
  })
  it('returns null for empty or invalid input', () => {
    expect(normalizeLocale('')).toBeNull()
    expect(normalizeLocale('not-a-locale-at-all')).toBeNull()
  })
  // Chinese is script-sensitive: Simplified and Traditional are distinct
  // catalogs, so a bare "zh" or region/script subtags must resolve to the
  // right variant rather than collapsing to a non-existent "zh" catalog.
  it('maps Simplified Chinese tags to zh-cn', () => {
    expect(normalizeLocale('zh')).toBe('zh-cn')
    expect(normalizeLocale('zh-CN')).toBe('zh-cn')
    expect(normalizeLocale('zh-Hans')).toBe('zh-cn')
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh-cn')
    expect(normalizeLocale('zh-SG')).toBe('zh-cn')
  })
  it('lets an explicit script subtag win over region', () => {
    // Hans in a Traditional-script region is still Simplified, and vice versa.
    expect(normalizeLocale('zh-Hans-HK')).toBe('zh-cn')
    expect(normalizeLocale('zh-Hans-TW')).toBe('zh-cn')
    expect(normalizeLocale('zh-Hant-CN')).toBe('zh-tw')
  })
  it('maps Traditional Chinese tags to zh-tw', () => {
    expect(normalizeLocale('zh-TW')).toBe('zh-tw')
    expect(normalizeLocale('zh-Hant')).toBe('zh-tw')
    expect(normalizeLocale('zh-Hant-TW')).toBe('zh-tw')
    expect(normalizeLocale('zh-HK')).toBe('zh-tw')
    expect(normalizeLocale('zh-MO')).toBe('zh-tw')
  })
  it('handles Chinese tags case-insensitively', () => {
    expect(normalizeLocale('ZH-cn')).toBe('zh-cn')
    expect(normalizeLocale('zh-hant')).toBe('zh-tw')
    expect(normalizeLocale('ZH-HANT-tw')).toBe('zh-tw')
  })
  it('falls back to Simplified for irregular zh tags Intl cannot parse', () => {
    // e.g. Min Nan / Cantonese extlang forms — degrade rather than throw.
    expect(normalizeLocale('zh-min-nan')).toBe('zh-cn')
    expect(normalizeLocale('zh-yue')).toBe('zh-cn')
  })
  it('maps Dutch and Flemish tags to nl', () => {
    expect(normalizeLocale('nl')).toBe('nl')
    expect(normalizeLocale('nl-NL')).toBe('nl')
    expect(normalizeLocale('nl-BE')).toBe('nl')
    expect(normalizeLocale('NL-nl')).toBe('nl')
  })
  it('maps Polish tags to pl', () => {
    expect(normalizeLocale('pl')).toBe('pl')
    expect(normalizeLocale('pl-PL')).toBe('pl')
    expect(normalizeLocale('PL-pl')).toBe('pl')
  })
  it('maps Thai tags to th', () => {
    expect(normalizeLocale('th')).toBe('th')
    expect(normalizeLocale('th-TH')).toBe('th')
    expect(normalizeLocale('TH-th')).toBe('th')
  })
  it('maps Ukrainian tags to uk', () => {
    expect(normalizeLocale('uk')).toBe('uk')
    expect(normalizeLocale('uk-UA')).toBe('uk')
    expect(normalizeLocale('UK-ua')).toBe('uk')
  })
  it('keeps "uk" (Ukrainian) and "en-GB" (British English) apart', () => {
    // "uk" is the ISO 639-1 language code for Ukrainian, not a region subtag —
    // British English arrives as "en-GB" and strips to "en", never to "uk".
    expect(normalizeLocale('en-GB')).toBe('en')
  })
  it('maps Portugal to pt-pt and every other Portuguese tag to pt-br', () => {
    expect(normalizeLocale('pt-BR')).toBe('pt-br')
    expect(normalizeLocale('pt')).toBe('pt-br')
    expect(normalizeLocale('pt-PT')).toBe('pt-pt')
    expect(normalizeLocale('PT-ao')).toBe('pt-br')
  })
  it('reads the generic Norwegian code as Norwegian Bokmål', () => {
    expect(normalizeLocale('no')).toBe('nb')
    expect(normalizeLocale('no-NO')).toBe('nb')
    expect(normalizeLocale('nb-NO')).toBe('nb')
    expect(resolveLocale('no-NO,no;q=0.9,en;q=0.8')).toBe('nb')
  })
  it('reads the old Indonesian code as Indonesian', () => {
    expect(normalizeLocale('in')).toBe('id')
    expect(normalizeLocale('in-ID')).toBe('id')
    expect(normalizeLocale('id-ID')).toBe('id')
    expect(resolveLocale('in-ID,in;q=0.9,en;q=0.8')).toBe('id')
  })
})

describe('resolveLocale', () => {
  it('returns first supported locale from Accept-Language header', () => {
    expect(resolveLocale('fr-FR,fr;q=0.9,en;q=0.8')).toBe('fr')
    expect(resolveLocale('de,en;q=0.5')).toBe('de')
    expect(resolveLocale('ru-RU,ru;q=0.9,en;q=0.8')).toBe('ru')
  })
  it('falls back to default when no supported locale found', () => {
    expect(resolveLocale('zz,xx;q=0.5')).toBe('en')
    expect(resolveLocale('')).toBe('en')
    expect(resolveLocale(null)).toBe('en')
  })
  it('respects quality weights', () => {
    expect(resolveLocale('en;q=0.5,de;q=0.9')).toBe('de')
  })
  it('ignores entries marked not-acceptable with q=0', () => {
    // RFC 7231: q=0 means the client explicitly rejects that language.
    expect(resolveLocale('de;q=0')).toBe('en')
    expect(resolveLocale('de;q=0,fr;q=0.5')).toBe('fr')
  })
  it('returns explicit locale when provided', () => {
    expect(resolveLocale('de,en;q=0.5', 'fr')).toBe('fr')
  })
  it('falls back to header when explicit locale is unsupported', () => {
    expect(resolveLocale('de,en;q=0.5', 'zz')).toBe('de')
  })
  it('resolves Chinese variants from the header', () => {
    expect(resolveLocale('zh-CN,zh;q=0.9,en;q=0.8')).toBe('zh-cn')
    expect(resolveLocale('zh-TW,zh;q=0.9,en;q=0.8')).toBe('zh-tw')
    expect(resolveLocale('zh-Hant-HK,zh;q=0.8')).toBe('zh-tw')
  })
  it('resolves Dutch from the header', () => {
    expect(resolveLocale('nl-NL,nl;q=0.9,en-US;q=0.8,en;q=0.7')).toBe('nl')
    expect(resolveLocale('nl-BE,fr-BE;q=0.8')).toBe('nl')
    expect(resolveLocale('en', 'nl')).toBe('nl')
  })
  it('resolves Polish from the header', () => {
    expect(resolveLocale('pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7')).toBe('pl')
    expect(resolveLocale('pl,de;q=0.8')).toBe('pl')
    expect(resolveLocale('en', 'pl')).toBe('pl')
  })
  it('resolves Thai from the header and explicit override', () => {
    expect(resolveLocale('th-TH,th;q=0.9,en;q=0.8')).toBe('th')
    expect(resolveLocale('en', 'th-TH')).toBe('th')
    expect(resolveLocale('th;q=0,en;q=0.5')).toBe('en')
  })
  it('resolves Portuguese from the header', () => {
    expect(resolveLocale('pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7')).toBe('pt-br')
    expect(resolveLocale('pt,en;q=0.8')).toBe('pt-br')
    expect(resolveLocale('pt-PT,pt;q=0.9,en;q=0.8')).toBe('pt-pt')
  })
  it('respects an explicit Chinese locale override', () => {
    expect(resolveLocale('en', 'zh-Hant')).toBe('zh-tw')
    expect(resolveLocale('en', 'zh-CN')).toBe('zh-cn')
  })
})

describe('isRtlLocale', () => {
  it('returns true for RTL locales', () => {
    expect(isRtlLocale('ar')).toBe(true)
    expect(isRtlLocale('he')).toBe(true)
    expect(isRtlLocale('fa')).toBe(true)
    expect(isRtlLocale('ur')).toBe(true)
  })
  it('returns false for LTR locales', () => {
    expect(isRtlLocale('en')).toBe(false)
    expect(isRtlLocale('fr')).toBe(false)
    expect(isRtlLocale('de')).toBe(false)
  })
})

describe('SUPPORTED_LOCALES', () => {
  it('includes en as default', () => {
    expect(SUPPORTED_LOCALES).toContain('en')
  })
  it('includes ru', () => {
    expect(SUPPORTED_LOCALES).toContain('ru')
  })
  it('includes Simplified and Traditional Chinese', () => {
    expect(SUPPORTED_LOCALES).toContain('zh-cn')
    expect(SUPPORTED_LOCALES).toContain('zh-tw')
  })
  it('includes nl', () => {
    expect(SUPPORTED_LOCALES).toContain('nl')
  })
  it('includes pl', () => {
    expect(SUPPORTED_LOCALES).toContain('pl')
  })
  it('includes uk', () => {
    expect(SUPPORTED_LOCALES).toContain('uk')
  })
  it('DEFAULT_LOCALE is en', () => {
    expect(DEFAULT_LOCALE).toBe('en')
  })
})

describe('viewer strings', () => {
  it('are left out of the catalogs pages seed and kept for the viewer', async () => {
    const [all, widget, portal, viewer] = await Promise.all([
      loadMessages('de'),
      loadWidgetMessages('de'),
      loadPortalMessages('de'),
      loadViewerMessages('de'),
    ])
    for (const seeded of [widget, portal, adminSeedMessages(all)]) {
      expect(Object.keys(seeded).filter(isViewerMessage)).toEqual([])
      expect(seeded['files.download']).toBe(all['files.download'])
      expect(seeded['files.previewFailed']).toBe('Diese Datei kann nicht angezeigt werden')
      expect(seeded['files.tray.retry']).toBe('Erneut versuchen')
      expect(seeded['ui.close']).toBe('Schließen')
    }
    expect(viewer['files.viewer.close']).toBe('Schließen')
    expect(Object.keys(viewer).length).toBeGreaterThan(0)
    expect(Object.keys(viewer).every(isViewerMessage)).toBe(true)
  })
})

describe('unsubscribe page strings', () => {
  it('are seeded by that page alone, translated, and by no shared surface', async () => {
    const [all, widget, portal, unsubscribe] = await Promise.all([
      loadMessages('de'),
      loadWidgetMessages('de'),
      loadPortalMessages('de'),
      loadUnsubscribeMessages('de'),
    ])
    for (const seeded of [widget, portal, adminSeedMessages(all)]) {
      expect(Object.keys(seeded).filter(isUnsubscribeMessage)).toEqual([])
    }
    expect(unsubscribe['unsubscribe.button']).toBe('Abmelden')
    expect(Object.keys(unsubscribe).every(isUnsubscribeMessage)).toBe(true)
  })

  it('are seeded by that page alone', async () => {
    const [all, portal, page] = await Promise.all([
      loadMessages('de'),
      loadPortalMessages('de'),
      loadUnsubscribeMessages('de'),
    ])
    const isUnsubscribe = (key: string) => key.startsWith('unsubscribe.')
    expect(Object.keys(page).length).toBeGreaterThan(30)
    expect(Object.keys(page).every(isUnsubscribe)).toBe(true)
    expect(page['unsubscribe.button']).toBe(all['unsubscribe.button'])
    expect(Object.keys(portal).filter(isUnsubscribe)).toEqual([])
    expect(Object.keys(adminSeedMessages(all)).filter(isUnsubscribe)).toEqual([])
    // The post page's resubscribe banner is portal copy.
    expect(portal['portal.unsubscribeBanner.dismiss']).toBe(all['portal.unsubscribeBanner.dismiss'])
  })

  it('leaves nothing out of the admin catalog but the page-scoped strings', async () => {
    const all = await loadMessages('de')
    const keys = Object.keys(all)
    const pageScoped = [
      isViewerMessage,
      isUnsubscribeMessage,
      isSetupWizardMessage,
      isTourMessage,
      isAskMessage,
      isSheetMessage,
      isLaunchMessage,
      isServerOnlyMessage,
      (key: string) => messageArea(key) !== null,
    ].map((scoped) => keys.filter(scoped).length)
    expect(
      pageScoped.reduce((sum, count) => sum + count, 0) + Object.keys(adminSeedMessages(all)).length
    ).toBe(keys.length)
  })
})

describe('setup wizard strings', () => {
  it('are seeded by the wizard and left out of the admin catalog', async () => {
    const [all, onboarding] = await Promise.all([loadMessages('de'), loadOnboardingMessages('de')])
    expect(Object.keys(adminSeedMessages(all)).filter(isSetupWizardMessage)).toEqual([])
    const wizard = Object.keys(all).filter(isSetupWizardMessage)
    expect(wizard.length).toBeGreaterThan(0)
    for (const key of wizard) expect(onboarding[key]).toBe(all[key])
  })

  // Leaving them out of the admin catalog is only safe while nothing outside
  // the wizard renders them.
  it('are rendered by the wizard alone', () => {
    const src = join(__dirname, '../../..')
    const wizardDirs = [
      'routes/onboarding',
      'components/onboarding/goal-selector',
      'components/onboarding/setup-steps',
    ]
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name !== '__tests__' && entry.name !== 'locales') walk(path)
          continue
        }
        if (!/\.(tsx?|ts)$/.test(entry.name)) continue
        const rel = relative(src, path)
        if (wizardDirs.some((dir) => rel.startsWith(dir)) || rel === 'lib/shared/i18n.ts') continue
        const text = readFileSync(path, 'utf8')
        if (SETUP_WIZARD_MESSAGE_PREFIXES.some((prefix) => text.includes(`'${prefix}`)))
          offenders.push(rel)
      }
    }
    walk(src)
    expect(offenders).toEqual([])
  })
})

describe('Copilot and search strings', () => {
  it('leaves Copilot and search strings to the chunks that render them', async () => {
    const all = await loadMessages('fr')
    const seeded = adminSeedMessages(all)
    const ask = await loadAskMessages('fr')
    expect(Object.keys(seeded).filter(isAskMessage)).toEqual([])
    // The sidebar Search row renders on every admin page.
    expect(seeded['ask.search.row']).toBe(all['ask.search.row'])
    expect(ask['ask.composer.jumpTo']).toBe(all['ask.composer.jumpTo'])
    expect(ask['ask.destination.settings_portal']).toBe(all['ask.destination.settings_portal'])
    expect(Object.keys(ask).every(isAskMessage)).toBe(true)
  })
})

describe('admin seed', () => {
  it('leaves out the viewer, tour overlay and wizard strings and keeps the rest', async () => {
    const [all, tour] = await Promise.all([loadMessages('de'), loadTourMessages('de')])
    const seeded = adminSeedMessages(all)
    expect(Object.keys(seeded).filter(isViewerMessage)).toEqual([])
    expect(Object.keys(seeded).filter(isTourMessage)).toEqual([])
    expect(seeded['onboarding.goals.modulesTitle']).toBeUndefined()
    expect(seeded['onboarding.workspace.title']).toBeUndefined()
    // Email copy is formatted on the server; no page renders it.
    expect(Object.keys(seeded).filter((key) => key.startsWith('email.'))).toEqual([])
    // So is the page a hostname that is not serving answers with.
    expect(Object.keys(seeded).filter((key) => key.startsWith('workspaceUnavailable.'))).toEqual([])
    expect(all['workspaceUnavailable.paused.title']).toBeTruthy()
    expect(all['email.onboarding.ready.heading']).toBeTruthy()
    // The tour's entry points and the launch plan stay seeded.
    expect(seeded['onboarding.tour.replay']).toBe(all['onboarding.tour.replay'])
    expect(seeded['onboarding.launch.title']).toBe(all['onboarding.launch.title'])
    expect(seeded['files.download']).toBe(all['files.download'])
    expect(tour['onboarding.tour.next']).toBe(all['onboarding.tour.next'])
    expect(Object.keys(tour).every(isTourMessage)).toBe(true)
    expect(Object.keys(tour).length).toBeGreaterThan(20)
  })
})

describe('public pages in English', () => {
  // As on admin pages: the code holds every message's English, so no page in
  // English seeds a catalog (see useIntlSetup, which then loads nothing either).
  it('seed nothing on the portal, widget, unsubscribe page or setup wizard', async () => {
    expect(await loadPortalMessages(DEFAULT_LOCALE)).toEqual({})
    expect(await loadWidgetMessages(DEFAULT_LOCALE)).toEqual({})
    expect(await loadUnsubscribeMessages(DEFAULT_LOCALE)).toEqual({})
    expect(await loadOnboardingMessages(DEFAULT_LOCALE)).toEqual({})
    expect(await seedAreaMessages(DEFAULT_LOCALE, 'helpCenter')).toEqual({})
  })

  it('seed the same slices as before in any other language', async () => {
    for (const load of [
      loadPortalMessages,
      loadWidgetMessages,
      loadUnsubscribeMessages,
      loadOnboardingMessages,
    ]) {
      expect(Object.keys(await load('de')).length).toBeGreaterThan(10)
    }
    expect(await seedAreaMessages('de', 'helpCenter')).toEqual(
      await loadAreaMessages('de', 'helpCenter')
    )
  })

  it('seed the widget with the status impact labels its Home banner shows', async () => {
    const widget = await loadWidgetMessages('de')
    expect(widget['portal.status.impact.major']).toBe('Erhebliche Auswirkungen')
    expect(widget['widget.status.banner.view']).toBe('Status ansehen')
    // The rest of the status page's copy stays out of the widget.
    expect(Object.keys(widget).filter((key) => key.startsWith('portal.status.title'))).toEqual([])
  })
})

describe('admin catalog in English', () => {
  // Every message's code English is its en.json English (the default-messages
  // guard), so an English admin page renders from the code and seeds nothing.
  it('seeds nothing on an admin page in English', async () => {
    expect(await loadAdminMessages(DEFAULT_LOCALE)).toEqual({})
  })

  it('seeds the admin catalog in any other language', async () => {
    const [all, seeded] = await Promise.all([loadMessages('de'), loadAdminMessages('de')])
    expect(seeded).toEqual(adminSeedMessages(all))
    expect(Object.keys(seeded).length).toBeGreaterThan(1000)
  })

  it("leaves Home's and the Launch plan's strings to the code in English", async () => {
    expect(await loadLaunchMessages(DEFAULT_LOCALE)).toEqual({})
    expect(Object.keys(await loadLaunchMessages('de')).length).toBeGreaterThan(60)
  })
})

describe('setup sheet strings', () => {
  it('load with the sheet, and no page seeds them', async () => {
    const [all, sheets] = await Promise.all([loadMessages('de'), loadSheetMessages('de')])
    const seeded = adminSeedMessages(all)
    expect(Object.keys(seeded).filter(isSheetMessage)).toEqual([])
    expect(seeded['onboarding.live.invite.title']).toBeUndefined()
    expect(sheets['onboarding.live.invite.title']).toBe(all['onboarding.live.invite.title'])
    expect(Object.keys(sheets).length).toBeGreaterThan(20)
    expect(Object.keys(sheets).every(isSheetMessage)).toBe(true)
  })
})

describe('launch plan strings', () => {
  it('are left to Home and the Launch plan page, while the dock keeps its own', async () => {
    const [all, launch] = await Promise.all([loadMessages('de'), loadLaunchMessages('de')])
    const seeded = adminSeedMessages(all)
    expect(Object.keys(seeded).filter(isLaunchMessage)).toEqual([])
    expect(seeded['onboarding.win.title.feedback']).toBeUndefined()
    expect(seeded['onboarding.home.greeting']).toBeUndefined()
    // The sidebar dock and the tour's end card render on every page.
    for (const key of [
      'onboarding.launch.name',
      'onboarding.launch.done',
      'onboarding.launch.error',
      'onboarding.tabs.dockCount',
    ]) {
      expect(seeded[key]).toBe(all[key])
    }
    expect(all['onboarding.win.title.feedback']).toBeDefined()
    expect(launch['onboarding.win.title.feedback']).toBe(all['onboarding.win.title.feedback'])
    expect(Object.keys(launch).length).toBeGreaterThan(60)
    // The board task's New board dialog rides along.
    expect(launch['admin.settings.channels.createBoard.title']).toBe(
      all['admin.settings.channels.createBoard.title']
    )
    expect(
      Object.keys(launch).every(
        (key) => isLaunchMessage(key) || messageArea(key) === 'adminCreateBoard'
      )
    ).toBe(true)
  })

  it("keep Home's counts and the first win's copy-link buttons out of other pages", async () => {
    const [all, launch] = await Promise.all([loadMessages('de'), loadLaunchMessages('de')])
    const seeded = adminSeedMessages(all)
    expect(Object.keys(seeded).filter((key) => key.startsWith('admin.overview.'))).toEqual([])
    for (const key of [
      'admin.overview.metric.waiting',
      'admin.overview.empty.feedback',
      'onboarding.launch.copyHelpCenterLink',
      'onboarding.launch.helpCenterLinkCopied',
      'onboarding.launch.copyStatusLink',
      'onboarding.launch.copyFailed',
    ]) {
      expect(seeded[key]).toBeUndefined()
      expect(launch[key]).toBe(all[key])
    }
    // The tour's end card offers it on any page.
    expect(seeded['onboarding.goalAction.installMessenger']).toBe(
      all['onboarding.goalAction.installMessenger']
    )
  })
})

describe('area strings', () => {
  it('are left out of the catalogs pages seed and load for their area', async () => {
    const [all, widget, portal, settings] = await Promise.all([
      loadMessages('pl'),
      loadWidgetMessages('pl'),
      loadPortalMessages('pl'),
      loadAreaMessages('pl', 'settings', 'notificationPreferences'),
    ])
    for (const seeded of [widget, portal, withoutPageScopedMessages(all)]) {
      expect(Object.keys(seeded).filter((key) => messageArea(key) !== null)).toEqual([])
    }
    expect(portal['portal.header.nav.feedback']).toBe(all['portal.header.nav.feedback'])
    expect(settings['portal.settings.profile.avatar.title']).toBe('Awatar')
    expect(settings['portal.settings.notifications.channel.inApp']).toBe('W aplikacji')
    expect(
      Object.keys(settings).every((key) =>
        ['settings', 'notificationPreferences'].includes(messageArea(key) ?? '')
      )
    ).toBe(true)
  })

  it('puts a key in the first area whose prefix it has', () => {
    expect(messageArea('portal.settings.notifications.saving')).toBe('notificationPreferences')
    expect(messageArea('portal.settings.profile.title')).toBe('settings')
    expect(messageArea('portal.hc.home.title')).toBe('helpCenter')
    expect(messageArea('portal.auth.twoFactor.verify')).toBe('twoFactor')
    expect(messageArea('common.errorPage.notFound.title')).toBe('errorPage')
    expect(messageArea('portal.auth.continue')).toBeNull()
    expect(messageArea('portal.header.nav.feedback')).toBeNull()
  })
})

describe('matchAcceptLanguage', () => {
  it('returns the first language the product has, or null', () => {
    expect(matchAcceptLanguage('eo-001,eo;q=0.9,de;q=0.5')).toBe('de')
    expect(matchAcceptLanguage('en-GB,en;q=0.9')).toBe('en')
    expect(matchAcceptLanguage('eo-001,ga;q=0.8')).toBeNull()
    expect(matchAcceptLanguage('de;q=0,eo')).toBeNull()
    expect(matchAcceptLanguage('')).toBeNull()
    expect(matchAcceptLanguage(null)).toBeNull()
  })
})

describe('resolvePersonLocale', () => {
  const german = { mainLanguage: 'de' }

  it("takes the person's chosen language first, before the host page locale", () => {
    expect(resolvePersonLocale({ hostLocale: 'es', chosen: 'fr', ...german })).toBe('fr')
  })

  it('takes the host page locale before the browser and the main language', () => {
    expect(resolvePersonLocale({ hostLocale: 'es', acceptLanguage: 'fr-FR', ...german })).toBe('es')
  })

  it('takes the host page locale when the chosen language is not one the product has', () => {
    expect(resolvePersonLocale({ chosen: 'xx', hostLocale: 'es', acceptLanguage: 'fr' })).toBe('es')
  })

  it("takes the person's chosen language before the browser and the main language", () => {
    expect(resolvePersonLocale({ chosen: 'fr', acceptLanguage: 'nl', ...german })).toBe('fr')
  })

  it('never takes the main language before the browser language', () => {
    expect(resolvePersonLocale({ acceptLanguage: 'fr-FR', ...german })).toBe('fr')
  })

  it('takes the main language, not English, when no step has a language', () => {
    expect(resolvePersonLocale({ acceptLanguage: 'eo-001', ...german })).toBe('de')
    expect(resolvePersonLocale({ ...german })).toBe('de')
  })

  it('ends at English', () => {
    expect(resolvePersonLocale({})).toBe('en')
    expect(resolvePersonLocale({ mainLanguage: 'xx' })).toBe('en')
  })

  it('skips a step whose language the product does not have', () => {
    expect(resolvePersonLocale({ chosen: 'eo', hostLocale: 'xx', acceptLanguage: 'fr' })).toBe('fr')
    expect(resolvePersonLocale({ chosen: 'en-GB', ...german })).toBe('en')
  })
})

describe('plainList', () => {
  it('keeps the plain English comma list and uses each other language its own way', async () => {
    const { createIntl } = await import('react-intl')
    const { plainList } = await import('../i18n')
    const items = ['Vote', 'Comment', 'Submit posts']
    expect(plainList(createIntl({ locale: 'en' }), items)).toBe('Vote, Comment, Submit posts')
    expect(plainList(createIntl({ locale: 'de' }), items)).toBe('Vote, Comment und Submit posts')
  })
})

describe('an added language from its tags', () => {
  it.each([
    ['ja', 'ja'],
    ['ja-JP', 'ja'],
    ['ko', 'ko'],
    ['ko-KR', 'ko'],
    ['vi', 'vi'],
    ['vi-VN', 'vi'],
    ['he', 'he'],
    ['he-IL', 'he'],
    // The older code for Hebrew.
    ['iw', 'he'],
    ['iw-IL', 'he'],
    ['fa', 'fa'],
    ['fa-IR', 'fa'],
    ['ur', 'ur'],
    ['ur-PK', 'ur'],
    ['hi', 'hi'],
    ['hi-IN', 'hi'],
    ['bn', 'bn'],
    ['bn-BD', 'bn'],
    ['bn-IN', 'bn'],
    ['ms', 'ms'],
    ['ms-MY', 'ms'],
    ['fil', 'fil'],
    ['fil-PH', 'fil'],
    // Tagalog, the language Filipino is based on, by its own code.
    ['tl', 'fil'],
    ['tl-PH', 'fil'],
  ])('reads the tag %s as %s', (tag, code) => {
    expect(normalizeLocale(tag)).toBe(code)
    expect(matchAcceptLanguage(`${tag},en;q=0.5`)).toBe(code)
  })
})
