/**
 * Left outline rail (support platform §4.6 fullscreen builder): a flat,
 * top-to-bottom list derived from the same tree the canvas renders — the
 * trigger, then each step, with a sentence-case section label ("Path A ·
 * Billing") ahead of a branch's paths. Clicking a row selects that node (the
 * canvas scrolls it into view, the inspector shows its editor); a small
 * warning icon flags a step with an unresolved issue.
 */
import { useIntl } from 'react-intl'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import type { OutlineEntry } from '../workflow-graph'
import type { BuilderSelection } from './types'

export function OutlineRail({
  outline,
  stepCount,
  selection,
  collapsed,
  onSelectNode,
}: {
  outline: OutlineEntry[]
  stepCount: number
  selection: BuilderSelection
  collapsed: boolean
  onSelectNode: (id: string) => void
}) {
  const intl = useIntl()
  if (collapsed) return null

  return (
    <nav
      aria-label={intl.formatMessage({
        id: 'admin.automation.builder.outline.label',
        defaultMessage: 'Workflow outline',
      })}
      className="flex w-60 shrink-0 flex-col border-e border-border/50 bg-background"
    >
      <div className="flex items-center justify-between px-3 pt-3 pb-2">
        <span className="text-[11px] font-semibold text-muted-foreground">
          {intl.formatMessage({
            id: 'admin.automation.builder.outline.title',
            defaultMessage: 'Outline',
          })}
        </span>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'automation.builder.laneSteps',
              defaultMessage: '{count, plural, one {# step} other {# steps}}',
            },
            { count: stepCount }
          )}
        </span>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {outline.map((entry, i) =>
          entry.kind === 'path-header' ? (
            <div
              key={`path-${i}`}
              className="mt-2 mb-1 flex items-center gap-1.5 px-2 text-[11px] font-semibold text-muted-foreground/80"
              style={{ paddingInlineStart: `${entry.depth * 12 + 8}px` }}
            >
              {entry.label}
              <span className="h-px flex-1 bg-border" />
            </div>
          ) : (
            <button
              key={entry.id}
              type="button"
              onClick={() => onSelectNode(entry.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1 text-start text-xs',
                selection?.kind === 'node' && selection.id === entry.id
                  ? 'bg-primary/10 font-medium text-primary'
                  : 'text-foreground hover:bg-muted/60'
              )}
              style={{ paddingInlineStart: `${entry.depth * 12 + 8}px` }}
            >
              <span className={cn('size-2 shrink-0 rounded-[2px]', 'bg-muted-foreground')} />
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              {entry.hasIssue && (
                <ExclamationTriangleIcon className="size-3.5 shrink-0 text-warning" />
              )}
            </button>
          )
        )}
      </div>
    </nav>
  )
}
