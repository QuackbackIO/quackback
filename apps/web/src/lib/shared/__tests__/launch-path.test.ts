import { describe, expect, it } from 'vitest'
import { buildLaunchTasks, launchVisibilityHref, type LaunchStatus } from '../launch-checklist'
import { launchTabs } from '../launch-tabs'

const base: LaunchStatus = {
  hasBoards: true,
  hasPublicBoard: true,
  publicBoardId: 'board_1',
  publicBoardPath: '/?board=feedback',
  memberCount: 1,
  hasBranding: false,
  hasAgentAnswering: true,
  goals: ['product_feedback', 'customer_support'],
  features: {
    supportInbox: true,
    helpCenter: true,
    statusPage: true,
    integrations: false,
    assistant: true,
    changelog: true,
  },
}

const ids = (tasks: { id: string }[]) => tasks.map((task) => task.id)
const copied = '2026-10-04T10:00:00.000Z'

describe('launch steps', () => {
  it('never offers an integration below the plan that includes it', () => {
    expect(ids(buildLaunchTasks(base))).not.toContain('connect-integration')
    expect(ids(buildLaunchTasks({ ...base, features: undefined }))).not.toContain(
      'connect-integration'
    )
  })

  it('deep links the brand step to the Customise editor and a service to the components view', () => {
    const tasks = buildLaunchTasks({ ...base, goals: ['status_page', 'product_feedback'] })
    const brand = tasks.find((task) => task.id === 'customize-branding')
    expect(brand?.href).toBe('/admin/settings/portal/customise')
    expect(brand?.description).toBe('Bring in your logo, colours and font from your website.')
    const service = tasks.find((task) => task.id === 'add-status-service')
    expect(service?.href).toBe('/admin/status')
    expect(service?.search).toEqual({ view: 'components' })
  })

  it('treats the service setup seeds as Ready, leaving the test email, then sharing, as the steps', () => {
    const status = { ...base, goals: ['status_page' as const], hasStatusComponent: true }
    const tab = launchTabs(status).tabs.find((candidate) => candidate.id === 'status')!
    expect(tab.steps.find((task) => task.id === 'add-status-service')?.isReady).toBe(true)
    expect(tab.next?.id).toBe('try-status-email')
    const sent = { ...status, tried: { statusEmailSent: '2026-12-01T10:00:00.000Z' } }
    expect(launchTabs(sent).tabs.find((candidate) => candidate.id === 'status')!.next?.id).toBe(
      'share-status-page'
    )
  })

  it('links each goal to the control that keeps its page private', () => {
    expect(launchVisibilityHref('feedback', { ...base, publicBoardSlug: 'feedback' })).toBe(
      '/admin/settings/boards/feedback?tab=access'
    )
    expect(launchVisibilityHref('status', base)).toBe('/admin/settings/status')
    expect(launchVisibilityHref('helpCenter', base)).toBe('/admin/settings/security/authentication')
    expect(launchVisibilityHref('support', base)).toBeNull()
  })

  it('sends a private path to the team board access, never a public board', () => {
    const both = { ...base, publicBoardSlug: 'feedback', teamBoardSlug: 'team-ideas' }
    expect(launchVisibilityHref('private', both)).toBe(
      '/admin/settings/boards/team-ideas?tab=access'
    )
    expect(launchVisibilityHref('private', { ...base, publicBoardSlug: 'feedback' })).toBe(
      '/admin/settings/boards'
    )
    expect(launchVisibilityHref('feedback', both)).toBe(
      '/admin/settings/boards/feedback?tab=access'
    )
  })

  it('completes sharing the status page when its link is copied', () => {
    const status = { ...base, goals: ['status_page' as const], hasStatusComponent: true }
    const tab = (s: LaunchStatus) =>
      launchTabs(s).tabs.find((candidate) => candidate.id === 'status')!
    expect(tab(status).done).toBe(2)
    expect(tab({ ...status, statusLinkCopiedAt: copied }).done).toBe(3)
  })
})
