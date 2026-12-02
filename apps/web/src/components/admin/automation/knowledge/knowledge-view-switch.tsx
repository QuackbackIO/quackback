import { Link } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import type { KnowledgeLibraryView } from './knowledge-library'

export type KnowledgeView = 'sources' | KnowledgeLibraryView

/**
 * The Knowledge tab's segmented switch: Sources, then each library with its
 * count once known. Each segment is a link (`?view=`), so a link can open a
 * library directly; Sources is the tab without one.
 */
export function KnowledgeViewSwitch({
  current,
  counts,
}: {
  current: KnowledgeView
  counts: Partial<Record<KnowledgeLibraryView, number>>
}) {
  const intl = useIntl()
  const segments: { view: KnowledgeView; label: string }[] = [
    {
      view: 'sources',
      label: intl.formatMessage({
        id: 'automation.knowledge.view.sources',
        defaultMessage: 'Sources',
      }),
    },
    {
      view: 'documents',
      label: intl.formatMessage({
        id: 'automation.knowledge.source.documents.label',
        defaultMessage: 'Documents',
      }),
    },
    {
      view: 'snippets',
      label: intl.formatMessage({
        id: 'automation.knowledge.view.snippets',
        defaultMessage: 'Snippets',
      }),
    },
    {
      view: 'websites',
      label: intl.formatMessage({
        id: 'automation.knowledge.view.websites',
        defaultMessage: 'Websites',
      }),
    },
  ]
  return (
    <nav
      aria-label={intl.formatMessage({
        id: 'automation.knowledge.view.label',
        defaultMessage: 'Knowledge',
      })}
      className="max-w-full overflow-x-auto"
    >
      <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-card p-0.5">
        {segments.map(({ view, label }) => {
          const active = view === current
          const count = view === 'sources' ? undefined : counts[view]
          return (
            <Link
              key={view}
              to="/admin/settings/ai/knowledge"
              search={view === 'sources' ? {} : { view }}
              aria-current={active ? 'page' : undefined}
              data-view={view}
              className={cn(
                'inline-flex h-7 shrink-0 items-center rounded-md px-3 text-[13px] whitespace-nowrap transition-colors outline-none',
                'focus-visible:ring-2 focus-visible:ring-ring/40',
                active
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
              {count !== undefined && count > 0 && (
                <span className="ms-[5px] font-normal text-muted-foreground tabular-nums">
                  {intl.formatNumber(count)}
                </span>
              )}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
