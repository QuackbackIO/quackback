import { describe, expect, it } from 'vitest'
import { ALL_PERMISSIONS, PERMISSIONS } from '../permissions'
import {
  buildAskDestinations,
  searchAskDestinations,
  buildAskStarterPrompts,
} from '../ask-destinations'
import { SETTINGS_PAGES, AUTOMATION_PAGES } from '../settings-pages'

const options = {
  permissions: new Set(ALL_PERMISSIONS),
  featureFlags: {
    feedback: true,
    supportInbox: true,
    supportTickets: true,
    helpCenter: true,
    statusPage: true,
    changelog: true,
  },
  billingEnabled: true,
}

describe('Ask destinations', () => {
  it('includes every registered settings and automation page once', () => {
    const paths = buildAskDestinations(options).map((item) => item.href)
    for (const path of [...Object.keys(SETTINGS_PAGES), ...Object.keys(AUTOMATION_PAGES)]) {
      expect(
        paths.filter((candidate) => candidate === path),
        path
      ).toHaveLength(1)
    }
  })
  it('respects exact permissions, including an explicitly empty custom role', () => {
    const empty = buildAskDestinations({ ...options, permissions: new Set() }).map(
      (item) => item.href
    )
    expect(empty).toContain('/admin')
    expect(empty).not.toContain('/admin/settings/general')
    expect(empty).not.toContain('/admin/inbox')
    expect(empty).not.toContain('/admin/analytics')
    expect(empty).not.toContain('/admin/users')
    const limited = buildAskDestinations({
      ...options,
      permissions: new Set([PERMISSIONS.OFFICE_HOURS_MANAGE]),
    }).map((item) => item.href)
    expect(limited).toContain('/admin/settings/office-hours')
    expect(limited).not.toContain('/admin/settings/widget')
  })
  it('hides disabled products and optional billing destinations', () => {
    const paths = buildAskDestinations({
      ...options,
      featureFlags: { feedback: true },
      billingEnabled: false,
    }).map((item) => item.href)
    expect(paths).not.toContain('/admin/inbox')
    expect(paths).not.toContain('/admin/settings/office-hours')
    expect(paths).not.toContain('/admin/settings/status')
    expect(paths).not.toContain('/admin/settings/billing')
    expect(paths).toContain('/admin/settings/domains')
    expect(paths).toContain('/admin/settings/widget/install')
  })
  it.each(['training', 'knowledge', 'guidance', 'snippets', 'q&a', 'documents', 'websites'])(
    'finds Quackback AI training by %s, the words of the tabs it replaced included',
    (word) => {
      expect(searchAskDestinations(word, options).map((item) => item.href)).toContain(
        '/admin/settings/ai/training'
      )
    }
  )
  it('names the Training tab with the module', () => {
    const training = buildAskDestinations(options).find(
      (item) => item.href === '/admin/settings/ai/training'
    )
    expect(training).toMatchObject({
      defaultMessage: 'Quackback AI training',
      messageId: 'ask.destination.settings_ai_training',
    })
  })
  it.each(['default language', 'main language'])('finds Languages by %s', (word) => {
    expect(searchAskDestinations(word, options).map((item) => item.href)).toContain(
      '/admin/settings/languages'
    )
  })
  it('finds custom domains on the Custom domains tab of Settings > Portal', () => {
    const [first] = searchAskDestinations('custom domain', options)
    expect(first).toMatchObject({
      href: '/admin/settings/portal?tab=custom-domains',
      defaultMessage: 'Custom domains',
      messageId: 'ask.destination.settings_portal_custom-domains',
    })
    // Domains stays, for the domains the workspace verified.
    expect(searchAskDestinations('domains', options).map((item) => item.href)).toContain(
      '/admin/settings/domains'
    )
    // Only a holder of settings.custom_domain is offered it.
    const branding = buildAskDestinations({
      ...options,
      permissions: new Set([PERMISSIONS.SETTINGS_BRANDING, PERMISSIONS.SETTINGS_MANAGE]),
    }).map((item) => item.href)
    expect(branding).toContain('/admin/settings/portal')
    expect(branding).not.toContain('/admin/settings/portal?tab=custom-domains')
  })
  it('searches translated labels and keywords without a model or server dependency', () => {
    expect(searchAskDestinations('invite', options)[0]?.href).toBe('/admin/settings/members')
    expect(
      searchAskDestinations('Facturation', options, (item) =>
        item.href === '/admin/settings/billing' ? 'Facturation' : item.defaultMessage
      )[0]?.href
    ).toBe('/admin/settings/billing')
    expect(searchAskDestinations('  ', options)).toHaveLength(0)
  })
  it('offers at most three prompts, so they fit on one line', () => {
    for (const goals of [
      ['product_feedback', 'customer_support', 'help_center', 'status_page'],
      ['customer_support', 'product_feedback'],
    ] as const) {
      expect(buildAskStarterPrompts(goals).length).toBeLessThanOrEqual(3)
    }
  })
  it('offers three useful prompts when the default feedback board already exists', () => {
    expect(
      buildAskStarterPrompts(['product_feedback'], ['create-board']).map((item) => item.id)
    ).toEqual(['ask.starter.feedback', 'ask.starter.branding', 'ask.starter.invite'])
  })
  it('keeps useful prompts after the launch plan is complete', () => {
    const prompts = buildAskStarterPrompts(
      ['help_center', 'status_page'],
      [
        'help-article',
        'add-status-service',
        'customize-branding',
        'invite-team',
        'connect-messenger',
      ]
    )
    expect(prompts.map((item) => item.id)).toEqual([
      'ask.starter.branding',
      'ask.starter.invite',
      'ask.starter.install',
    ])
  })
  it('combines goal starter prompts, preserving order and avoiding completed tasks', () => {
    const prompts = buildAskStarterPrompts(
      ['customer_support', 'help_center'],
      ['connect-messenger']
    )
    expect(prompts.map((item) => item.id)).toContain('ask.starter.welcome')
    expect(prompts.map((item) => item.id)).toContain('ask.starter.help')
    expect(prompts.map((item) => item.id)).not.toContain('ask.starter.install')
    expect(prompts.length).toBeLessThanOrEqual(4)
  })
})
