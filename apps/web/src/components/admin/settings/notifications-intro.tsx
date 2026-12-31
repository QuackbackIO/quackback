/**
 * The intro of the admin Notifications page: these switches are the
 * teammate's own. A teammate who can open Settings › Email also gets the way
 * to stop an email for everyone. The portal's preferences page does not show
 * this.
 */
import { Link } from '@tanstack/react-router'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import { EMAIL_PAGE_PERMISSIONS } from '@/lib/shared/email-sending-permissions'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'

const M = {
  intro: {
    id: 'admin.shell.notificationsIntro.intro',
    defaultMessage: 'These are your own notifications.',
  },
  stopForEveryone: {
    id: 'admin.shell.notificationsIntro.stopForEveryone',
    defaultMessage: 'To stop an email for everyone, go to <link>Settings › Email</link>.',
  },
} as const

export function NotificationsIntro() {
  const intl = useOptionalIntl()
  const permissions = usePermissions()
  const canOpenEmail = EMAIL_PAGE_PERMISSIONS.some((permission) => permissions.has(permission))
  return (
    <p data-testid="notifications-intro" className="text-sm text-muted-foreground">
      {intl.formatMessage(M.intro)}
      {canOpenEmail && (
        <>
          {' '}
          {intl.formatMessage(M.stopForEveryone, {
            link: (chunks) => (
              <Link
                to="/admin/settings/email"
                search={{ tab: 'emails' }}
                className="font-medium text-foreground underline underline-offset-2"
              >
                {chunks}
              </Link>
            ),
          })}
        </>
      )}
    </p>
  )
}
