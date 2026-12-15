import { XMarkIcon, ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { INTEGRATION_ICON_MAP } from '@/components/icons/integration-icons'
import type { PostExternalLink } from '@/lib/server/domains/posts/post.cascade-delete'
import { words } from './words'

export type LinkedItem = Omit<
  PostExternalLink,
  'integrationActive' | 'syncManaged' | 'onDeleteDefault'
>

export function LinkedItemRow({ link, onUnlink }: { link: LinkedItem; onUnlink?: () => void }) {
  const intl = useOptionalIntl()
  const Icon = INTEGRATION_ICON_MAP[link.integrationType]
  const key = link.externalDisplayId ?? link.externalId
  const url = link.externalUrl && /^https:\/\//i.test(link.externalUrl) ? link.externalUrl : null
  const info = (
    <>
      {Icon && <Icon className="size-4 shrink-0" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium" title={key}>
          {key}
        </span>
        {link.remoteTitle && (
          <span className="block truncate text-xs text-muted-foreground" title={link.remoteTitle}>
            {link.remoteTitle}
          </span>
        )}
      </span>
      {link.remoteState && (
        <span
          title={link.remoteState}
          className="max-w-[32%] shrink-0 truncate rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
        >
          {link.remoteState}
        </span>
      )}
      {link.remoteAssigneeAvatarUrl && /^https:\/\//i.test(link.remoteAssigneeAvatarUrl) && (
        <img
          src={link.remoteAssigneeAvatarUrl}
          alt={link.remoteAssigneeName ?? ''}
          title={link.remoteAssigneeName ?? undefined}
          referrerPolicy="no-referrer"
          className="size-5 shrink-0 rounded-full"
        />
      )}
    </>
  )
  return (
    <li className="group flex min-w-0 items-center gap-0.5 py-1">
      {url ? (
        <a
          href={url}
          rel="noopener noreferrer"
          target="_blank"
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded hover:text-primary focus-visible:outline-ring"
        >
          {info}
          <ArrowTopRightOnSquareIcon className="size-3 shrink-0 text-muted-foreground" />
        </a>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{info}</div>
      )}
      {onUnlink && (
        <button
          type="button"
          onClick={onUnlink}
          aria-label={intl.formatMessage(words.unlink, { key })}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring"
        >
          <XMarkIcon className="size-3.5" />
        </button>
      )}
    </li>
  )
}
