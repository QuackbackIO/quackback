/**
 * The control of one email on the Emails tab, in its row and in its sheet:
 * a switch, "Always sent", or a link to Workflows for an email a workflow
 * sends. A switch the viewer cannot change is disabled, with the reason
 * beside it and read with it.
 */
import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { Switch } from '@/components/ui/switch'
import type { EmailRowView } from './email-rows'

const messages = {
  always: 'Always sent',
  workflows: 'Set in Workflows',
  onlyTo: (who: string) => `Now only to ${who.toLowerCase()}`,
}

export function EmailRowControl({
  row,
  onToggle,
  pending = false,
  describedBy,
  canOpenWorkflows,
}: {
  row: EmailRowView
  onToggle: (on: boolean) => void
  /** The row is saving: the switch is locked until it lands. */
  pending?: boolean
  /** The element saying who a half-off row still reaches. */
  describedBy?: string
  canOpenWorkflows: boolean
}) {
  const reasonId = useId()
  if (row.mode === 'always') {
    return <span className="text-right text-[13px] text-muted-foreground">{messages.always}</span>
  }
  if (row.mode === 'workflow') {
    return canOpenWorkflows ? (
      <Link
        to="/admin/settings/workflows"
        className="relative z-10 text-right text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {messages.workflows} ›
      </Link>
    ) : (
      <span className="text-right text-[13px] text-muted-foreground">{messages.workflows}</span>
    )
  }
  return (
    <span className="email-row-control">
      {row.lockedReason && (
        <span id={reasonId} className="text-xs text-muted-foreground">
          {row.lockedReason}
        </span>
      )}
      <Switch
        checked={row.on}
        disabled={!row.canChange || pending}
        onCheckedChange={(checked) => onToggle(checked)}
        aria-label={row.name}
        aria-describedby={
          [row.lockedReason ? reasonId : null, describedBy].filter(Boolean).join(' ') || undefined
        }
      />
    </span>
  )
}

/** The grey line under a row's name: who still gets a half-off row, else its when line. */
export function rowSubline(row: EmailRowView): string | undefined {
  return row.onlyTo ? messages.onlyTo(row.onlyTo) : row.when
}
