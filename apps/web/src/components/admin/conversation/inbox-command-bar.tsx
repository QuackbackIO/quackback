/**
 * The inbox command bar (support platform §4.6): a controlled Cmd-K palette over
 * the cmdk-backed ui/command primitives, wrapped in a Dialog (the primitive has
 * no CommandDialog export). Reads INBOX_ACTIONS for its rows, fuzzy-filters by
 * label, groups by `group`, greys out actions that can't run in the current
 * context, and reports the chosen id to the parent. It owns no behavior — the
 * parent supplies `onAction`.
 */
import { INBOX_ACTION_GROUP_LABELS, INBOX_ACTION_LABELS } from './inbox-action-labels'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { memo } from 'react'
import {
  INBOX_ACTIONS,
  INBOX_ACTION_GROUP_ORDER,
  isInboxActionEnabled,
  type InboxActionId,
} from '@/lib/shared/conversation/inbox-actions'
import { formatTicketNumber } from '@/lib/shared/tickets'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

export interface InboxCommandBarProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAction: (id: InboxActionId) => void
  hasSelection: boolean
  hasActiveConversation: boolean
  /** True when the target (selection, or the solo active item) includes a
   *  ticket — disables the Snooze row (UNIFIED-INBOX-SPEC.md §2.5). */
  hasTicketTarget?: boolean
  /** True when the solo active conversation already carries a linked customer
   *  ticket (one-row rule) — greys out Create ticket (never mint an orphan)
   *  and enables the Open ticket row in its place. */
  hasLinkedTicket?: boolean
  /** The linked ticket's number, so the Open ticket row can read
   *  "Open ticket #N" (falls back to the bare "Open ticket" label). */
  linkedTicketNumber?: number
  /** True when the detail panel's Copilot tab exists for this viewer right
   *  now (flag + copilot.use + ≥xl viewport) — gates the Ask Copilot row. */
  copilotAvailable?: boolean
  /** True when the target resolves to at least one ticket (a ticket row, or
   *  a conversation with a linked customer ticket) — gates Set due date. */
  hasDueTarget?: boolean
}

export const InboxCommandBar = memo(function InboxCommandBar({
  open,
  onOpenChange,
  onAction,
  hasSelection,
  hasActiveConversation,
  hasTicketTarget,
  hasLinkedTicket,
  linkedTicketNumber,
  copilotAvailable,
  hasDueTarget,
}: InboxCommandBarProps) {
  const intl = useOptionalIntl()
  function run(id: InboxActionId) {
    onAction(id)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-w-lg overflow-hidden p-0">
        <DialogTitle className="sr-only">
          {intl.formatMessage({
            id: 'admin.inbox.inboxCommandBar.inboxCommands',
            defaultMessage: 'Inbox commands',
          })}
        </DialogTitle>
        <Command
          // cmdk defaults to filtering by an item's `value`; we set that to the
          // label so search matches what the user reads.
          className="[&_[cmdk-group-heading]]:px-3"
        >
          <CommandInput
            placeholder={intl.formatMessage({
              id: 'admin.inbox.inboxCommandBar.typeACommand',
              defaultMessage: 'Type a command…',
            })}
          />
          <CommandList>
            <CommandEmpty>
              {intl.formatMessage({
                id: 'admin.inbox.inboxCommandBar.noCommandsFound',
                defaultMessage: 'No commands found.',
              })}
            </CommandEmpty>
            {INBOX_ACTION_GROUP_ORDER.map((group) => {
              const items = INBOX_ACTIONS.filter((a) => a.group === group)
              if (items.length === 0) return null
              return (
                <CommandGroup
                  key={group}
                  heading={intl.formatMessage(INBOX_ACTION_GROUP_LABELS[group])}
                >
                  {items.map((action) => {
                    const disabled = !isInboxActionEnabled(action, {
                      hasActiveConversation,
                      hasSelection,
                      hasTicketTarget,
                      hasLinkedTicket,
                      copilotAvailable,
                      hasDueTarget,
                    })
                    const label =
                      action.id === 'open_ticket' && linkedTicketNumber != null
                        ? intl.formatMessage(
                            {
                              id: 'admin.inbox.actions.openTicketNumber',
                              defaultMessage: 'Open ticket {number}',
                            },
                            { number: formatTicketNumber(linkedTicketNumber) }
                          )
                        : intl.formatMessage(INBOX_ACTION_LABELS[action.id])
                    return (
                      <CommandItem
                        key={action.id}
                        value={label}
                        keywords={[action.id, action.group]}
                        disabled={disabled}
                        onSelect={() => run(action.id)}
                      >
                        <span>{label}</span>
                        {action.shortcut && (
                          <kbd className="bg-muted text-muted-foreground ms-auto rounded border px-1.5 py-0.5 text-xs">
                            {action.shortcut}
                          </kbd>
                        )}
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )
            })}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
})
