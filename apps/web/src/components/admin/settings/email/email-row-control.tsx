/**
 * The control of one email in its row on the Emails tab: a switch, or a link
 * to Workflows for an email a workflow sends. A switch the viewer cannot
 * change is disabled; the row says why.
 */
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { Switch } from '@/components/ui/switch'
import type { EmailRowView, SentTo } from './email-rows'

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
  /** The row's grey lines: who a half-off row still reaches, why a switch is locked. */
  describedBy?: string
  canOpenWorkflows: boolean
}) {
  const intl = useIntl()
  const name = intl.formatMessage(row.name)
  if (row.mode === 'workflow') {
    return canOpenWorkflows ? (
      <Link
        to="/admin/settings/workflows"
        className="text-end text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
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
      <Switch
        checked={row.on}
        disabled={!row.canChange || pending}
        onCheckedChange={(checked) => onToggle(checked)}
        aria-label={name}
        aria-describedby={describedBy}
      />
    </span>
  )
}

/** The grey lines under a row's name: who still gets a half-off row or when it goes, and why its switch is locked. */
export function rowSublines(row: EmailRowView): MessageDescriptor[] {
  return [row.onlyTo ? ONLY_TO[row.onlyTo] : row.when, row.lockedReason].filter((line) => !!line)
}
