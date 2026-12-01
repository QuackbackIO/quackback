import {
  setDefaultFromResolver,
  setDefaultFromShared,
  setEmailBrandingResolver,
  setEmailLogSink,
  setEmailPoweredByResolver,
  setEmailPurposeGate,
  setSesTenantHooks,
  getEmailProvider,
  type EmailLogSinkEntry,
  type EmailPurposeId,
} from '@quackback/email'
import type { ConversationId, PostId, TicketId } from '@quackback/ids'
import { db, emailLog } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { bareMessageId } from './email-log.query'
import { resolveWorkspaceEmailBranding } from './email-branding'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'

const log = logger.child({ component: 'email-log' })

const SUBJECT_MAX = 500

async function writeOutbound(entry: EmailLogSinkEntry): Promise<void> {
  try {
    await db.insert(emailLog).values({
      direction: entry.direction,
      emailType: entry.emailType,
      provider: entry.provider,
      messageId: entry.messageId ? bareMessageId(entry.messageId) : null,
      providerMessageId: entry.providerMessageId ? bareMessageId(entry.providerMessageId) : null,
      address: entry.to,
      subject: entry.subject.slice(0, SUBJECT_MAX),
      status: entry.status,
      error: entry.error ?? null,
      billable: entry.billable,
      conversationId: (entry.conversationId as ConversationId | null) ?? null,
      ticketId: (entry.ticketId as TicketId | null) ?? null,
      postId: (entry.postId as PostId | null) ?? null,
      purpose: entry.purpose ?? null,
    })
  } catch (err) {
    log.warn({ err, email_type: entry.emailType, status: entry.status }, 'email log write failed')
  }
}

let registered = false

/**
 * Log a send the workspace turned off before it was rendered (a broadcast is
 * checked before its budget): skipped, with why, like the email package logs
 * one it stops at the send.
 */
export async function recordSwitchedOffEmail(entry: {
  emailType: string
  to: string
  purpose: EmailPurposeId
}): Promise<void> {
  await writeOutbound({
    direction: 'outbound',
    emailType: entry.emailType,
    provider: getEmailProvider(),
    to: entry.to,
    subject: '',
    status: 'skipped',
    error: 'workspace_off',
    billable: false,
    purpose: entry.purpose,
  })
}

export async function recordInboundEmailLog(entry: {
  emailType: string
  address: string
  subject?: string | null
  conversationId?: string | null
  ticketId?: string | null
  status: 'received' | 'rejected'
  error?: string | null
  messageId?: string | null
}): Promise<void> {
  try {
    await db.insert(emailLog).values({
      direction: 'inbound',
      emailType: entry.emailType,
      address: entry.address,
      subject: entry.subject?.slice(0, SUBJECT_MAX) ?? null,
      conversationId: (entry.conversationId as ConversationId | null) ?? null,
      ticketId: (entry.ticketId as TicketId | null) ?? null,
      status: entry.status,
      error: entry.error ?? null,
      messageId: entry.messageId ?? null,
      billable: false,
    })
  } catch (err) {
    log.warn(
      { err, email_type: entry.emailType, status: entry.status },
      'inbound email log write failed'
    )
  }
}

export function ensureEmailLogSink(): void {
  if (registered) return
  registered = true
  setEmailLogSink((entry) => {
    void writeOutbound(entry)
  })
  setEmailPoweredByResolver(async () => {
    const { getCloudConfig } = await import('@/lib/server/domains/settings/cloud/cloud.service')
    const { shouldShowPoweredBy } = await import('@/lib/server/domains/settings/cloud/powered-by')
    return shouldShowPoweredBy(await getCloudConfig())
  })
  setEmailBrandingResolver(resolveWorkspaceEmailBranding)
  // The workspace's email switches, read again at delivery so a queued send
  // for an email the workspace turned off does not go out.
  setEmailPurposeGate(async (purpose) => {
    const { isEmailPurposeOn } =
      await import('@/lib/server/domains/settings/settings.email-switches')
    return isEmailPurposeOn(purpose)
  })
  setDefaultFromResolver(() => getCurrentWorkspace()?.email.from ?? null)
  // A server shared by many workspaces never lends its own From name to one of
  // them, including on a send made outside any workspace's scope.
  setDefaultFromShared(() => isPooledTenancy())
  // Per-workspace provider tenants. Each lookup returns null without touching
  // the database when tenants are off or no workspace is in scope.
  setSesTenantHooks({
    tenantFor: async (ctx) => {
      const { tenantForSend } =
        await import('@/lib/server/domains/channel-accounts/ses-tenant-state')
      return tenantForSend(ctx)
    },
    onTenantPaused: async (tenantName, detail) => {
      const { recordSesTenantPaused } =
        await import('@/lib/server/domains/channel-accounts/ses-tenant-status')
      await recordSesTenantPaused(tenantName, detail)
    },
  })
}
