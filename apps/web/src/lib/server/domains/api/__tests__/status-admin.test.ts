import { createId } from '@quackback/ids'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { personalContext } from './personal-context'
import { clearHistory, orderGroups, orderMonitors, overview, uptime } from '../status-admin'
import { groupOrder, incidentPatch, monitorOrder, resetHistory } from '../status-admin-contract'
import {
  unlinkIncident,
  incidentThreads,
  planIncidentReply,
  retryIncidentReplies,
} from '../incident-links'

const status = vi.hoisted(() => ({
  statusDashboard: vi.fn(),
  listStatusComponentGroupsWithComponents: vi.fn(),
  listUngroupedStatusComponents: vi.fn(),
  listStatusIncidentTemplates: vi.fn(),
  reorderStatusComponentGroups: vi.fn(),
  reorderStatusComponents: vi.fn(),
  clearStatusHistory: vi.fn(),
  getUptimeSeries: vi.fn(),
  apiWorkspaceId: vi.fn(),
  listIncidentLinks: vi.fn(),
  visibleConversationIds: vi.fn(),
  getLink: vi.fn(),
  assertConversationVisible: vi.fn(),
  unlinkConversation: vi.fn(),
  setPlannedReply: vi.fn(),
  retryLinkedReplies: vi.fn(),
}))
vi.mock('../../status', () => status)
vi.mock('../../status/status-dashboard', () => status)
vi.mock('../../status/status.incident-links', () => status)
vi.mock('../../status/status.conversation-link-writes', () => status)
vi.mock('../../status/status.linked-replies', () => status)
vi.mock('../../conversation/conversation-visibility', () => status)
vi.mock('../identity', () => status)

const auth = personalContext(['read:feedback', 'read:chat'])
const workspaceId = createId('workspace')
const group = createId('status_group')
const first = createId('status_component')
const second = createId('status_component')
const incident = createId('status_incident')

describe('Status management API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    status.apiWorkspaceId.mockResolvedValue(workspaceId)
    status.listStatusComponentGroupsWithComponents.mockResolvedValue([
      { id: group, components: [{ id: first }] },
    ])
    status.listUngroupedStatusComponents.mockResolvedValue([{ id: second }])
  })

  it('checks the linked conversation for the current caller before removing the link', async () => {
    const id = createId('status_link'),
      conversationId = createId('conversation')
    status.getLink.mockResolvedValue({ id, conversationId })
    status.unlinkConversation.mockResolvedValue({ ok: true })
    status.assertConversationVisible.mockRejectedValueOnce(new Error('Conversation unavailable'))
    await expect(unlinkIncident(auth, id)).rejects.toThrow('Conversation unavailable')
    expect(status.assertConversationVisible).toHaveBeenCalledWith(
      conversationId,
      expect.objectContaining({ scopePrincipalId: auth.scopePrincipalId })
    )
    expect(status.unlinkConversation).not.toHaveBeenCalled()
    expect(await unlinkIncident(auth, id)).toEqual({ linkId: id })
    expect(status.unlinkConversation).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('requires confirmation for this workspace before clearing its history', async () => {
    expect(resetHistory.safeParse({ workspaceId: 'yes' }).success).toBe(false)
    await expect(clearHistory({ workspaceId: createId('workspace') })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    })
    expect(status.clearStatusHistory).not.toHaveBeenCalled()
    await clearHistory({ workspaceId })
    expect(status.clearStatusHistory).toHaveBeenCalledOnce()
  })

  it('accepts both grouped and standalone monitors and preserves their order', async () => {
    const ids = [second, first]
    expect(await orderMonitors(monitorOrder.parse({ monitorIds: ids }))).toEqual({ ids })
    expect(status.reorderStatusComponents).toHaveBeenCalledWith(ids)
    await orderGroups({ groupIds: [group] })
    expect(status.reorderStatusComponentGroups).toHaveBeenCalledWith([group])
  })

  it('refuses duplicate and unavailable records before updating positions', async () => {
    expect(groupOrder.safeParse({ groupIds: [group, group] }).success).toBe(false)
    expect(monitorOrder.safeParse({ monitorIds: [first, first] }).success).toBe(false)
    await expect(orderGroups({ groupIds: [createId('status_group')] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(
      orderMonitors({ monitorIds: [first, createId('status_component')] })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(status.reorderStatusComponents).not.toHaveBeenCalled()
    expect(status.reorderStatusComponentGroups).not.toHaveBeenCalled()
  })

  it('checks the uptime window and reports an unavailable monitor', async () => {
    const request = (days: number) =>
      uptime(auth, first, new URL('https://status.example.test/?days=' + days))
    await expect(request(366)).rejects.toThrow()
    await expect(request(0)).rejects.toThrow()
    expect(status.getUptimeSeries).not.toHaveBeenCalled()
    status.getUptimeSeries.mockResolvedValue([])
    await expect(request(365)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(status.getUptimeSeries).toHaveBeenCalledWith(
      expect.objectContaining({ scopePrincipalId: auth.scopePrincipalId }),
      [first],
      365,
      { admin: true }
    )
  })

  it('rejects contradictory component states in a single incident update', () => {
    expect(
      incidentPatch.safeParse({
        affectedComponents: [
          { componentId: first, componentStatus: 'operational' },
          { componentId: first, componentStatus: 'major_outage' },
        ],
      }).success
    ).toBe(false)
  })

  it('shows a publishing queue without monitor diagnostics or recipient addresses', async () => {
    const monitor = { id: first, name: 'Catalog', status: 'operational', state: 'up', since: null }
    const decision = {
      downtimeId: createId('status_downtime'),
      componentId: first,
      name: 'Catalog',
      startedAt: null,
      postAt: null,
      postBlockedReason: null,
      recipients: 3,
    }
    const outage = {
      id: incident,
      title: 'Delayed',
      kind: 'incident',
      status: 'monitoring',
      impact: 'minor',
    }
    status.statusDashboard.mockResolvedValue({
      monitors: [
        { ...monitor, url: 'https://internal.example.test', lastError: 'internal details' },
      ],
      decisions: [{ ...decision, recipientEmails: ['alerts@example.test'] }],
      activeIncidents: [{ ...outage, internalNotes: 'internal details' }],
      liveMaintenance: [],
      upcomingMaintenance: [],
      recentIncidents: [],
    })
    const result = await overview(auth)
    expect(result.monitors).toEqual([monitor])
    expect(result.decisions).toEqual([decision])
    expect(result.activeIncidents).toEqual([outage])
  })

  it('lists only visible conversations and omits the global link count', async () => {
    const visible = createId('conversation')
    const other = createId('conversation')
    status.visibleConversationIds.mockResolvedValue(new Set([visible]))
    status.listIncidentLinks.mockImplementation(async (_, filter) => {
      const ids = [visible, other]
      const allowed = await filter(ids)
      return {
        target: { id: incident, linkedCount: 2 },
        conversations: ids.filter((id) => allowed.has(id)),
      }
    })
    expect(await incidentThreads(auth, incident)).toEqual({
      target: { id: incident },
      conversations: [visible],
    })
    expect(status.visibleConversationIds).toHaveBeenCalledWith(
      [visible, other],
      expect.objectContaining({ principalType: 'service', scopePrincipalId: auth.scopePrincipalId })
    )
  })

  it('requires a personal author for shared replies and distinguishes a resolved incident', async () => {
    const workspace = { ...auth, apiKey: { ...auth.apiKey, kind: 'workspace' as const } }
    await expect(
      planIncidentReply(workspace, incident, { body: 'Resolved' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(retryIncidentReplies(workspace, incident)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(status.setPlannedReply).not.toHaveBeenCalled()
    expect(status.retryLinkedReplies).not.toHaveBeenCalled()
    status.setPlannedReply.mockResolvedValue({ ok: true })
    await expect(planIncidentReply(auth, incident, { body: 'Resolved' })).resolves.toEqual({
      planned: true,
    })
    expect(status.setPlannedReply).toHaveBeenCalledWith({
      target: { incidentId: incident },
      body: 'Resolved',
      by: auth.scopePrincipalId,
    })
    status.retryLinkedReplies.mockResolvedValue({ ok: false, reason: 'not_resolved' })
    await expect(retryIncidentReplies(auth, incident)).rejects.toMatchObject({ code: 'CONFLICT' })
  })
})
