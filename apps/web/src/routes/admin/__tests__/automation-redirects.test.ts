import { describe, expect, it } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'

type BeforeLoad = (ctx: Record<string, unknown>) => unknown

const MODULES = {
  '../automation.workflows': () => import('../automation.workflows'),
  '../automation.performance': () => import('../automation.performance'),
  '../automation_.workflows.$workflowId': () => import('../automation_.workflows.$workflowId'),
  '../automation.index': () => import('../automation.index'),
  '../automation.$': () => import('../automation.$'),
  '../settings.$': () => import('../settings.$'),
} as const

/** What a route's beforeLoad throws: a redirect's options, or a not-found. */
async function thrownBy(module: keyof typeof MODULES, ctx: Record<string, unknown>) {
  const { Route } = (await MODULES[module]()) as {
    Route: { options: { beforeLoad: BeforeLoad } }
  }
  try {
    await Route.options.beforeLoad(ctx)
  } catch (thrown) {
    return thrown as { options?: { href?: string; to?: string }; isNotFound?: boolean }
  }
  throw new Error(`${module} did not redirect`)
}

async function redirectOf(module: keyof typeof MODULES, ctx: Record<string, unknown>) {
  const thrown = await thrownBy(module, ctx)
  if (!thrown.options) throw new Error(`${module} threw no redirect`)
  return thrown.options
}

const at = (searchStr = '') => ({ location: { searchStr } })
/** A visit to a path under a catch-all route. */
const visit = (path: string, searchStr = '') => ({ ...at(searchStr), params: { _splat: path } })

describe('retired /admin/automation URLs', () => {
  it.each<[string, string]>([
    ['agent', '/admin/settings/agent'],
    ['assistant', '/admin/settings/agent'],
    ['copilot', '/admin/settings/copilot'],
    ['skills', '/admin/settings/skills'],
    ['connectors', '/admin/settings/connectors'],
    ['connectors/conn 1', '/admin/settings/connectors/conn%201'],
  ])(
    '/admin/automation/%s goes to its old settings URL, %s, with the query',
    async (path, target) => {
      expect((await redirectOf('../automation.$', visit(path, '?tab=guidance'))).href).toBe(
        `${target}?tab=guidance`
      )
    }
  )

  it('and from there the settings catch-all lands on the tab', async () => {
    const { href } = await redirectOf('../automation.$', visit('assistant', '?tab=guidance'))
    const [path, search] = href!.replace('/admin/settings/', '').split('?')
    expect((await redirectOf('../settings.$', visit(path!, `?${search}`))).href).toBe(
      '/admin/settings/ai/training#guidance'
    )
  })

  it('answers not found for any other path', async () => {
    expect((await thrownBy('../automation.$', visit('nope'))).isNotFound).toBe(true)
    expect((await thrownBy('../automation.$', visit('agent/extra'))).isNotFound).toBe(true)
  })

  it('keeps the query string of the pages that did not move into Quackback AI', async () => {
    expect((await redirectOf('../automation.workflows', at('?tab=guidance'))).href).toBe(
      '/admin/settings/workflows?tab=guidance'
    )
    expect((await redirectOf('../automation.performance', at('?tab=guidance'))).href).toBe(
      '/admin/analytics?section=ai'
    )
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
    ).toBe('/admin/settings/agent')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.AI_TEAMMATE_MANAGE], false))).href
    ).toBe('/admin/settings/copilot')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.WORKFLOW_MANAGE], true))).href
    ).toBe('/admin/settings/workflows')
    expect(
      (await redirectOf('../automation.index', ctx([PERMISSIONS.WORKFLOW_MANAGE], false))).href
    ).toBe('/admin/settings')
  })
})

describe('retired AI settings URLs', () => {
  it.each<[string, string, string]>([
    ['agent', '', '/admin/settings/ai/setup'],
    ['agent', '?tab=basics', '/admin/settings/ai/setup'],
    ['agent', '?tab=knowledge', '/admin/settings/ai/training#sources'],
    ['agent', '?tab=guidance', '/admin/settings/ai/training#guidance'],
    ['agent', '?tab=actions', '/admin/settings/ai/actions'],
    ['agent', '?tab=nope', '/admin/settings/ai/setup'],
    ['copilot', '', '/admin/settings/ai/setup'],
    ['copilot', '?tab=knowledge', '/admin/settings/ai/training#sources'],
    ['copilot', '?tab=guidance', '/admin/settings/ai/training#guidance'],
    ['copilot', '?tab=actions', '/admin/settings/ai/actions'],
    ['skills', '', '/admin/settings/ai/skills'],
    ['connectors', '', '/admin/settings/ai/actions'],
    ['connectors', '?oauth=error', '/admin/settings/ai/actions?oauth=error'],
    // The tab picks the page; the rest of the query travels with the visit.
    ['agent', '?tab=guidance&rule=r1', '/admin/settings/ai/training?rule=r1#guidance'],
  ])('/admin/settings/%s%s lands on %s', async (path, search, target) => {
    expect((await redirectOf('../settings.$', visit(path, search))).href).toBe(target)
  })

  it.each<[string, string, string]>([
    // Knowledge and Guidance became sections of the one Training page.
    ['ai/knowledge', '', '/admin/settings/ai/training#sources'],
    ['ai/knowledge', '?view=documents', '/admin/settings/ai/training#documents'],
    ['ai/knowledge', '?view=websites', '/admin/settings/ai/training#websites'],
    // Snippets are called Q&A now.
    ['ai/knowledge', '?view=snippets', '/admin/settings/ai/training#qa'],
    ['ai/knowledge', '?view=sources', '/admin/settings/ai/training#sources'],
    ['ai/knowledge', '?view=nope', '/admin/settings/ai/training#sources'],
    ['ai/knowledge', '?view=documents&x=1', '/admin/settings/ai/training?x=1#documents'],
    ['ai/guidance', '', '/admin/settings/ai/training#guidance'],
    ['ai/guidance', '?rule=r1', '/admin/settings/ai/training?rule=r1#guidance'],
  ])('/admin/settings/%s%s lands on the Training section, %s', async (path, search, target) => {
    expect((await redirectOf('../settings.$', visit(path, search))).href).toBe(target)
  })

  it('moves a connector page, with its OAuth result, under Actions', async () => {
    const out = await redirectOf('../settings.$', visit('connectors/conn 1', '?oauth=connected'))
    expect(out.href).toBe('/admin/settings/ai/actions/conn%201?oauth=connected')
  })

  it('answers not found for any other settings path', async () => {
    expect((await thrownBy('../settings.$', visit('nope'))).isNotFound).toBe(true)
    expect((await thrownBy('../settings.$', visit('skills/x'))).isNotFound).toBe(true)
    expect((await thrownBy('../settings.$', visit('ai/nope'))).isNotFound).toBe(true)
    expect((await thrownBy('../settings.$', visit('ai/knowledge/x'))).isNotFound).toBe(true)
  })
})

describe('the Quackback AI hub', () => {
  it('opens Setup, the first tab, which every tab shares its gate with', async () => {
    expect((await redirectOf('../settings.$', visit('ai'))).href).toBe('/admin/settings/ai/setup')
    // An old ?tab= link opens that tab.
    expect((await redirectOf('../settings.$', visit('ai', '?tab=guidance'))).href).toBe(
      '/admin/settings/ai/training#guidance'
    )
    expect((await redirectOf('../settings.$', visit('ai', '?tab=knowledge'))).href).toBe(
      '/admin/settings/ai/training#sources'
    )
    // Setup is the first tab any viewer can open only while no tab has a narrower gate.
    const { buildAiModule } = await import('@/lib/shared/settings-nav-sections')
    const [setup, ...rest] = buildAiModule().pages
    expect(setup!.to).toBe('/admin/settings/ai/setup')
    for (const page of rest) expect(page.gate, page.to).toEqual(setup!.gate)
  })
})
