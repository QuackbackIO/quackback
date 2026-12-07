/**
 * The control of one email on the Emails tab, in its row and in its sheet:
 * a switch, "Always sent", or a link to Workflows for an email a workflow
 * sends. A switch the viewer cannot change is disabled, with the reason
 * beside it and read with it.
 */
import { useId } from 'react'
import { defineMessages, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { Switch } from '@/components/ui/switch'
import { SHARED_WORDS, type EmailRowView, type SentTo } from './email-rows'

const messages = defineMessages({
  workflows: {
    id: 'admin.settings.workspace.email.control.workflows',
    defaultMessage: 'Set in Workflows',
  },
})

/** Who a half-off row still reaches. */
const ONLY_TO: Record<SentTo, MessageDescriptor> = defineMessages({
  customers: {
    id: 'admin.settings.workspace.email.control.onlyToCustomers',
    defaultMessage: 'Now only to customers',
  },
  team: {
    id: 'admin.settings.workspace.email.control.onlyToTeam',
    defaultMessage: 'Now only to your team',
  },
  both: {
    id: 'admin.settings.workspace.email.control.onlyToBoth',
    defaultMessage: 'Now only to customers and team',
  },
  subscribers: {
    id: 'admin.settings.workspace.email.control.onlyToSubscribers',
    defaultMessage: 'Now only to subscribers',
  },
})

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
  const intl = useIntl()
  const reasonId = useId()
  const name = intl.formatMessage(row.name)
  if (row.mode === 'always') {
    return (
      <span className="text-end text-[13px] text-muted-foreground">
        {intl.formatMessage(SHARED_WORDS.always)}
      </span>
    )
  }
  if (row.mode === 'workflow') {
    return canOpenWorkflows ? (
      <Link
        to="/admin/settings/workflows"
        className="relative z-10 text-end text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {intl.formatMessage(messages.workflows)} ›
      </Link>
    ) : (
      <span className="text-end text-[13px] text-muted-foreground">
        {intl.formatMessage(messages.workflows)}
      </span>
    )
  }
  return (
    <span className="email-row-control">
      {row.lockedReason && (
        <span id={reasonId} className="text-xs text-muted-foreground">
          {intl.formatMessage(row.lockedReason)}
        </span>
      )}
      <Switch
        checked={row.on}
        disabled={!row.canChange || pending}
        onCheckedChange={(checked) => onToggle(checked)}
        aria-label={name}
        aria-describedby={
          [row.lockedReason ? reasonId : null, describedBy].filter(Boolean).join(' ') || undefined
        }
      />
    </span>
  )
}

/** The grey line under a row's name: who still gets a half-off row, else its when line. */
export function rowSubline(intl: IntlShape, row: EmailRowView): string | undefined {
  if (row.onlyTo) return intl.formatMessage(ONLY_TO[row.onlyTo])
  return row.when ? intl.formatMessage(row.when) : undefined
}
