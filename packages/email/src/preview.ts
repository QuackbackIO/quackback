/**
 * Previewing an email, and sending a test of one, through the sender a real
 * send uses.
 *
 * A preview runs a real sender (`sendNewCommentEmail` and the rest) inside a
 * scope that the shared send point reads: the subject, the layout, the reader's
 * language and the workspace branding are built exactly as for a real send,
 * and the send stops right after rendering. Nothing reaches a provider, the
 * switch is not asked and nothing is logged.
 *
 * A test send runs the same sender with the recipient replaced by the address
 * the scope names, whatever the sender was told. It goes out like a real send
 * (same From, same provider), is not stopped by the email's switch, and is
 * logged under {@link TEMPLATE_TEST_EMAIL_TYPE}, never billable and with no
 * purpose, so it never counts as the email it tests or in any per-purpose count.
 *
 * Scoped by async context rather than threaded through each sender, for the
 * same reason as ./idempotency: the scope is a property of the call around
 * the sender, not of any one message.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { EmailPurposeId } from './purposes'
import type { SecureRecipient } from './recipient'

/**
 * The type a test send is logged under. Not a template: it is not in the
 * meter's classes, so the email budget (which counts metered types) and any
 * count of an email's real sends leave it out.
 */
export const TEMPLATE_TEST_EMAIL_TYPE = 'TemplateTest'

/** One rendered email, as the send point built it. */
export interface RenderedEmail {
  subject: string
  html: string
  text: string
  /** The From header a real send uses; null when no From is configured. */
  from: string | null
  /** The template it rendered, as named in ./mail-class. */
  emailType: string
  purpose: EmailPurposeId | null
}

export type EmailScope =
  | { mode: 'preview'; rendered?: RenderedEmail }
  | { mode: 'test'; to: string; rendered?: RenderedEmail }

const scope = new AsyncLocalStorage<EmailScope>()

/** The preview or test scope a send runs in, if any. Read by the send point. */
export function currentEmailScope(): EmailScope | undefined {
  return scope.getStore()
}

/**
 * Render the email `send` would send, without sending or logging it. Throws
 * when `send` sends nothing.
 */
export async function previewEmail(send: () => Promise<unknown>): Promise<RenderedEmail> {
  const store: EmailScope = { mode: 'preview' }
  await scope.run(store, send)
  if (!store.rendered) throw new Error('email preview: nothing was rendered')
  return store.rendered
}

/**
 * Send the email `send` would send to `to` instead, logged as a test. Returns
 * the sender's result and the subject it sent.
 */
export async function sendTestEmail<T>(
  to: SecureRecipient,
  send: () => Promise<T>
): Promise<{ result: T; subject: string }> {
  const store: EmailScope = { mode: 'test', to }
  const result = await scope.run(store, send)
  return { result, subject: store.rendered?.subject ?? '' }
}
