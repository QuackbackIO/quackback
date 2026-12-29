import { describe, expect, it } from 'vitest'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { syncPermissions } from '@/lib/server/integrations/sync-permissions'
import { assertSettingsScope } from '../../settings-registry/http'
import { assertCanSubscribeToEvents } from '../../webhooks/webhook-event-access'
import { assertCredentialCanChangeAiItem } from '../ai-knowledge'
import {
  assertApiPermissions,
  assertApiReadAccess,
  assertApiScope,
  assertApiWriteAccess,
} from '../auth'
import { checkSync } from '../integrations'
import { handleDomainError } from '../responses'
import { personalContext } from './personal-context'

describe('access requirements in API errors', () => {
  const auth = personalContext(['read:feedback'])
  const webhook = { reason: 'WEBHOOK_EVENT_NOT_ALLOWED' }

  it.each([
    ['scope', () => assertApiScope(auth, 'read:chat'), { requiredScope: 'read:chat' }],
    [
      'settings',
      () => assertSettingsScope(auth, 'write:settings'),
      { requiredScope: 'write:settings' },
    ],
    [
      'permission',
      () => assertApiPermissions(auth, [P.STATUS_MANAGE]),
      { requiredPermission: 'status.manage' },
    ],
    [
      'read',
      () => assertApiReadAccess(auth, 'read:feedback', [P.STATUS_VIEW]),
      { requiredPermission: 'status.view' },
    ],
    [
      'write',
      () => assertApiWriteAccess(personalContext(['write:feedback']), [P.STATUS_MANAGE]),
      { requiredPermission: 'status.manage' },
    ],
    [
      'event scope',
      () =>
        assertCanSubscribeToEvents(['ticket.created'], {
          scopes: ['read:feedback'],
          permissions: [],
        }),
      { ...webhook, requiredScope: 'read:chat' },
    ],
    [
      'event permission',
      () =>
        assertCanSubscribeToEvents(['ticket.created'], {
          scopes: ['read:chat'],
          permissions: [P.TICKET_VIEW],
        }),
      { ...webhook, requiredPermission: 'ticket.view_all' },
    ],
    [
      'knowledge',
      () =>
        assertCredentialCanChangeAiItem(new Set([P.AI_TEAMMATE_MANAGE]), null, {
          agent: true,
          copilot: false,
        }),
      { requiredScope: 'write:feedback', requiredPermission: 'ai.customer.manage' },
    ],
    [
      'shared scope',
      () => assertCredentialCanChangeAiItem(new Set(), null, null),
      { requiredScope: 'write:feedback' },
    ],
    [
      'label sync without permission',
      () => checkSync(personalContext(['write:feedback']), { labelToPost: { enabled: true } }),
      { requiredPermission: 'post.create' },
    ],
    [
      'label sync without scope',
      () =>
        checkSync(personalContext(['read:feedback'], P.POST_CREATE), {
          labelToPost: { enabled: true },
        }),
      { requiredPermission: 'post.create', requiredScope: 'write:feedback' },
    ],
    [
      'status sync without permission',
      () =>
        checkSync(
          personalContext(
            ['write:feedback', 'write:chat'],
            ...syncPermissions.filter((p) => p !== P.TICKET_VIEW_ALL)
          ),
          { statusSyncEnabled: true }
        ),
      { requiredPermission: 'ticket.view_all' },
    ],
    [
      'status sync without scope',
      () =>
        checkSync(personalContext(['write:feedback', 'read:chat'], ...syncPermissions), {
          statusSyncEnabled: true,
        }),
      { requiredPermission: 'ticket.set_status', requiredScope: 'write:chat' },
    ],
    [
      'alternative permissions',
      () => assertApiReadAccess(auth, 'read:feedback', [P.STATUS_VIEW, P.STATUS_MANAGE]),
      undefined,
    ],
  ] as const)('reports only the specific requirements for %s', async (_label, check, details) => {
    const response = await Promise.resolve().then(check).catch(handleDomainError)
    expect(response?.status).toBe(403)
    expect((await response?.json()).error.details).toEqual(details)
  })
})
