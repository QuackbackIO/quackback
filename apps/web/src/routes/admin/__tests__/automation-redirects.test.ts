import { describe, expect, it } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'

type BeforeLoad = (ctx: Record<string, unknown>) => void

const MODULES = {
  '../automation.agent': () => import('../automation.agent'),
  '../automation.copilot': () => import('../automation.copilot'),
  '../automation.skills': () => import('../automation.skills'),
  '../automation.connectors': () => import('../automation.connectors'),
  '../automation.workflows': () => import('../automation.workflows'),
  '../automation.assistant': () => import('../automation.assistant'),
  '../automation.performance': () => import('../automation.performance'),
  '../settings.agent': () => import('../settings.agent'),
  '../settings.copilot': () => import('../settings.copilot'),
  '../settings.skills': () => import('../settings.skills'),
  '../settings.connectors': () => import('../settings.connectors'),
  '../settings.connectors_.$connectorId': () => import('../settings.connectors_.$connectorId'),
  '../automation.connectors_.$connectorId': () => import('../automation.connectors_.$connectorId'),
  '../automation_.workflows.$workflowId': () => import('../automation_.workflows.$workflowId'),
  '../automation.index': () => import('../automation.index'),
} as const

async function redirectOf(module: keyof typeof MODULES, ctx: Record<string, unknown>) {
  const { Route } = (await MODULES[module]()) as {
    Route: { options: { beforeLoad: BeforeLoad } }
  }
  try {
    Route.options.beforeLoad(ctx)
  } catch (thrown) {
    return (thrown as { options: { href?: string; to?: string } }).options
  }
  throw new Error(`${module} did not redirect`)
}

const at = (searchStr = '') => ({ location: { searchStr } })

describe('retired /admin/automation URLs', () => {
  it.each<[keyof typeof MODULES, string]>([
    ['../automation.agent', '/admin/settings/ai/setup'],
    ['../automation.copilot', '/admin/settings/ai/setup'],
    ['../automation.skills', '/admin/settings/ai/skills'],
    ['../automation.connectors', '/admin/settings/ai/actions'],
    ['../automation.assistant', '/admin/settings/ai/setup'],
  ])('%s lands on %s and keeps the rest of the query string', async (module, target) => {
    expect((await redirectOf(module, at('?oauth=error'))).href).toBe(`${target}?oauth=error`)
    expect((await redirectOf(module, at())).href).toBe(target)
  })

  it('keeps the query string of the pages that did not move into Quackback AI', async () => {
    expect((await redirectOf('../automation.workflows', at('?tab=guidance'))).href).toBe(
      '/admin/settings/workflows?tab=guidance'
    )
    expect((await redirectOf('../automation.performance', at('?tab=guidance'))).href).toBe(
      '/admin/analytics?section=ai'
    )
  })

  it('moves a connector detail page and its OAuth result', async () => {
    const out = await redirectOf('../automation.connectors_.$connectorId', {
      ...at('?oauth=connected'),
      params: { connectorId: 'conn_1' },
    })
    expect(out.href).toBe('/admin/settings/ai/actions/conn_1?oauth=connected')
  })

  it('moves a workflow builder', async () => {
    const out = await redirectOf('../automation_.workflows.$workflowId', {
      ...at(),
      params: { workflowId: 'wf_1' },
    })
    expect(out.href).toBe('/admin/settings/workflows/wf_1')
  })

  it('sends the index to the first page the viewer can open', async () => {
    const ctx = (permissions: string[], supportInbox: boolean) => ({
      ...at(),
      context: { permissions, settings: { featureFlags: { supportInbox } } },
    })
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.AI_CUSTOMER_MANAGE], false))).href
    ).toBe('/admin/settings/ai/setup')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.AI_TEAMMATE_MANAGE], false))).href
    ).toBe('/admin/settings/ai/setup')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.WORKFLOW_MANAGE], true))).href
    ).toBe('/admin/settings/workflows')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.WORKFLOW_MANAGE], false))).href
    ).toBe('/admin/settings')
  })
})

describe('retired AI settings URLs', () => {
  it.each<[keyof typeof MODULES, string, string]>([
    ['../settings.agent', '', '/admin/settings/ai/setup'],
    ['../settings.agent', '?tab=basics', '/admin/settings/ai/setup'],
    ['../settings.agent', '?tab=knowledge', '/admin/settings/ai/knowledge'],
    ['../settings.agent', '?tab=guidance', '/admin/settings/ai/guidance'],
    ['../settings.agent', '?tab=actions', '/admin/settings/ai/actions'],
    ['../settings.agent', '?tab=nope', '/admin/settings/ai/setup'],
    ['../settings.copilot', '', '/admin/settings/ai/setup'],
    ['../settings.copilot', '?tab=knowledge', '/admin/settings/ai/knowledge'],
    ['../settings.copilot', '?tab=guidance', '/admin/settings/ai/guidance'],
    ['../settings.copilot', '?tab=actions', '/admin/settings/ai/actions'],
    ['../settings.skills', '', '/admin/settings/ai/skills'],
    ['../settings.connectors', '', '/admin/settings/ai/actions'],
    ['../settings.connectors', '?oauth=error', '/admin/settings/ai/actions?oauth=error'],
    // The tab picks the page; the rest of the query travels with the visit.
    ['../settings.agent', '?tab=guidance&rule=r1', '/admin/settings/ai/guidance?rule=r1'],
  ])('%s%s lands on %s', async (module, search, target) => {
    const out = await redirectOf(module, at(search))
    expect(out.href).toBe(target)
  })

  it('moves a connector page, with its OAuth result, under Actions', async () => {
    const out = await redirectOf('../settings.connectors_.$connectorId', {
      ...at('?oauth=connected'),
      params: { connectorId: 'conn 1' },
    })
    expect(out.href).toBe('/admin/settings/ai/actions/conn%201?oauth=connected')
  })
})

describe('the Quackback AI hub', () => {
  async function hubTarget(permissions: string[], searchStr = '') {
    const { Route } = await import('../settings.ai')
    const beforeLoad = (
      Route as unknown as {
        options: { beforeLoad: (ctx: Record<string, unknown>) => Promise<void> }
      }
    ).options.beforeLoad
    try {
      await beforeLoad({ context: { permissions }, location: { searchStr } })
    } catch (thrown) {
      const { to, href } = (thrown as { options: { to?: string; href?: string } }).options
      return href ?? to
    }
    throw new Error('the hub did not redirect')
  }

  it('opens the first tab for a holder of either AI permission', async () => {
    expect(await hubTarget([PERMISSIONS.AI_CUSTOMER_MANAGE])).toBe('/admin/settings/ai/setup')
    expect(await hubTarget([PERMISSIONS.AI_TEAMMATE_MANAGE])).toBe('/admin/settings/ai/setup')
  })

  it('opens the tab an old ?tab= link names', async () => {
    expect(await hubTarget([PERMISSIONS.AI_TEAMMATE_MANAGE], '?tab=guidance')).toBe(
      '/admin/settings/ai/guidance'
    )
  })

  it('sends a viewer with no AI permission to the settings root', async () => {
    expect(await hubTarget([PERMISSIONS.MEMBER_VIEW])).toBe('/admin/settings')
  })
})
