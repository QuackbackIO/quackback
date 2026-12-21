import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeft,
  Braces,
  Ellipsis,
  FlaskConical,
  History,
  ListChecks,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react'
import { isStatusTriggerType } from '@/lib/shared/workflow-trigger-types'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'
import { WorkflowStatusBadge } from '../workflow-status-badge'
import { WorkflowStatusDialog } from '../workflow-status-dialog'
import { editorMessages as M } from './editor-messages'
import type { WorkflowBuilderState } from './use-workflow-builder'

function WorkflowName({ name, onCommit }: { name: string; onCommit: (value: string) => void }) {
  const intl = useIntl()
  const [value, setValue] = useState(name)
  return (
    <div
      className="wf-name-field"
      role="heading"
      aria-level={1}
      aria-label={name}
      data-editing={value === name ? undefined : value}
    >
      <input
        title={name}
        aria-label={intl.formatMessage({
          id: 'admin.automation.builder.topBar.workflowName',
          defaultMessage: 'Workflow name',
        })}
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
        dir="auto"
        size={1}
        maxLength={120}
        onBlur={(event) => {
          const next = event.currentTarget.value.trim() || name
          setValue(next)
          if (next !== name) onCommit(next)
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.currentTarget.value = name
            event.stopPropagation()
          }
          if (event.key === 'Enter' || event.key === 'Escape') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
      />
    </div>
  )
}

export function SaveState({ builder: b }: { builder: WorkflowBuilderState }) {
  const intl = useIntl()
  const label = b.saving
    ? M.applying
    : b.dirty
      ? { id: 'admin.automation.builder.topBar.unsaved', defaultMessage: 'Unsaved changes' }
      : { id: 'admin.automation.builder.topBar.saved', defaultMessage: 'Saved' }
  return (
    <span role="status" className="wf-save-state">
      {b.dirty && b.canSave && !b.saving && b.status !== 'live' ? (
        <button type="button" title={intl.formatMessage(label)} onClick={b.save}>
          <Save size={14} />
          {intl.formatMessage(M.draftSave)}
        </button>
      ) : (
        intl.formatMessage(label)
      )}
    </span>
  )
}

export function WorkflowBuilderTopBar({
  builder: b,
  testing,
  onTest,
  onFix,
  onViewRuns,
  compact,
}: {
  builder: WorkflowBuilderState
  compact: boolean
  testing: boolean
  onTest: () => void
  onFix: () => void
  onViewRuns: () => void
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const [confirm, setConfirm] = useState<'pause' | 'publish' | null>(null)
  const json = b.graphDraft.mode === 'json'
  const live = b.status === 'live'
  const pause = live && !b.dirty
  const checking = !pause && b.checkingRecipients
  const publishLabel = t(live ? M.publish : M.setLive)
  const toggle = () => b.setEditorMode(json ? 'visual' : 'json')
  const back = t({
    id: 'admin.automation.builder.topBar.backToWorkflows',
    defaultMessage: 'Back to workflows',
  })
  const visual = t({ id: 'admin.automation.builder.topBar.visual', defaultMessage: 'Visual' })
  const history = () => b.setHistorySheetOpen(true)
  const actions = [
    { name: t(M.undo), Icon: Undo2, disabled: !b.canUndo, run: b.undo },
    { name: t(M.redo), Icon: Redo2, disabled: !b.canRedo, run: b.redo },
  ]
  return (
    <header className="wf-head">
      <div className="wf-name">
        <Link aria-label={back} title={back} to="/admin/settings/workflows">
          <ArrowLeft size={17} className="rtl:rotate-180" />
        </Link>
        <WorkflowName key={b.name} name={b.name} onCommit={b.changeName} />
        <WorkflowStatusBadge status={b.status} />
      </div>
      <div className="wf-tools">
        <div className="wf-undo">
          {actions.map(({ name, Icon, disabled, run }) => (
            <Button
              key={name}
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              title={name}
              aria-label={name}
              onClick={run}
            >
              <Icon />
            </Button>
          ))}
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t(M.options)} title={t(M.options)}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="wf-options">
            {compact &&
              actions.map(({ name, Icon, disabled, run }) => (
                <DropdownMenuItem key={name} disabled={disabled} onClick={run}>
                  <Icon />
                  {name}
                </DropdownMenuItem>
              ))}
            <DropdownMenuItem onClick={onViewRuns}>
              <ListChecks />
              {t({
                id: 'admin.automation.workflows.viewRuns',
                defaultMessage: 'View runs',
              })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={history}>
              <History />
              {t({
                id: 'admin.automation.builder.history.title',
                defaultMessage: 'Version history',
              })}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={toggle}>
              <Braces />
              {json
                ? visual
                : t({
                    id: 'admin.automation.builder.json.label',
                    defaultMessage: 'Workflow graph JSON',
                  })}
            </DropdownMenuItem>
            {!live && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!b.dirty || !b.canSave || b.busy} onClick={b.save}>
                  <Save />
                  {t(M.draftSave)}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="wf-divider" />
        {json ? (
          <Button variant="outline" size="sm" onClick={toggle}>
            {visual}
          </Button>
        ) : (
          !isStatusTriggerType(b.triggerType) && (
            <Button variant="outline" size="sm" aria-pressed={testing} onClick={onTest}>
              <FlaskConical />
              {t(M.test)}
            </Button>
          )
        )}
        <Button
          size="sm"
          variant={pause ? 'outline' : 'default'}
          disabled={b.busy || checking}
          aria-busy={checking || undefined}
          onClick={() => {
            if (pause) setConfirm('pause')
            else if (!b.canGoLive) onFix()
            else setConfirm('publish')
          }}
        >
          {pause
            ? t(M.pause)
            : b.canGoLive || checking
              ? publishLabel
              : t(M.finish, { count: b.issues.count || 1 })}
        </Button>
      </div>
      {confirm && (
        <WorkflowStatusDialog
          workflow={b}
          action={confirm === 'pause' ? 'pause' : live ? 'publish' : 'activate'}
          disabled={b.busy || (confirm === 'publish' && !b.canGoLive)}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            if (confirm === 'pause') b.pause()
            else b.setLive()
            setConfirm(null)
          }}
        />
      )}
    </header>
  )
}
