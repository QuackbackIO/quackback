/** Drive each AI endpoint through the production auth helpers. Route
 * tests stop at the API services, which have separate database fixtures. */
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { Route as agent } from '@/routes/api/v1/ai/agent/index'
import { Route as deployment } from '@/routes/api/v1/ai/agent/deployment'
import { Route as copilot } from '@/routes/api/v1/ai/copilot/index'
import { Route as connectors } from '@/routes/api/v1/ai/connectors/index'
import { Route as connector } from '@/routes/api/v1/ai/connectors/$connectorId'
import { Route as consent } from '@/routes/api/v1/ai/connectors/$connectorId.authorize'
import { Route as refresh } from '@/routes/api/v1/ai/connectors/$connectorId.refresh'
import { Route as token } from '@/routes/api/v1/ai/connectors/$connectorId.token'
import { Route as rules } from '@/routes/api/v1/ai/guidance/index'
import { Route as rule } from '@/routes/api/v1/ai/guidance/$guidanceId'
import { Route as stats } from '@/routes/api/v1/ai/guidance/stats'
import { Route as order } from '@/routes/api/v1/ai/guidance/order'
import { Route as tools } from '@/routes/api/v1/ai/tools/index'
import { Route as skills } from '@/routes/api/v1/ai/skills/index'
import { Route as skill } from '@/routes/api/v1/ai/skills/$skillId'
import { Route as pages } from '@/routes/api/v1/ai/pages/index'
import { Route as page } from '@/routes/api/v1/ai/pages/$webPageId'
import { Route as pageSharing } from '@/routes/api/v1/ai/pages/$webPageId.availability'
import { Route as toggle } from '@/routes/api/v1/ai/pages/$webPageId.enabled'
import { Route as sites } from '@/routes/api/v1/ai/websites/index'
import { Route as site } from '@/routes/api/v1/ai/websites/$websiteId'
import { Route as siteSharing } from '@/routes/api/v1/ai/websites/$websiteId.availability'
import { Route as sync } from '@/routes/api/v1/ai/websites/$websiteId.sync'
import { Route as notices } from '@/routes/api/v1/ai/websites/notices/dismiss'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
const service = vi.hoisted(() => ({
  readAgent: vi.fn(),
  configureAgent: vi.fn(),
  readCopilot: vi.fn(),
  configureCopilot: vi.fn(),
  deployment: vi.fn(),
  deploy: vi.fn(),
  listConnectors: vi.fn(),
  getConnector: vi.fn(),
  changeConnector: vi.fn(),
  remove: vi.fn(),
  setToken: vi.fn(),
  startConsent: vi.fn(),
  refresh: vi.fn(),
  registerConnector: vi.fn(),
  listGuidance: vi.fn(),
  addGuidance: vi.fn(),
  editGuidance: vi.fn(),
  removeGuidance: vi.fn(),
  guidanceStats: vi.fn(),
  reorderGuidance: vi.fn(),
  aiTools: vi.fn(),
  listSkills: vi.fn(),
  addSkill: vi.fn(),
  skill: vi.fn(),
  editSkill: vi.fn(),
  removeSkill: vi.fn(),
  listSites: vi.fn(),
  addSite: vi.fn(),
  syncSite: vi.fn(),
  removeSite: vi.fn(),
  siteSharing: vi.fn(),
  dismissNotice: vi.fn(),
  listPages: vi.fn(),
  pageSharing: vi.fn(),
  togglePage: vi.fn(),
  removePage: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: lookup.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: lookup.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../ai-settings', () => service)
vi.mock('../ai-connectors', () => service)
vi.mock('../ai-library', () => service)
vi.mock('../ai-web', () => service)

const customer = [P.AI_CUSTOMER_MANAGE] as const
const team = [P.AI_TEAMMATE_MANAGE] as const
const either = [...customer, ...team] as const
const read = ['read:feedback'] as const
const write = ['write:feedback'] as const
const review = [...read, 'read:settings'] as const
const configure = [...write, 'write:settings'] as const
const manage = [...configure, 'write:access'] as const
const params = {
  connectorId: createId('connector'),
  guidanceId: createId('assistant_guidance'),
  skillId: createId('skill'),
  webPageId: createId('assistant_web_source'),
  websiteId: createId('assistant_website'),
}
const assign = { availability: { agent: true, copilot: false } }
const enabled = { enabled: true }
const routes = [
  [agent, 'GET', 'readAgent', review, customer],
  [agent, 'PATCH', 'configureAgent', configure, customer, { expectedRevision: 1, handoff: true }],
  [deployment, 'GET', 'deployment', review, customer],
  [
    deployment,
    'PUT',
    'deploy',
    configure,
    customer,
    { enabled: true, respond: false, expected: { enabled: true, respond: true } },
  ],
  [copilot, 'GET', 'readCopilot', review, team],
  [copilot, 'PATCH', 'configureCopilot', configure, team, { expectedRevision: 1, qa: true }],
  [connectors, 'GET', 'listConnectors', review, either],
  [
    connectors,
    'POST',
    'registerConnector',
    manage,
    either,
    { name: 'Demo', url: 'https://example.test/service' },
  ],
  [connector, 'GET', 'getConnector', review, either],
  [connector, 'PATCH', 'changeConnector', manage, either, enabled],
  [connector, 'DELETE', 'remove', manage, either],
  [consent, 'POST', 'startConsent', manage, either],
  [refresh, 'POST', 'refresh', manage, either],
  [token, 'PUT', 'setToken', manage, either, { bearerToken: 'synthetic' }],
  [rules, 'GET', 'listGuidance', read, either],
  [rules, 'POST', 'addGuidance', write, either, { name: 'Policy', instruction: 'Cite the guide.' }],
  [rule, 'PATCH', 'editGuidance', write, either, enabled],
  [rule, 'DELETE', 'removeGuidance', write, either],
  [stats, 'GET', 'guidanceStats', read, either],
  [order, 'PUT', 'reorderGuidance', write, either, { ruleIds: [params.guidanceId] }],
  [tools, 'GET', 'aiTools', read, either],
  [skills, 'GET', 'listSkills', read, either],
  [
    skills,
    'POST',
    'addSkill',
    write,
    either,
    { name: 'Summary', whenToUse: 'On request', instructions: 'Summarize' },
  ],
  [skill, 'GET', 'skill', read, either],
  [skill, 'PATCH', 'editSkill', write, either, enabled],
  [skill, 'DELETE', 'removeSkill', write, either],
  [sites, 'GET', 'listSites', read, either],
  [sites, 'POST', 'addSite', write, either, { url: 'https://example.test/guide' }],
  [site, 'DELETE', 'removeSite', write, either],
  [sync, 'POST', 'syncSite', write, either],
  [siteSharing, 'PUT', 'siteSharing', write, either, assign],
  [notices, 'POST', 'dismissNotice', write, either, { notice: 'a'.repeat(64) }],
  [pages, 'GET', 'listPages', read, either],
  [page, 'DELETE', 'removePage', write, either],
  [pageSharing, 'PUT', 'pageSharing', write, either, assign],
  [toggle, 'PUT', 'togglePage', write, either, enabled],
] as const
type Handler = (event: { request: Request; params: typeof params }) => Promise<Response>
beforeEach(() => vi.resetAllMocks())
for (const [route, method, name, scopes, permissions, body] of routes) {
  const handler = (
    route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
  ).options.server.handlers[method]!
  const run = (grants: readonly ApiKeyScope[], held: PermissionKey) => {
    const auth = personalContext([...grants], held)
    lookup.key.mockResolvedValueOnce(auth.apiKey)
    lookup.authority.mockResolvedValueOnce(auth)
    service[name].mockResolvedValue({ data: [], pagination: { hasMore: false, cursor: null } })
    const request = new Request('https://workspace.example.test/api/v1/ai/' + name, {
      method,
      headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return handler({ request, params })
  }
  describe(method + ' ' + name, () => {
    for (const permission of [...either, P.SETTINGS_MANAGE]) {
      const allowed = permissions.some((p) => p === permission)
      it((allowed ? 'allows ' : 'refuses ') + permission, async () => {
        const response = await run(scopes, permission)
        if (allowed) expect(response.ok).toBe(true)
        else expect(response.status).toBe(403)
        expect(service[name]).toHaveBeenCalledTimes(allowed ? 1 : 0)
      })
    }
    for (const required of scopes) {
      it('requires ' + required, async () => {
        expect(
          (
            await run(
              scopes.filter((s) => s !== required),
              permissions[0]
            )
          ).status
        ).toBe(403)
        expect(service[name]).not.toHaveBeenCalled()
      })
    }
  })
}
