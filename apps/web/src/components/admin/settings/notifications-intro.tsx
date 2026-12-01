/**
 * The intro of the admin Notifications page: these switches are the
 * teammate's own. A teammate who can open Settings › Email also gets the way
 * to stop an email for everyone. Admin copy is English only; the portal's
 * preferences page does not show this.
 */
import { Link } from '@tanstack/react-router'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import { EMAIL_PAGE_PERMISSIONS } from '@/lib/shared/email-sending-permissions'

const messages = {
  intro: 'These are your own notifications.',
  lead: 'To stop an email for everyone, go to',
  link: 'Settings › Email',
}

export function NotificationsIntro() {
  const permissions = usePermissions()
  const canOpenEmail = EMAIL_PAGE_PERMISSIONS.some((permission) => permissions.has(permission))
  return (
    <p data-testid="notifications-intro" className="text-sm text-muted-foreground">
      {messages.intro}
      {canOpenEmail && (
        <>
          {' '}
          {messages.lead}{' '}
          <Link
            to="/admin/settings/email"
            search={{ tab: 'emails' }}
            className="font-medium text-foreground underline underline-offset-2"
          >
            {messages.link}
          </Link>
          .
        </>
      )}
    </p>
  )
}
