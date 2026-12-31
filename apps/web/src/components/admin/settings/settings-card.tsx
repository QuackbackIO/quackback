import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { usePermissions } from '@/lib/client/hooks/use-root-context'
import type { PermissionKey } from '@/lib/shared/permissions'
import { cn } from '@/lib/shared/utils'

/**
 * Who may open Settings > Email: the same list as `EMAIL_PAGE_PERMISSIONS`,
 * written out so this card, which every settings page loads, does not pull the
 * permission tables into that shared chunk. A test holds the two together.
 */
export const EMAIL_LINK_PERMISSIONS = [
  'settings.manage',
  'board.manage',
  'settings.moderation',
  'channel_account.manage',
  'changelog.manage',
  'status_page.manage',
] as const satisfies readonly PermissionKey[]

/** The groups of the Emails tab (Settings > Email) a module page can link to. */
export type EmailGroupAnchorKey = 'feedback' | 'support' | 'changelog' | 'status'

/** The id of a group's section on the Emails tab, which "All emails" links land on. */
export function emailGroupAnchor(group: EmailGroupAnchorKey): string {
  return `group-${group}`
}

/**
 * "All emails ›" on a module page's email card: the way to Settings > Email
 * (Emails tab), scrolled to that module's group. Shown only to a viewer who can
 * open that page. Lives here, with the card every settings page already loads,
 * so it does not add a chunk to each page that uses it.
 */
export function AllEmailsLink({ group }: { group: EmailGroupAnchorKey }) {
  const intl = useOptionalIntl()
  const permissions = usePermissions()
  if (!EMAIL_LINK_PERMISSIONS.some((permission) => permissions.has(permission))) return null
  return (
    <Button variant="ghost" size="sm" className="-me-3" asChild>
      <Link to="/admin/settings/email" search={{ tab: 'emails' }} hash={emailGroupAnchor(group)}>
        {intl.formatMessage({
          id: 'admin.shell.settingsCard.allEmails',
          defaultMessage: 'All emails ›',
        })}
      </Link>
    </Button>
  )
}

interface SettingsCardProps {
  /** An anchor for a link that lands on this card. */
  id?: string
  title?: string
  description?: string
  action?: React.ReactNode
  variant?: 'default' | 'danger'
  /** A body without padding, for a `SettingsList` whose rows carry the card's horizontal padding. */
  flush?: boolean
  contentClassName?: string
  children: React.ReactNode
}

export function SettingsCard({
  id,
  title,
  description,
  action,
  variant = 'default',
  flush = false,
  contentClassName,
  children,
}: SettingsCardProps): React.ReactElement {
  return (
    <section
      id={id}
      data-settings-card=""
      data-variant={variant}
      className={cn(
        'overflow-hidden rounded-panel border bg-card',
        id && 'scroll-mt-6',
        variant === 'danger' ? 'border-destructive/40' : 'border-border'
      )}
    >
      {(title || description || action) && (
        <div
          className={cn(
            'flex flex-wrap justify-between gap-2 px-4 py-3 sm:px-6 sm:py-4 border-b border-border/50',
            description ? 'items-start' : 'items-center'
          )}
        >
          <div>
            {title && (
              <h2
                className={cn(
                  'text-base font-semibold',
                  variant === 'danger' && 'text-destructive'
                )}
              >
                {title}
              </h2>
            )}
            {description && <p className="text-xs text-muted-foreground mt-1">{description}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={cn(!flush && 'p-4 sm:p-6', contentClassName)}>{children}</div>
    </section>
  )
}
