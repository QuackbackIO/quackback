import { expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { DEFAULT_PORTAL_CONFIG } from '../settings.types'
import { auditPortalAccess } from '../portal-audit'

const record = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: record }))

it('audits each changed access field once and ignores ordering on a repeat save', async () => {
  const actor = { type: 'user' as const }
  const headers = new Headers()
  const access = {
    visibility: 'private' as const,
    allowedDomains: ['a.example.test', 'b.example.test'],
    widgetSignIn: true,
    allowedSegmentIds: [createId('segment'), createId('segment')],
  }
  await auditPortalAccess(DEFAULT_PORTAL_CONFIG, access, actor, headers)
  expect(record.mock.calls.map(([row]) => row.event).sort()).toEqual([
    'portal.allowed_domains.changed',
    'portal.allowed_segments.changed',
    'portal.visibility.changed',
    'portal.widget_signin.changed',
  ])
  expect(record).toHaveBeenCalledWith({
    event: 'portal.visibility.changed',
    actor,
    headers,
    target: { type: 'settings', id: 'portal-config' },
    before: { visibility: 'public' },
    after: { visibility: 'private' },
  })
  await auditPortalAccess(
    { ...DEFAULT_PORTAL_CONFIG, access },
    {
      ...access,
      allowedDomains: [...access.allowedDomains].reverse(),
      allowedSegmentIds: [...access.allowedSegmentIds].reverse(),
    },
    actor,
    headers
  )
  expect(record).toHaveBeenCalledTimes(4)
})
