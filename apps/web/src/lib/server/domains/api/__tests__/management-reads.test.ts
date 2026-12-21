/** Pin the actual read handlers alongside the policy inventory.
 * Only the application services and credential lookup are replaced.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { ALL_PERMISSIONS, PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as widgetInstall } from '@/routes/api/v1/widget/install'
import { Route as policy } from '@/routes/api/v1/boards/$boardId.access'
import { Route as moderation } from '@/routes/api/v1/moderation/default'
import { Route as portalAccess } from '@/routes/api/v1/portal/access'
import { Route as branding } from '@/routes/api/v1/portal/appearance'
import { Route as invitations } from '@/routes/api/v1/portal/invitations'
import { Route as audience } from '@/routes/api/v1/posts/$postId.status-audience'
import { Route as owners } from '@/routes/api/v1/posts/owners'
import { Route as summary } from '@/routes/api/v1/status/overview'
import { Route as templates } from '@/routes/api/v1/status/templates/index'
import { Route as groups } from '@/routes/api/v1/status/groups/index'
import { Route as uptime } from '@/routes/api/v1/status/monitors/$monitorId.uptime'
import { Route as linkable } from '@/routes/api/v1/status/incidents/linkable'
import { Route as linked } from '@/routes/api/v1/conversations/$conversationId.incident'
import { Route as downtime } from '@/routes/api/v1/status/downtimes/$downtimeId.conversations'
import { Route as incident } from '@/routes/api/v1/status/incidents/$incidentId.conversations'

const calls = vi.hoisted(() => ({
  installStatus: vi.fn(),
  readBoardPolicy: vi.fn(),
  getModeration: vi.fn(),
  getPortalAccess: vi.fn(),
  appearance: vi.fn(),
  portalInvites: vi.fn(),
  recipients: vi.fn(),
  owners: vi.fn(),
  overview: vi.fn(),
  listTemplates: vi.fn(),
  monitorGroups: vi.fn(),
  uptime: vi.fn(),
  linkable: vi.fn(),
  conversationIncident: vi.fn(),
  downtimeThreads: vi.fn(),
  incidentThreads: vi.fn(),
}))
vi.mock('../feedback-actions', () => calls)
vi.mock('../board-policy', () => calls)
vi.mock('../portal', () => calls)
vi.mock('../post-review', () => calls)
vi.mock('../status-admin', () => calls)
vi.mock('../incident-links', () => calls)

const params = {
  boardId: createId('board'),
  postId: createId('post'),
  conversationId: createId('conversation'),
  monitorId: createId('status_component'),
  incidentId: createId('status_incident'),
  downtimeId: createId('status_downtime'),
}
const feedback = ['read:feedback'] as const
const access = ['read:settings', 'read:access'] as const
const chat = ['read:feedback', 'read:chat'] as const
const both = [P.STATUS_PAGE_PUBLISH, P.CONVERSATION_VIEW] as const
const routes = [
  [widgetInstall, 'installStatus', feedback, []],
  [policy, 'readBoardPolicy', ['read:access'], [P.BOARD_MANAGE]],
  [moderation, 'getModeration', feedback, [P.SETTINGS_MODERATION]],
  [portalAccess, 'getPortalAccess', access, [P.SETTINGS_MANAGE]],
  [branding, 'appearance', ['read:settings'], [P.SETTINGS_BRANDING]],
  [invitations, 'portalInvites', access, [P.SETTINGS_MANAGE]],
  [audience, 'recipients', feedback, [P.POST_VIEW_PRIVATE, P.POST_SET_STATUS]],
  [owners, 'owners', feedback, [P.POST_SET_OWNER]],
  [summary, 'overview', feedback, [P.STATUS_PAGE_PUBLISH]],
  [templates, 'listTemplates', feedback, [P.STATUS_PAGE_PUBLISH]],
  [groups, 'monitorGroups', feedback, [P.STATUS_PAGE_MANAGE]],
  [uptime, 'uptime', feedback, [P.STATUS_PAGE_MANAGE]],
  [linkable, 'linkable', feedback, [P.STATUS_PAGE_PUBLISH]],
  [linked, 'conversationIncident', chat, both],
  [downtime, 'downtimeThreads', chat, both],
  [incident, 'incidentThreads', chat, both],
] as const

beforeEach(() => vi.resetAllMocks())
for (const [route, operation, scopes, permissions] of routes) {
  describe('GET ' + operation, () => {
    const call = (grants: readonly ApiKeyScope[], held: readonly PermissionKey[]) =>
      requestAs(route, personalContext([...grants], ...held), { path: operation, params })
    it('reaches the service with the documented grants', async () => {
      calls[operation].mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false } })
      expect((await call(scopes, permissions)).status).toBe(200)
      expect(calls[operation]).toHaveBeenCalledOnce()
    })
    for (const scope of scopes)
      it('requires ' + scope, async () => {
        expect(
          (
            await call(
              scopes.filter((s) => s !== scope),
              permissions
            )
          ).status
        ).toBe(403)
        expect(calls[operation]).not.toHaveBeenCalled()
      })
    // Give the caller every other permission so a broader alternative would be visible.
    for (const permission of permissions)
      it('requires ' + permission, async () => {
        expect(
          (
            await call(
              scopes,
              ALL_PERMISSIONS.filter((p) => p !== permission)
            )
          ).status
        ).toBe(403)
        expect(calls[operation]).not.toHaveBeenCalled()
      })
  })
}
