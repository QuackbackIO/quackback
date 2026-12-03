/**
 * Fullscreen builder top bar (support platform §4.6): back link, outline
 * toggle, an inline-renameable workflow name, status + class pills, the
 * issues chip (jumps to the first invalid step), the Visual/JSON toggle,
 * the dirty-state text, and the explicit Save / Set live / Pause actions.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftIcon,
  ClockIcon,
  CodeBracketIcon,
  ExclamationTriangleIcon,
  RectangleGroupIcon,
  ViewColumnsIcon,
} from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { Button } from '@/components/ui/button'
import type { WorkflowClassValue, WorkflowStatusValue } from '../workflow-graph'
import { WORKFLOW_CLASS_MESSAGES } from '../workflow-graph'

/** A format name, the same in every language. */
const JSON_LABEL = 'JSON'

const STATUS_STYLE: Record<WorkflowStatusValue, string> = {
  draft: 'bg-muted text-muted-foreground',
  live: 'bg-success/10 text-success',
  paused: 'bg-warning/10 text-warning',
}
const STATUS_DOT: Record<WorkflowStatusValue, string> = {
  draft: 'bg-muted-foreground',
  live: 'bg-success',
  paused: 'bg-warning',
}

function NameField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const intl = useIntl()
  const [text, setText] = useState(value)

  const commit = () => {
    const next = text.trim()
    if (next) onChange(next)
    else setText(value)
  }

  return (
    <input
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          setText(value)
          e.currentTarget.blur()
        }
      }}
      aria-label={intl.formatMessage({
        id: 'admin.automation.builder.topBar.workflowName',
        defaultMessage: 'Workflow name',
      })}
      dir="auto"
      className="min-w-20 max-w-64 shrink truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold hover:border-border focus:border-border focus:bg-muted/40 focus-visible:outline-none"
    />
  )
}

export function WorkflowBuilderTopBar({
  name,
  onChangeName,
  status,
  workflowClass,
  issuesCount,
  onJumpToFirstIssue,
  mode,
  onSetMode,
  dirty,
  saving,
  onSave,
  canGoLive,
  onSetLive,
  onPause,
  statusPending,
  outlineCollapsed,
  onToggleOutline,
  onOpenHistory,
}: {
  name: string
  onChangeName: (v: string) => void
  status: WorkflowStatusValue
  workflowClass: WorkflowClassValue
  issuesCount: number
  onJumpToFirstIssue: () => void
  mode: 'visual' | 'json'
  onSetMode: (mode: 'visual' | 'json') => void
  dirty: boolean
  saving: boolean
  onSave: () => void
  canGoLive: boolean
  onSetLive: () => void
  onPause: () => void
  statusPending: boolean
  outlineCollapsed: boolean
  onToggleOutline: () => void
  /** Opens the version history + rollback sheet (support platform §4.6). */
  onOpenHistory: () => void
}) {
  const intl = useIntl()
  const classMessages = WORKFLOW_CLASS_MESSAGES[workflowClass]
  const issuesLabel = intl.formatMessage(
    {
      id: 'admin.automation.builder.topBar.issues',
      defaultMessage: '{count, plural, one {# issue} other {# issues}}',
    },
    { count: issuesCount }
  )
  const visualLabel = intl.formatMessage({
    id: 'admin.automation.builder.topBar.visual',
    defaultMessage: 'Visual',
  })
  const historyLabel = intl.formatMessage({
    id: 'admin.automation.builder.topBar.history',
    defaultMessage: 'History',
  })

  // The bar sizes its words to its own width, so it fits whatever the window
  // and sidebar leave it in every language. Under 1220px of room the issues pill shows
  // its count and the Visual/JSON toggle and History show their icons (each
  // keeps its words as its name and hover title); under 1480px the back button
  // stands for the "Workflows /" breadcrumb and the class pill shows the class
  // alone. The name gives way down to 5rem; the pills and buttons never shrink.
  return (
    <header className="@container flex h-13 shrink-0 items-center gap-2 border-b border-border/50 px-3">
      <Button variant="ghost" size="icon" className="size-8" asChild>
        <Link
          to="/admin/settings/workflows"
          aria-label={intl.formatMessage({
            id: 'admin.automation.builder.topBar.backToWorkflows',
            defaultMessage: 'Back to workflows',
          })}
        >
          <ArrowLeftIcon className="rtl:-scale-x-100 size-4" />
        </Link>
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8"
        onClick={onToggleOutline}
        aria-label={
          outlineCollapsed
            ? intl.formatMessage({
                id: 'admin.automation.builder.topBar.showOutline',
                defaultMessage: 'Show outline',
              })
            : intl.formatMessage({
                id: 'admin.automation.builder.topBar.hideOutline',
                defaultMessage: 'Hide outline',
              })
        }
        aria-pressed={!outlineCollapsed}
      >
        <ViewColumnsIcon className="size-4" />
      </Button>
      <div className="h-5 w-px bg-border" />

      <span className="hidden shrink-0 whitespace-nowrap text-xs text-muted-foreground @min-[1480px]:inline">
        {intl.formatMessage({ id: 'automation.workflows.title', defaultMessage: 'Workflows' })} /
      </span>
      <NameField value={name} onChange={onChangeName} />

      <span
        className={cn(
          'inline-flex h-5.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11px] font-semibold',
          STATUS_STYLE[status]
        )}
      >
        <span className={cn('size-1.5 rounded-full', STATUS_DOT[status])} />
        {status === 'live'
          ? intl.formatMessage({ id: 'admin.automation.workflows.live', defaultMessage: 'Live' })
          : status === 'paused'
            ? intl.formatMessage({
                id: 'admin.automation.workflows.paused',
                defaultMessage: 'Paused',
              })
            : intl.formatMessage({
                id: 'admin.automation.workflows.draft',
                defaultMessage: 'Draft',
              })}
      </span>
      {classMessages && (
        <span
          title={`${intl.formatMessage(classMessages.label)} · ${intl.formatMessage(classMessages.mode)}`}
          className="hidden h-5.5 shrink-0 items-center whitespace-nowrap rounded-full bg-primary/10 px-2.5 text-[11px] font-medium text-primary sm:inline-flex"
        >
          {intl.formatMessage(classMessages.label)}
          <span className="hidden @min-[1480px]:inline">
            &nbsp;· {intl.formatMessage(classMessages.mode)}
          </span>
        </span>
      )}

      <div className="flex-1" />

      {issuesCount > 0 && (
        <button
          type="button"
          onClick={onJumpToFirstIssue}
          aria-label={issuesLabel}
          title={issuesLabel}
          className="inline-flex h-5.5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-warning/10 px-2.5 text-[11px] font-semibold text-warning hover:brightness-95"
        >
          <ExclamationTriangleIcon className="size-3" />
          <span className="hidden @min-[1220px]:inline">{issuesLabel}</span>
          <span className="@min-[1220px]:hidden">{intl.formatNumber(issuesCount)}</span>
        </button>
      )}

      <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
        <button
          type="button"
          onClick={() => onSetMode('visual')}
          aria-label={visualLabel}
          title={visualLabel}
          className={cn(
            'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            mode === 'visual'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <RectangleGroupIcon className="size-3.5" />
          <span className="hidden @min-[1220px]:inline">{visualLabel}</span>
        </button>
        <button
          type="button"
          onClick={() => onSetMode('json')}
          aria-label={JSON_LABEL}
          title={JSON_LABEL}
          className={cn(
            'inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
            mode === 'json'
              ? 'bg-background text-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <CodeBracketIcon className="size-3.5" />
          <span className="hidden @min-[1220px]:inline">{JSON_LABEL}</span>
        </button>
      </div>

      <Button
        size="sm"
        variant="outline"
        className="shrink-0"
        onClick={onOpenHistory}
        aria-label={historyLabel}
        title={historyLabel}
      >
        <ClockIcon className="size-3.5" />
        <span className="hidden @min-[1220px]:inline">{historyLabel}</span>
      </Button>

      <span className="hidden shrink-0 whitespace-nowrap text-xs text-muted-foreground sm:inline">
        {dirty
          ? intl.formatMessage({
              id: 'admin.automation.builder.topBar.unsaved',
              defaultMessage: 'Unsaved changes',
            })
          : intl.formatMessage({
              id: 'admin.automation.builder.topBar.saved',
              defaultMessage: 'Saved',
            })}
      </span>

      <div className="h-5 w-px bg-border" />

      <Button size="sm" variant="outline" onClick={onSave} disabled={!dirty || saving}>
        {saving
          ? intl.formatMessage({
              id: 'automation.agent.save.savingButton',
              defaultMessage: 'Saving…',
            })
          : intl.formatMessage({
              id: 'admin.automation.builder.topBar.save',
              defaultMessage: 'Save',
            })}
      </Button>

      {status === 'live' ? (
        <Button size="sm" variant="outline" onClick={onPause} disabled={statusPending}>
          {intl.formatMessage({ id: 'admin.automation.workflows.pause', defaultMessage: 'Pause' })}
        </Button>
      ) : (
        <Button size="sm" onClick={onSetLive} disabled={statusPending || !canGoLive}>
          {intl.formatMessage({
            id: 'admin.automation.workflows.setLive',
            defaultMessage: 'Set live',
          })}
        </Button>
      )}
    </header>
  )
}
