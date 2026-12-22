import type { PrincipalId, UserId } from '@quackback/ids'

/** Shared dashboard and API rate limit, language selection and activation. */
export async function sendInstructions(
  auth: {
    principal: { id: PrincipalId; role: string }
    user: { id: UserId; name: string | null; email: string }
    settings: { name: string }
  },
  data: { email: string }
) {
  const { assertInstallInstructionsAllowed, readyMessengerForInstall } =
    await import('@/lib/server/domains/onboarding/messenger-install')
  await assertInstallInstructionsAllowed(auth.principal.id, auth.principal.role)
  await readyMessengerForInstall()
  const [{ sendMessengerInstallEmail }, { buildWidgetLoaderSnippet }, { getBaseUrl }] =
    await Promise.all([
      import('@quackback/email'),
      import('@/lib/shared/widget/install-prompt'),
      import('@/lib/server/config'),
    ])
  // The address's own language when it has an account; else the language
  // of the teammate who sends it, who knows who will read it.
  const { recipientEmailLocale } = await import('@/lib/server/email/email-locale')
  const { db, user, sql } = await import('@/lib/server/db')
  const [known] = await db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = ${data.email.trim().toLowerCase()}`)
    .limit(1)
  const i18n = await recipientEmailLocale({ userId: known ? known.id : auth.user.id })
  const result = await sendMessengerInstallEmail({
    to: data.email,
    i18n,
    senderName: auth.user.name || auth.user.email,
    workspaceName: auth.settings.name,
    // The short snippet: no comments for a one-line mail client to break.
    snippet: buildWidgetLoaderSnippet(getBaseUrl()),
  })
  return { sent: result.sent }
}
