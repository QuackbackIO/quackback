import { beforeEach, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { personalContext } from './personal-context'
import { connectorAdd } from '../ai-connectors-contract'
import {
  getConnector,
  changeConnector,
  registerConnector,
  setToken,
  refresh,
  remove,
  startConsent,
} from '../ai-connectors'
import { addGuidance, editGuidance, reorderGuidance, editSkill } from '../ai-library'
import {
  addSite,
  listSites,
  dismissNotice,
  siteSharing,
  pageSharing,
  removeSite,
  togglePage,
} from '../ai-web'

const operations = vi.hoisted(() => ({
  getConnector: vi.fn(),
  createConnector: vi.fn(),
  refreshConnector: vi.fn(),
  deleteConnector: vi.fn(),
  toConnectorDTO: vi.fn(),
  updateConnector: vi.fn(),
  startConnectorOAuth: vi.fn(),
  createGuidanceRule: vi.fn(),
  updateGuidanceRule: vi.fn(),
  reorderGuidanceRules: vi.fn(),
  updateSkill: vi.fn(),
  listWebsites: vi.fn(),
  addWebsiteFromUrl: vi.fn(),
  deleteWebsite: vi.fn(),
  setWebsiteAvailability: vi.fn(),
  setWebSourceAvailability: vi.fn(),
  setWebSourceEnabled: vi.fn(),
  listWebsiteDropNotices: vi.fn(),
  dismissWebsiteDropNotice: vi.fn(),
  recordAuditEvent: vi.fn(),
}))
vi.mock('../../assistant/connectors/connectors.service', () => operations)
vi.mock('../../assistant/connectors/connectors.health', () => operations)
vi.mock('../../assistant/connectors/oauth-provider', () => operations)
vi.mock('../../assistant/guidance.service', () => operations)
vi.mock('../../assistant/skills.service', () => operations)
vi.mock('../../assistant/web-source.service', () => operations)
vi.mock('../../assistant/website-drop-notices', () => operations)
vi.mock('@/lib/server/audit/log', async (original) => ({
  ...(await original<typeof import('@/lib/server/audit/log')>()),
  recordAuditEvent: operations.recordAuditEvent,
}))
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://workspace.example.test',
}))

const customer = { agent: true, copilot: false }
const internal = { agent: false, copilot: true }
const auth = personalContext(
  ['write:feedback', 'write:settings', 'write:access'],
  P.AI_TEAMMATE_MANAGE
)
const headers = new Headers()
const connector = createId('connector'),
  rule = createId('assistant_guidance'),
  website = createId('assistant_website'),
  page = createId('assistant_web_source')
type Guard = (current: AssistantAvailability, next?: AssistantAvailability) => void
beforeEach(() => vi.resetAllMocks())

it('returns a connector origin without its path, query or provider diagnostics', async () => {
  operations.getConnector.mockResolvedValue({ id: connector })
  operations.toConnectorDTO.mockReturnValue({
    id: connector,
    name: 'Example',
    url: 'https://example.test/service?q=demo',
    lastError: 'internal detail',
  })
  expect(await getConnector(connector)).toEqual({
    id: connector,
    name: 'Example',
    origin: 'https://example.test',
  })
})
it('uses the personal approver and assignment check for connector consent', async () => {
  const authorizationUrl = 'https://example.test/authorize'
  operations.startConnectorOAuth.mockResolvedValue({ authorizationUrl })
  await expect(
    startConsent({ ...auth, apiKey: { ...auth.apiKey, kind: 'workspace' } }, connector)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(operations.startConnectorOAuth).not.toHaveBeenCalled()
  expect(await startConsent(auth, connector)).toEqual({
    id: connector,
    authorizationUrl,
    expiresInSeconds: 600,
  })
  const [id, request, who, check] = operations.startConnectorOAuth.mock.calls[0]!
  expect(id).toBe(connector)
  expect(request.url).toBe('https://workspace.example.test/oauth/connector/callback')
  expect(who).toEqual({
    principalId: auth.scopePrincipalId,
    key: { id: auth.apiKey.id, prefix: auth.apiKey.keyPrefix },
  })
  expect(() => check(internal)).not.toThrow()
  expect(() => check(customer)).toThrow()
})
const connectorInput = connectorAdd.parse({
  name: 'Example',
  url: 'https://example.test/service',
  assignments: internal,
})

it('requires a personal key for each connector change before calling the service', async () => {
  const workspace: typeof auth = {
    ...auth,
    scopePrincipalId: undefined,
    apiKey: { ...auth.apiKey, kind: 'workspace' },
  }
  const actions = [
    () => registerConnector(workspace, connectorInput, headers),
    () => changeConnector(workspace, connector, { assignments: internal }, headers),
    () => setToken(workspace, connector, { bearerToken: 'synthetic' }, headers),
    () => refresh(workspace, connector, headers),
    () => remove(workspace, connector, headers),
  ]
  for (const action of actions) await expect(action()).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(operations.createConnector).not.toHaveBeenCalled()
  expect(operations.updateConnector).not.toHaveBeenCalled()
  expect(operations.refreshConnector).not.toHaveBeenCalled()
  expect(operations.deleteConnector).not.toHaveBeenCalled()
  expect(operations.recordAuditEvent).not.toHaveBeenCalled()
})

it('allows a Copilot manager to create a Copilot connector but rejects AI Agent assignments', async () => {
  const row = { ...connectorInput, id: connector }
  operations.createConnector.mockResolvedValue(row)
  operations.toConnectorDTO.mockReturnValue(row)
  for (const assignments of [customer, { agent: true, copilot: true }]) {
    await expect(
      registerConnector(auth, { ...connectorInput, assignments }, headers)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  }
  expect(operations.createConnector).not.toHaveBeenCalled()
  expect(operations.recordAuditEvent).not.toHaveBeenCalled()
  expect(await registerConnector(auth, connectorInput, headers)).toMatchObject({
    id: connector,
    assignments: internal,
    authorizationRequired: false,
  })
  expect(operations.createConnector).toHaveBeenCalledWith({
    ...connectorInput,
    createdByPrincipalId: auth.principalId,
  })
  expect(operations.recordAuditEvent).toHaveBeenCalledOnce()
})

it('checks both current and proposed connector and skill assignments under the service lock', async () => {
  const apply = (_id: string, _input: unknown, check: Guard) => check(customer, internal)
  operations.updateConnector.mockImplementation(apply)
  operations.updateSkill.mockImplementation(apply)
  await expect(
    changeConnector(auth, connector, { assignments: internal }, headers)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(
    editSkill(auth, createId('skill'), { assignments: internal }, headers)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(operations.recordAuditEvent).not.toHaveBeenCalled()
})
it('uses the managed audience by default and checks the new audience before creating guidance', async () => {
  const input = { name: 'Example', instruction: 'Use short sentences.' }
  operations.createGuidanceRule.mockImplementation(async (row) => ({
    ...row,
    id: rule,
    appliesWhen: null,
    enabled: true,
  }))
  await addGuidance(auth, input, headers)
  expect(operations.createGuidanceRule).toHaveBeenCalledExactlyOnceWith({
    ...input,
    availability: internal,
    createdById: auth.principalId,
  })
  await expect(
    addGuidance(auth, { ...input, availability: customer }, headers)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const readOnly = personalContext(['read:feedback'], P.AI_TEAMMATE_MANAGE)
  await expect(addGuidance(readOnly, input, headers)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(operations.createGuidanceRule).toHaveBeenCalledOnce()
})
it('checks current and proposed guidance assignments including each reordered item', async () => {
  operations.updateGuidanceRule.mockImplementation((_id, _input, check: Guard) => check(internal))
  operations.reorderGuidanceRules.mockImplementation((_ids, check: Guard) => {
    check(internal)
    check(customer)
  })
  await expect(editGuidance(auth, rule, { availability: customer }, headers)).rejects.toMatchObject(
    { code: 'FORBIDDEN' }
  )
  await expect(
    reorderGuidance(auth, { ruleIds: [rule, createId('assistant_guidance')] }, headers)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(operations.recordAuditEvent).not.toHaveBeenCalled()
})
it('rechecks the current audience for both the site and individual pages', async () => {
  const apply = (_id: string, _input: unknown, check: Guard) => check(customer)
  operations.setWebsiteAvailability.mockImplementation(apply)
  operations.setWebSourceAvailability.mockImplementation(apply)
  operations.setWebSourceEnabled.mockImplementation(apply)
  operations.deleteWebsite.mockImplementation((_id, check: Guard) => check(customer))
  await expect(siteSharing(auth, website, { availability: internal })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(pageSharing(auth, page, { availability: internal })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(togglePage(auth, page, { enabled: false })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  await expect(removeSite(auth, website)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(pageSharing(auth, page, { availability: customer })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  })
  expect(operations.setWebSourceAvailability).toHaveBeenCalledOnce()
})
it('omits page text and query strings and does not claim a seed page owned by a different site', async () => {
  const url = 'https://example.test/guide'
  const seedPage = {
    id: page,
    websiteId: website,
    url: url + '?q=test#section',
    text: 'Page text',
    availableToAgent: false,
    availableToCopilot: true,
  }
  operations.addWebsiteFromUrl
    .mockResolvedValueOnce({ websiteId: website, seedPage, queued: false })
    .mockResolvedValueOnce({ websiteId: createId('assistant_website'), seedPage, queued: true })
  const result = await addSite(auth, { url })
  expect(operations.addWebsiteFromUrl).toHaveBeenCalledWith({
    url,
    availability: internal,
    createdById: auth.principalId,
  })
  expect(result.seedPage).toMatchObject({ id: page, url, availability: internal })
  expect(result.seedPage).not.toHaveProperty('text')
  expect((await addSite(auth, { url })).seedPage).toBeNull()
})
it('limits the site result to display data and dismisses the matching active notice only', async () => {
  const site = 'example.test'
  operations.listWebsites.mockResolvedValue([
    {
      id: website,
      failedPages: [{ url: 'https://example.test/guide?q=test#part' }],
      diagnostics: 'internal',
    },
  ])
  operations.listWebsiteDropNotices.mockResolvedValue([
    { id: 'stored-identifier', site, holder: 'Team' },
  ])
  const result = await listSites()
  expect(result.websites[0]?.failedPages[0]?.url).toBe('https://example.test/guide')
  expect(result.websites[0]).not.toHaveProperty('diagnostics')
  const notice = result.notices[0]!.notice
  expect(notice).toMatch(/^[a-f0-9]{64}$/)
  await dismissNotice({ notice })
  expect(operations.dismissWebsiteDropNotice).toHaveBeenCalledExactlyOnceWith('stored-identifier')
  operations.listWebsiteDropNotices.mockResolvedValue([])
  await expect(dismissNotice({ notice })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(operations.dismissWebsiteDropNotice).toHaveBeenCalledOnce()
})
