/**
 * Previews and test sends of the workspace's emails (Settings > Email).
 *
 * Both run the email's real sender on sample content (packages/email
 * samples.ts) with the real workspace around it: its name, logo, web address,
 * the From a real send of that email uses, and the reader's language. The
 * email package renders through the same branding, footer and layout as a real
 * send. A preview stops before anything is sent or logged; a test send goes
 * only to the signed-in person's own address, a few times an hour, logged as a
 * test so it never counts as the email it tests.
 *
 * Anyone who can open the Emails tab may preview any email, but the From is
 * shown only to whoever may read that email's sender (as the sheet's "Sent
 * from" line), and a test may be sent only of an email the viewer can switch
 * (an always-sent one only by settings.manage).
 */
import type { UserId } from '@quackback/ids'
import { getEmailPurpose, isEmailPurposeId, type EmailPurposeId } from '@quackback/email/purposes'
import { getBaseUrl } from '@/lib/server/config'
import { db } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { incrementBucket } from '@/lib/server/utils/rate-bucket'
import { ValidationError } from '@/lib/shared/errors'
import {
  EMAIL_SENDING_PERMISSION,
  SUPPORT_SENDER_PERMISSIONS,
  SURFACE_SENDER_READ_PERMISSIONS,
} from '@/lib/shared/email-sending-permissions'
import { emailSwitchWritePermissions } from '@/lib/shared/email-switch-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { normalizeLocale, type SupportedLocale } from '@/lib/shared/i18n'

const log = logger.child({ component: 'email-preview' })

/** How many test emails one person may send themselves in an hour. */
export const TEST_EMAILS_PER_HOUR = 10

export interface EmailPreviewInput {
  purposeId: string
  /** Which of the purpose's templates, for one sent with several. */
  templateIndex?: number
  /** The language to render in; the viewer's own email language without one. */
  locale?: string
}

/** The signed-in person a preview is rendered for and a test is sent to. */
export interface EmailPreviewViewer {
  userId: string
  principalId: string
  name?: string | null
  email?: string | null
  /** The viewer's permissions: who may see the From, and test which emails. */
  permissions: readonly string[]
}

export interface EmailPreview {
  subject: string
  html: string
  text: string
  /** The From a real send uses; null when no sending address is configured,
   *  or when the viewer may not read this email's sender. */
  from: string | null
}

export type EmailTestRefusal =
  'FORBIDDEN' | 'EMAIL_NOT_CONFIGURED' | 'RATE_LIMITED' | 'NO_ADDRESS' | 'NOT_SENT'

export type EmailTestResult =
  { ok: true; to: string; subject: string } | { ok: false; code: EmailTestRefusal }

/** The purpose and template asked for, refused when the registry has neither. */
function pickTemplate(input: EmailPreviewInput): { id: EmailPurposeId; index: number } {
  if (!isEmailPurposeId(input.purposeId)) {
    throw new ValidationError('UNKNOWN_EMAIL', `No email named '${input.purposeId}'`)
  }
  const index = input.templateIndex ?? 0
  if (!getEmailPurpose(input.purposeId).templates[index]) {
    throw new ValidationError('UNKNOWN_EMAIL', `'${input.purposeId}' has no template ${index}`)
  }
  return { id: input.purposeId, index }
}

/**
 * Which sender a real send of this email asks for its From: the workspace
 * address chosen for its product, on mail to customers and subscribers. Mail
 * to the team and sign-in and account mail send from the platform address.
 */
function senderSurfaceFor(
  id: EmailPurposeId
): 'feedback' | 'changelog' | 'status' | 'support' | null {
  const purpose = getEmailPurpose(id)
  if (purpose.audience === 'team' || purpose.audience === 'account') return null
  switch (purpose.module) {
    case 'feedback':
    case 'changelog':
    case 'status':
      return purpose.module
    case 'support':
    case 'tickets':
      return 'support'
    default:
      return null
  }
}

const holdsAny = (viewer: EmailPreviewViewer, permissions: readonly string[]) =>
  permissions.some((p) => viewer.permissions.includes(p))

/**
 * Whether the viewer may read the From of this email: its product's sender
 * readers (as the sheet's "Sent from" line), and for mail from the platform
 * address, whoever manages sending.
 */
function mayReadSender(id: EmailPurposeId, viewer: EmailPreviewViewer): boolean {
  const surface = senderSurfaceFor(id)
  if (surface === 'support') return holdsAny(viewer, SUPPORT_SENDER_PERMISSIONS)
  if (surface) return holdsAny(viewer, SURFACE_SENDER_READ_PERMISSIONS[surface])
  return holdsAny(viewer, [EMAIL_SENDING_PERMISSION])
}

/** Whether the viewer may send a test of this email: they can switch it, or,
 *  for one that is always sent, they manage settings. */
function mayTest(id: EmailPurposeId, viewer: EmailPreviewViewer): boolean {
  const writers = emailSwitchWritePermissions(id)
  return holdsAny(viewer, writers.length > 0 ? writers : [PERMISSIONS.SETTINGS_MANAGE])
}

async function readerLocale(
  viewer: EmailPreviewViewer,
  asked: string | undefined
): Promise<SupportedLocale> {
  const chosen = asked ? normalizeLocale(asked) : null
  if (chosen) return chosen
  const { recipientLocale } = await import('@/lib/server/email/email-locale')
  return recipientLocale({ userId: viewer.userId })
}

/** The sample's surroundings, from the real workspace and the viewer. */
async function sampleContext(
  id: EmailPurposeId,
  viewer: EmailPreviewViewer,
  input: EmailPreviewInput,
  forSend: boolean
) {
  const [{ emailLocaleFor }, { getEmailSafeUrl }, { invitationEmailCopy }, row, locale] =
    await Promise.all([
      import('@/lib/server/email/email-locale'),
      import('@/lib/server/storage/s3'),
      import('@/lib/server/domains/onboarding/onboarding-email-copy'),
      db.query.settings.findFirst({ columns: { name: true, logoKey: true } }),
      readerLocale(viewer, input.locale),
    ])
  const workspaceName = row?.name ?? ''
  const surface = senderSurfaceFor(id)
  let sender: { from?: import('@quackback/email').SendingIdentity; fromDisplayName?: string } = {}
  if (surface) {
    const { resolveSender, senderFrom } =
      await import('@/lib/server/domains/channel-accounts/sender-resolver')
    const resolved = await resolveSender({ surface, preview: !forSend })
    const from = senderFrom(resolved, workspaceName)
    if (from) sender = { from, fromDisplayName: resolved?.senderName ?? workspaceName }
  }
  return {
    workspaceName,
    to: viewer.email ?? '',
    recipientName: viewer.name ?? undefined,
    baseUrl: getBaseUrl().replace(/\/+$/, ''),
    logoUrl: getEmailSafeUrl(row?.logoKey) ?? undefined,
    i18n: await emailLocaleFor(locale),
    invitationCopy:
      id === 'security.invitation'
        ? await invitationEmailCopy({
            locale,
            inviterName: 'Sam Rivera',
            inviteeName: viewer.name,
            workspaceName,
          })
        : undefined,
    ...sender,
  }
}

/** One email rendered on sample content, as a real send would build it. */
export async function renderEmailPreview(
  viewer: EmailPreviewViewer,
  input: EmailPreviewInput
): Promise<EmailPreview> {
  const { id, index } = pickTemplate(input)
  const [{ previewEmail }, { emailSample }] = await Promise.all([
    import('@quackback/email/preview'),
    import('@quackback/email/samples'),
  ])
  const ctx = await sampleContext(id, viewer, input, false)
  const rendered = await previewEmail(() => emailSample(id, index)(ctx))
  return {
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
    from: mayReadSender(id, viewer) ? rendered.from : null,
  }
}

/**
 * Send one email, on sample content, to the signed-in person's own address.
 * Refusals come back as values for the page to word.
 */
export async function sendEmailTestToSelf(
  viewer: EmailPreviewViewer,
  input: EmailPreviewInput
): Promise<EmailTestResult> {
  const { id, index } = pickTemplate(input)
  if (!mayTest(id, viewer)) return { ok: false, code: 'FORBIDDEN' }
  const email = await import('@quackback/email')
  if (!email.isEmailConfigured()) return { ok: false, code: 'EMAIL_NOT_CONFIGURED' }

  const { resolveAccountRecipient } = await import('@/lib/server/email/recipient')
  const to = await resolveAccountRecipient(viewer.userId as UserId)
  if (!to) return { ok: false, code: 'NO_ADDRESS' }

  const { count } = await incrementBucket({
    key: `email-template-test:${viewer.principalId}`,
    windowSeconds: 3600,
  })
  if (count === null) {
    // The store could not be read: let the test through rather than lock
    // everyone out, and say so.
    log.warn({ purpose: id }, 'email test rate limit unreadable; letting the test through')
  } else if (count > TEST_EMAILS_PER_HOUR) {
    log.warn({ purpose: id }, 'email test send rate limited')
    return { ok: false, code: 'RATE_LIMITED' }
  }

  const [{ sendTestEmail }, { emailSample }] = await Promise.all([
    import('@quackback/email/preview'),
    import('@quackback/email/samples'),
  ])
  const ctx = await sampleContext(id, { ...viewer, email: to }, input, true)
  const { result, subject } = await sendTestEmail(to, () => emailSample(id, index)(ctx))
  const sent = (result as { sent?: boolean } | undefined)?.sent === true
  log.info({ purpose: id, template: index, sent }, 'email test send')
  if (!sent) return { ok: false, code: 'NOT_SENT' }
  return { ok: true, to, subject }
}
