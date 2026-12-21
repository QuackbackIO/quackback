/**
 * The launch plan's "Try it" steps: the caller tries a module as their own
 * test customer. Each returns where to look next; the step finishes when the
 * caller does the part that matters there (see domains/onboarding/try-it.ts).
 */
import { createServerFn } from '@tanstack/react-start'
import type { PrincipalId, UserId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'
import { requireAuth } from './auth-helpers'

async function ownerFrom(auth: Awaited<ReturnType<typeof requireAuth>>) {
  const { recipientLocale } = await import('@/lib/server/email/email-locale')
  const principalId = auth.principal.id as PrincipalId
  return {
    principalId,
    userId: auth.user.id as UserId,
    email: auth.user.email,
    locale: await recipientLocale({ principalId, email: auth.user.email }),
  }
}

/** Post a test idea as the caller's test customer, or find the one already posted. */
export const tryFeedbackFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.POST_SET_STATUS })
  const { startTestPost } = await import('@/lib/server/domains/onboarding/try-it')
  return startTestPost(await ownerFrom(auth))
})

/** Send a test Messenger message as the caller's test customer, or find the latest one. */
export const tryMessengerFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
  const { startTestConversation } = await import('@/lib/server/domains/onboarding/try-it')
  return startTestConversation(await ownerFrom(auth))
})

/** Email the caller what status page subscribers get when an incident is posted. */
export const sendTestStatusEmailFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const owner = await ownerFrom(auth)
  if (!owner.email) throw new ValidationError('NO_EMAIL', 'Your account has no email address')
  const { sendTestStatusEmail } = await import('@/lib/server/domains/onboarding/try-it')
  await sendTestStatusEmail({ ...owner, email: owner.email })
  return { sentTo: owner.email }
})
