import type { EmailProvider } from '@quackback/email'

// Share SMTP capacity across offline team notifications and automatic
// acknowledgements of incoming messages. Agent replies and sign-in email
// have separate delivery paths.
const MAX_NOTIFICATION_SMTP_SENDS = 16
const waiting: Array<() => void> = []
let active = 0

async function withSmtpSlot<T>(send: () => Promise<T>): Promise<T> {
  if (active < MAX_NOTIFICATION_SMTP_SENDS) active++
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await send()
  } finally {
    // Hand the occupied slot straight to the next waiter, even on rejection.
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

function timedOutBeforeGreeting(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    error.code === 'ETIMEDOUT' &&
    'timeoutType' in error &&
    (error.timeoutType === 'CONNECT_TIMEOUT' || error.timeoutType === 'GREETING_TIMEOUT')
  )
}

export async function deliverInboundNotification<T>(
  provider: EmailProvider,
  send: () => Promise<T>
): Promise<T> {
  if (provider !== 'smtp') return send()
  try {
    return await withSmtpSlot(send)
  } catch (error) {
    // Nodemailer has not transmitted the message in these two phases.
    // A socket timeout after DATA could mean the receiver already has it.
    if (!timedOutBeforeGreeting(error)) throw error
    // Release capacity during backoff. Rejoin the queue once at the tail.
    await new Promise((resolve) => setTimeout(resolve, 2000))
    return withSmtpSlot(send)
  }
}
