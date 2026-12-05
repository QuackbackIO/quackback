import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { TimeAgo } from '@/components/ui/time-ago'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EllipsisHorizontalIcon, PencilIcon, TrashIcon } from '@heroicons/react/24/outline'
import type { KbArticleId } from '@quackback/ids'
import { stripMarkdownPreview } from '@/lib/shared/utils'
import { LanguageDot, languageName, type LanguageDotState } from './article-language-bar'

const LANGUAGE_STATE_LABEL: Record<LanguageDotState, MessageDescriptor> = {
  published: { id: 'admin.helpCenter.listItem.statePublished', defaultMessage: 'published' },
  needs_update: {
    id: 'admin.helpCenter.listItem.stateNeedsUpdate',
    defaultMessage: 'needs update',
  },
  draft: { id: 'admin.helpCenter.listItem.stateDraft', defaultMessage: 'draft' },
  missing: { id: 'admin.helpCenter.listItem.stateMissing', defaultMessage: 'not translated' },
}

interface HelpCenterListItemProps {
  id: KbArticleId
  title: string
  description?: string | null
  content: string
  publishedAt: string | null
  createdAt: string
  category: { id: string; slug: string; name: string }
  author: { id: string; name: string; avatarUrl: string | null } | null
  viewCount: number
  helpfulCount: number
  /** The help center's other languages and their state for this article. */
  languages?: Array<{ locale: string; state: LanguageDotState }>
  onEdit?: (id: KbArticleId) => void
  onDelete?: (id: KbArticleId) => void
}

export function HelpCenterListItem({
  id,
  title,
  description,
  content,
  publishedAt,
  createdAt,
  category,
  author,
  viewCount,
  helpfulCount,
  languages,
  onEdit,
  onDelete,
}: HelpCenterListItemProps) {
  const intl = useIntl()
  const isPublished = !!publishedAt
  const statusConfig = isPublished
    ? {
        label: intl.formatMessage({
          id: 'admin.helpCenter.listItem.published2',
          defaultMessage: 'Published',
        }),
        color: '#22c55e',
      }
    : {
        label: intl.formatMessage({
          id: 'admin.helpCenter.listItem.draft',
          defaultMessage: 'Draft',
        }),
        color: '#a1a1aa',
      }

  const contentPreview = description || stripMarkdownPreview(content)

  return (
    <div
      className="group relative flex items-start gap-4 p-4 hover:bg-muted/20 transition-colors cursor-pointer"
      onClick={() => onEdit?.(id)}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 mb-1">
          <StatusBadge name={statusConfig.label} color={statusConfig.color} />
          <span className="text-xs text-muted-foreground/50 font-medium">
            <span dir="auto">{category.name}</span>
          </span>
        </div>

        <h3 className="font-semibold text-base text-foreground line-clamp-1" dir="auto">
          {title}
        </h3>
        <p className="text-sm text-muted-foreground/60 line-clamp-1 mt-1" dir="auto">
          {contentPreview}
        </p>

        <div className="flex items-center text-muted-foreground gap-2 text-xs mt-2.5">
          {author && (
            <>
              <span className="text-foreground/80" dir="auto">
                <span dir="auto">{author.name}</span>
              </span>
              <span className="text-muted-foreground/40">&middot;</span>
            </>
          )}
          <span className="text-muted-foreground/70">
            {isPublished ? (
              <>
                <FormattedMessage
                  id="admin.helpCenter.listItem.published"
                  defaultMessage="Published {time}"
                  values={{ time: <TimeAgo date={publishedAt!} /> }}
                />
              </>
            ) : (
              <>
                <FormattedMessage
                  id="admin.helpCenter.listItem.created"
                  defaultMessage="Created {time}"
                  values={{ time: <TimeAgo date={createdAt} /> }}
                />
              </>
            )}
          </span>
          {viewCount > 0 && (
            <>
              <span className="text-muted-foreground/40">&middot;</span>
              <span className="text-muted-foreground/50">
                <FormattedMessage
                  id="admin.helpCenter.listItem.views"
                  defaultMessage={'{count, plural, one {# view} other {# views}}'}
                  values={{ count: viewCount }}
                />
              </span>
            </>
          )}
          {helpfulCount > 0 && (
            <>
              <span className="text-muted-foreground/40">&middot;</span>
              <span className="text-muted-foreground/50">
                <FormattedMessage
                  id="admin.helpCenter.listItem.helpful"
                  defaultMessage={'{count} helpful'}
                  values={{ count: helpfulCount }}
                />
              </span>
            </>
          )}
          {languages && languages.length > 0 ? (
            <>
              <span className="text-muted-foreground/40">&middot;</span>
              <span
                className="flex items-center gap-2"
                aria-label={intl.formatMessage({
                  id: 'admin.helpCenter.listItem.languages',
                  defaultMessage: 'Languages',
                })}
              >
                {languages.map((l) => (
                  <span
                    key={l.locale}
                    className="flex items-center gap-1 text-muted-foreground/70"
                    title={intl.formatMessage(
                      {
                        id: 'admin.helpCenter.listItem.languageState',
                        defaultMessage: '{language}: {state}',
                      },
                      {
                        language: languageName(l.locale),
                        state: intl.formatMessage(LANGUAGE_STATE_LABEL[l.state]),
                      }
                    )}
                  >
                    {l.locale.toUpperCase()}
                    <LanguageDot state={l.state} />
                  </span>
                ))}
              </span>
            </>
          ) : null}
        </div>
      </div>

      <div
        className="absolute end-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity"
        onClick={(e) => e.stopPropagation()}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7 hover:bg-muted/50">
              <EllipsisHorizontalIcon className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onEdit?.(id)}>
              <PencilIcon className="me-2 h-4 w-4" />
              <FormattedMessage id="admin.helpCenter.listItem.edit" defaultMessage="Edit" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => onDelete?.(id)}
              className="text-destructive focus:text-destructive"
            >
              <TrashIcon className="me-2 h-4 w-4" />
              <FormattedMessage id="admin.helpCenter.listItem.delete" defaultMessage="Delete" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
