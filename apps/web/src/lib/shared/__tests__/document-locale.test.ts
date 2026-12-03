import { describe, it, expect } from 'vitest'
import { documentLocale, htmlLangDir } from '../document-locale'

// The argument is the matched route-id chain (root -> leaf), as exposed by
// useRouterState's `matches`.
describe('documentLocale', () => {
  it('localizes any page under the portal layout', () => {
    expect(documentLocale(['__root__', '/_portal', '/_portal/'], 'zh-cn')).toBe('zh-cn')
    expect(documentLocale(['__root__', '/_portal', '/_portal/hc'], 'zh-cn')).toBe('zh-cn')
    expect(documentLocale(['__root__', '/_portal', '/_portal/roadmap/'], 'zh-tw')).toBe('zh-tw')
  })
  it('localizes the standalone auth and widget routes', () => {
    expect(documentLocale(['__root__', '/auth/reset-password'], 'zh-cn')).toBe('zh-cn')
    expect(documentLocale(['__root__', '/widget'], 'ar')).toBe('ar')
    expect(documentLocale(['__root__', '/unsubscribe'], 'ar')).toBe('ar')
    expect(documentLocale(['__root__', '/csat'], 'ar')).toBe('ar')
  })
  it('localizes the AI & Automation pages under settings and the workflow builder', () => {
    for (const id of [
      '/admin/settings/ai_/setup',
      '/admin/settings/ai_/training',
      '/admin/settings/ai_/skills',
      '/admin/settings/ai_/actions',
      '/admin/settings/ai_/actions_/$connectorId',
      '/admin/settings/workflows',
      '/admin/settings_/workflows/$workflowId',
    ]) {
      expect(documentLocale(['__root__', '/admin', id], 'zh-cn'), id).toBe('zh-cn')
    }
  })
  it("localizes the admin shell's own pages", () => {
    expect(documentLocale(['__root__', '/admin', '/admin/notifications'], 'de')).toBe('de')
    expect(documentLocale(['__root__', '/admin', '/admin/search'], 'ar')).toBe('ar')
    expect(
      documentLocale(
        ['__root__', '/admin', '/admin/settings', '/admin/settings/notifications'],
        'de'
      )
    ).toBe('de')
  })
  it('localizes the inbox, the product areas, people, the help center and status', () => {
    expect(documentLocale(['__root__', '/admin', '/admin/inbox'], 'ar')).toBe('ar')
    for (const id of [
      '/admin/feedback',
      '/admin/roadmap',
      '/admin/changelog',
      '/admin/analytics',
    ]) {
      expect(documentLocale(['__root__', '/admin', id], 'ar'), id).toBe('ar')
    }
    expect(
      documentLocale(['__root__', '/admin', '/admin/feedback', '/admin/feedback/moderation'], 'de')
    ).toBe('de')
    expect(documentLocale(['__root__', '/admin', '/admin/users'], 'ar')).toBe('ar')
    expect(documentLocale(['__root__', '/admin', '/admin/help-center'], 'ar')).toBe('ar')
    expect(
      documentLocale(
        ['__root__', '/admin', '/admin/help-center', '/admin/help-center/articles/$articleId'],
        'de'
      )
    ).toBe('de')
    expect(documentLocale(['__root__', '/admin', '/admin/status'], 'ar')).toBe('ar')
  })
  it('localizes the workspace settings: general, domains, members, billing and security', () => {
    for (const id of [
      '/admin/settings/general',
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
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes the feedback settings: boards, statuses and tags', () => {
    for (const id of [
      '/admin/settings/boards/',
      '/admin/settings/boards/$slug',
      '/admin/settings/statuses',
      '/admin/settings/tags',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes the help center settings', () => {
    expect(
      documentLocale(['__root__', '/admin', '/admin/settings', '/admin/settings/help-center'], 'de')
    ).toBe('de')
  })
  it('localizes the widget settings and its install page', () => {
    expect(
      documentLocale(['__root__', '/admin', '/admin/settings', '/admin/settings/widget'], 'ar')
    ).toBe('ar')
    expect(
      documentLocale(
        [
          '__root__',
          '/admin',
          '/admin/settings',
          '/admin/settings/widget',
          '/admin/settings/widget/install',
        ],
        'de'
      )
    ).toBe('de')
  })
  it('localizes the support channel pages', () => {
    for (const id of [
      '/admin/settings/channels',
      '/admin/settings/channels_/email',
      '/admin/settings/channels_/messenger',
      '/admin/settings/channels_/github',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes Settings > Portal and the Customise editor', () => {
    expect(
      documentLocale(['__root__', '/admin', '/admin/settings', '/admin/settings/portal'], 'ar')
    ).toBe('ar')
    expect(documentLocale(['__root__', '/admin', '/admin/settings_/portal/customise'], 'de')).toBe(
      'de'
    )
  })
  it('localizes the Developers page and the new workspace key page', () => {
    for (const id of [
      '/admin/settings/developers',
      '/admin/settings/developers_/workspace-keys/new',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes Imports & exports and the data field pages', () => {
    for (const id of [
      '/admin/settings/imports',
      '/admin/settings/people',
      '/admin/settings/companies',
      '/admin/settings/conversation-data',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes the integrations list and a provider page', () => {
    for (const id of ['/admin/settings/integrations/', '/admin/settings/integrations/$type']) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes Home and Settings > Changelog, and only Home under the admin layout', () => {
    expect(documentLocale(['__root__', '/admin', '/admin/'], 'ar')).toBe('ar')
    expect(
      documentLocale(['__root__', '/admin', '/admin/settings', '/admin/settings/changelog'], 'ar')
    ).toBe('ar')
    // The layout's own id is not Home's: a page under it is not localized by it.
    expect(documentLocale(['__root__', '/admin', '/admin/automation/'], 'ar')).toBe('en')
  })
  it('localizes Settings > Email, Office hours and SLA', () => {
    for (const id of [
      '/admin/settings/email',
      '/admin/settings/office-hours',
      '/admin/settings/sla',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes Settings > Macros, Moderation and Status', () => {
    for (const id of [
      '/admin/settings/macros',
      '/admin/settings/moderation',
      '/admin/settings/status',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
  })
  it('localizes the ticket settings, the Launch plan and the settings index', () => {
    for (const id of [
      '/admin/settings/ticket-statuses',
      '/admin/settings/ticket-types',
      '/admin/settings/',
    ]) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'ar'), id).toBe('ar')
    }
    expect(documentLocale(['__root__', '/admin', '/admin/getting-started'], 'ar')).toBe('ar')
  })
  it('keeps the settings layout itself and retired paths on the default', () => {
    for (const id of ['/admin/settings', '/admin/settings/agents']) {
      expect(documentLocale(['__root__', '/admin', '/admin/settings', id], 'zh-cn'), id).toBe('en')
    }
  })
  it('keeps untranslated auth utility pages on the default locale', () => {
    // These render hard-coded English with no IntlProvider — labeling them
    // `lang="ar" dir="rtl"` would misstate the language and flip the layout.
    expect(documentLocale(['__root__', '/auth/login'], 'ar')).toBe('en')
    expect(documentLocale(['__root__', '/auth/signup'], 'zh-cn')).toBe('en')
    expect(documentLocale(['__root__', '/auth/two-factor'], 'ar')).toBe('en')
    expect(documentLocale(['__root__', '/auth/auth-complete'], 'zh-cn')).toBe('en')
    expect(documentLocale(['__root__', '/auth/widget-handoff'], 'zh-tw')).toBe('en')
  })
  it('keeps the admin app (incl. its English-first login) and system routes on the default', () => {
    // /admin/login renders an English heading + email stage on first paint, so
    // it stays English until that copy is localized.
    expect(documentLocale(['__root__', '/admin/login'], 'ar')).toBe('en')
    expect(documentLocale(['__root__', '/admin/posts'], 'zh-cn')).toBe('en')
    expect(documentLocale(['__root__', '/onboarding'], 'ar')).toBe('en')
    expect(documentLocale(['__root__', '/apps'], 'zh-cn')).toBe('en')
    expect(documentLocale(['__root__', '/verify-magic-link'], 'zh-cn')).toBe('en')
  })
})

describe('htmlLangDir', () => {
  it('emits a canonical BCP-47 lang (upper-cased region subtag)', () => {
    expect(htmlLangDir('zh-cn').lang).toBe('zh-CN')
    expect(htmlLangDir('zh-tw').lang).toBe('zh-TW')
    expect(htmlLangDir('pt-br').lang).toBe('pt-BR')
    expect(htmlLangDir('en').lang).toBe('en') // no region subtag, unchanged
  })
  it('sets dir from the locale', () => {
    expect(htmlLangDir('ar').dir).toBe('rtl')
    expect(htmlLangDir('en').dir).toBe('ltr')
    expect(htmlLangDir('zh-cn').dir).toBe('ltr')
  })
})
