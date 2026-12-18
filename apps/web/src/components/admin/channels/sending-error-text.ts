/**
 * A failed sending-domain action as one line, in the teammate's language.
 *
 * The server sends a failure that is not a refusal with values (what was
 * being done, why, who to ask), so the page words it. A refusal names its own
 * fix in the server's words and reads as the error notice reads it.
 */
import type { IntlShape } from 'react-intl'
import { errorText } from '@/lib/client/error-text'

type FailureValues = {
  action?: unknown
  reason?: unknown
  ask?: unknown
}

const ACTIONS = new Set(['address', 'verify', 'remove', 'test'])
const REASONS = new Set(['setup', 'unreachable', 'failed'])

function failureValues(error: unknown): { action: string; reason: string; ask: string } | null {
  if ((error as { code?: unknown } | null)?.code !== 'SENDING_DOMAIN_ACTION_FAILED') return null
  const values = (error as { values?: FailureValues }).values
  const action = values?.action
  const reason = values?.reason
  if (typeof action !== 'string' || !ACTIONS.has(action)) return null
  if (typeof reason !== 'string' || !REASONS.has(reason)) return null
  return { action, reason, ask: values?.ask === 'support' ? 'support' : 'admin' }
}

export function sendingErrorText(intl: IntlShape, error: unknown, fallback: string): string {
  const failure = failureValues(error)
  if (!failure) return errorText(error, fallback)
  if (failure.reason === 'setup') {
    return intl.formatMessage(
      {
        id: 'admin.settings.domains.sending.errors.notSetUp',
        defaultMessage:
          "{action, select, verify {Custom sending domains aren't set up correctly on this server, so the records weren't checked.} remove {Custom sending domains aren't set up correctly on this server. Nothing was removed.} test {Custom sending domains aren't set up correctly on this server, so nothing was sent.} other {Custom sending domains aren't set up correctly on this server. Nothing was added.}}",
      },
      { action: failure.action }
    )
  }
  if (failure.reason === 'unreachable') {
    return intl.formatMessage({
      id: 'admin.settings.domains.sending.errors.unreachable',
      defaultMessage: "Couldn't reach the email provider. Try again in a minute.",
    })
  }
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.errors.failed',
      defaultMessage:
        '{fallback} Try again, and if it keeps failing, {ask, select, support {contact support} other {contact your administrator}}.',
    },
    { fallback, ask: failure.ask }
  )
}

/** A refusal the server returns as a value: the address's domain is not verified yet. */
export function domainNotVerifiedText(intl: IntlShape, domain: string): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.errors.domainNotVerified',
      defaultMessage: 'Verify {domain} in Settings > Domains first.',
    },
    { domain }
  )
}
