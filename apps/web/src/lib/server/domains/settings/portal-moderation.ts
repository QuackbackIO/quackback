import type { z } from 'zod'
import type { moderationDefaultSchema } from '@/lib/shared/schemas/portal-moderation'
import { recordAuditEvent, type AuditActor } from '@/lib/server/audit/log'
import { getPortalConfig, updatePortalConfig } from './settings.service'
import { withEmailSwitchAudit } from './settings.email-switches'

export async function changeModeration(
  data: z.infer<typeof moderationDefaultSchema>,
  actor: AuditActor
) {
  const before = await getPortalConfig('fresh')
  const updated = await withEmailSwitchAudit(
    { auditActor: actor },
    ['feedback.moderation_decision'],
    () => updatePortalConfig({ moderationDefault: data })
  )
  await recordAuditEvent({
    event: 'moderation.default.changed',
    actor,
    target: { type: 'settings', id: 'portal-config' },
    before: { moderationDefault: before.moderationDefault },
    after: { moderationDefault: updated.moderationDefault },
  })
  return { moderationDefault: updated.moderationDefault }
}
