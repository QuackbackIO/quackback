/**
 * The floating bulk-action bar (support platform §4.6): appears while a
 * multi-selection is active (or while a value menu is being surfaced for the
 * single open conversation) and applies one action — macro reply, assign, team,
 * priority, due date, snooze, label, or close — to the whole target set. It owns no server logic: the
 * inbox route wires each control to the bulk mutation (many rows) or the single
 * conversation fns (the active thread), and toasts the summary.
 *
 * The value menus are controlled (`openMenu`) so the command bar / keyboard layer
 * can pop the right one open without a second source of truth.
 */
import { MESSAGES } from './bulk-action-bar-messages'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { XMarkIcon, ChevronUpIcon } from '@heroicons/react/24/solid'
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import type { ConversationPriority } from '@/lib/shared/conversation/types'
import { useAdminTeamMembers } from '@/lib/client/hooks/use-team-members'
import { useConversationTags } from '@/lib/client/hooks/use-conversation-tags'
import { useInboxTeams } from '@/components/admin/conversation/inbox-nav-sidebar'
import { PriorityMenuItems } from '@/components/admin/conversation/priority-control'
import { AssigneeMenuItems } from '@/components/admin/conversation/assignee-control'
import { macrosQuery } from '@/lib/client/queries/macros'
import { tomorrowAt, inHours, nextMondayAt } from '@/lib/shared/utils'
import { ticketDueBounds } from '@/lib/shared/ticket-due'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { DateTimePicker } from '@/components/ui/datetime-picker'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/shared/utils'

/** The value menus the bar can pop open on demand. */
export type BulkMenuId = 'assign' | 'assign_team' | 'priority' | 'due' | 'snooze' | 'tag' | 'macro'

export interface BulkActionBarProps {
  /** Number of conversations the action targets. */
  count: number
  /** True when the target is the single open conversation, not a multi-selection. */
  solo: boolean
  pending: boolean
  /** Which value menu is open (command-bar / keyboard driven); null = none. */
  openMenu: BulkMenuId | null
  onOpenMenuChange: (menu: BulkMenuId | null) => void
  /** Clear the selection (or dismiss the bar in solo mode). */
  onClear: () => void
  onAssign: (assignTo: string | null) => void
  onAssignTeam: (teamId: string) => void
  onPriority: (priority: ConversationPriority) => void
  /** Set (ISO instant) or clear (null) the due date on every target ticket. A
   *  conversation targets its linked customer ticket; one with none is
   *  skipped by the route. */
  onSetDue: (dueAt: string | null) => void
  onSnooze: (until: string | null) => void
  /** Apply an existing label to the whole target set. */
  onTag: (tagId: string) => void
  /** Reply to every target with a macro: the rendered body posts immediately. */
  onMacro: (macroId: string) => void
  onClose: () => void
  /** True when the target includes at least one ticket — snooze has no
   *  ticket-row equivalent (UNIFIED-INBOX-SPEC.md §2.5), so its trigger is
   *  disabled rather than silently no-op'd. */
  disableSnooze?: boolean
  /** True when the target includes at least one ticket — tickets carry no
   *  labels, so the trigger is disabled for the same reason as snooze. */
  disableTag?: boolean
  /** True when the target includes at least one ticket — a macro reply posts
   *  a conversation message, so the trigger is disabled for ticket targets. */
  disableMacro?: boolean
  /** True when no target has a ticket to date (no ticket rows, and no
   *  conversation with a linked ticket). */
  disableDue?: boolean
  /** Spam-view mode: the bar offers ONLY the spam-lifecycle actions (restore,
   *  delete forever) — triage actions are meaningless on a spam-ended thread. */
  spam?: boolean
  /** Restore every spam-ended target to the open queue. */
  onRestore?: () => void
  /** Permanently delete every spam-ended target (confirmed in the bar). */
  onDeleteForever?: () => void
}

const triggerClass =
  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50'

export function BulkActionBar({
  count,
  solo,
  pending,
  openMenu,
  onOpenMenuChange,
  onClear,
  onAssign,
  onAssignTeam,
  onPriority,
  onSetDue,
  onSnooze,
  onTag,
  onMacro,
  onClose,
  disableSnooze,
  disableTag,
  disableMacro,
  disableDue,
  spam,
  onRestore,
  onDeleteForever,
}: BulkActionBarProps) {
  const intl = useOptionalIntl()
  const { data: members } = useAdminTeamMembers()
  const { data: teams } = useInboxTeams()
  // Only fetch the label taxonomy once its menu is actually open.
  const { data: tags } = useConversationTags({ enabled: openMenu === 'tag' })
  // Same lazy fetch for the macro list — the support-surface macros only.
  const { data: macros } = useQuery({ ...macrosQuery('support'), enabled: openMenu === 'macro' })
  // Two-step gate for the one irreversible action the bar offers.
  const [confirmDelete, setConfirmDelete] = useState(false)

  // Controlled open/close for one menu, so the command bar can pop it open.
  const menuOpen = (id: BulkMenuId) => ({
    open: openMenu === id,
    onOpenChange: (o: boolean) => onOpenMenuChange(o ? id : null),
  })

  // Spam-view mode: only the spam-lifecycle actions. Triage menus (assign,
  // priority, snooze, tag, macro, close) operate on live threads and would be
  // no-ops or lies against a spam-ended one.
  if (spam) {
    return (
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
        <div
          role="toolbar"
          aria-label={intl.formatMessage(MESSAGES.bulkActions)}
          className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
        >
          <button
            type="button"
            onClick={onClear}
            aria-label={intl.formatMessage(solo ? MESSAGES.dismiss : MESSAGES.clearSelection)}
            className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <XMarkIcon className="size-4" />
          </button>
          <span className="px-1.5 text-xs font-semibold whitespace-nowrap">
            {solo
              ? intl.formatMessage(MESSAGES.thisConversation)
              : intl.formatMessage(MESSAGES.selected, { count })}
          </span>
          <span className="mx-1 h-5 w-px bg-border" />
          <button type="button" onClick={onRestore} disabled={pending} className={triggerClass}>
            {intl.formatMessage(MESSAGES.restore)}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            disabled={pending}
            className={cn(triggerClass, 'text-destructive hover:bg-destructive/10')}
          >
            {intl.formatMessage(MESSAGES.deleteForever)}
          </button>
        </div>
        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {intl.formatMessage(MESSAGES.deleteForeverTitle, { count: solo ? 0 : count })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {intl.formatMessage(MESSAGES.thisPermanentlyDeletesThe)}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setConfirmDelete(false)
                  onDeleteForever?.()
                }}
              >
                {intl.formatMessage(MESSAGES.deletePermanently)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    )
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={intl.formatMessage(MESSAGES.bulkActions2)}
        className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
      >
        <button
          type="button"
          onClick={onClear}
          aria-label={intl.formatMessage(solo ? MESSAGES.dismiss : MESSAGES.clearSelection)}
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <XMarkIcon className="size-4" />
        </button>
        <span className="px-1.5 text-xs font-semibold whitespace-nowrap">
          {solo
            ? intl.formatMessage(MESSAGES.thisConversation)
            : intl.formatMessage(MESSAGES.selected, { count })}
        </span>
        <span className="mx-1 h-5 w-px bg-border" />

        {/* Macro. Replies to every target at once: the body renders against
            each conversation's own visitor context and posts immediately, then
            the macro's bundled actions run. A macro reply is a conversation
            message, so the trigger is disabled for ticket targets. */}
        <DropdownMenu {...menuOpen('macro')}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={pending || disableMacro}
              title={disableMacro ? intl.formatMessage(MESSAGES.notForTickets) : undefined}
              className={triggerClass}
            >
              {intl.formatMessage(MESSAGES.macro)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="max-h-72 overflow-y-auto">
            {macros?.macros && macros.macros.length > 0 ? (
              macros.macros.map((m) => (
                <DropdownMenuItem
                  key={m.id}
                  onClick={() => onMacro(m.id)}
                  className="flex items-center gap-2"
                >
                  <span className="truncate">{m.name}</span>
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>{intl.formatMessage(MESSAGES.noMacros)}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Assign to a teammate */}
        <DropdownMenu {...menuOpen('assign')}>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={pending} className={triggerClass}>
              {intl.formatMessage(MESSAGES.assign)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="max-h-72 overflow-y-auto">
            <AssigneeMenuItems members={members} onSelect={onAssign} />
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Assign to a team */}
        <DropdownMenu {...menuOpen('assign_team')}>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={pending} className={triggerClass}>
              {intl.formatMessage(MESSAGES.team)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="max-h-72 overflow-y-auto">
            {teams && teams.length > 0 ? (
              teams.map((t) => (
                <DropdownMenuItem
                  key={t.id}
                  onClick={() => onAssignTeam(t.id)}
                  className="flex items-center gap-2"
                >
                  <span
                    className={cn('inline-block size-2 shrink-0 rounded-full')}
                    style={{ backgroundColor: t.color }}
                  />
                  <span className="truncate">{t.name}</span>
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>{intl.formatMessage(MESSAGES.noTeams)}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Priority */}
        <DropdownMenu {...menuOpen('priority')}>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={pending} className={triggerClass}>
              {intl.formatMessage(MESSAGES.priority)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top">
            <PriorityMenuItems onSelect={onPriority} />
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Due date. Tickets carry the date, so a conversation stands in for
            its linked customer ticket and the trigger is disabled when no
            target has one. */}
        <BulkDueMenu
          open={openMenu === 'due'}
          onOpenChange={(o) => onOpenMenuChange(o ? 'due' : null)}
          disabled={pending || !!disableDue}
          onSetDue={onSetDue}
        />

        {/* Tag. Applies an EXISTING tag to every target — creating taxonomy
            stays in the per-conversation editor, which holds the color picker
            and the manage_tags-gated create. Tickets carry no tags, so the
            trigger is disabled rather than silently no-op'd. */}
        <DropdownMenu {...menuOpen('tag')}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={pending || disableTag}
              title={disableTag ? intl.formatMessage(MESSAGES.notForTickets) : undefined}
              className={triggerClass}
            >
              {intl.formatMessage(MESSAGES.tag)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="max-h-72 overflow-y-auto">
            {tags && tags.length > 0 ? (
              tags.map((t) => (
                <DropdownMenuItem
                  key={t.id}
                  onClick={() => onTag(t.id)}
                  className="flex items-center gap-2"
                >
                  <span
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: t.color }}
                  />
                  <span className="truncate">{t.name}</span>
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>{intl.formatMessage(MESSAGES.noTags)}</DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Snooze (presets mirror the single-conversation status control). No
            ticket-row equivalent, so it's disabled rather than silently
            no-op'd whenever the target includes a ticket. */}
        <DropdownMenu {...menuOpen('snooze')}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={pending || disableSnooze}
              title={disableSnooze ? intl.formatMessage(MESSAGES.notForTickets) : undefined}
              className={triggerClass}
            >
              {intl.formatMessage(MESSAGES.snooze)}
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top">
            <DropdownMenuLabel className="text-muted-foreground">
              {intl.formatMessage(MESSAGES.snoozeUntil)}
            </DropdownMenuLabel>
            <DropdownMenuItem onClick={() => onSnooze(inHours(4).toISOString())}>
              {intl.formatMessage(MESSAGES.laterToday)}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onSnooze(tomorrowAt(9).toISOString())}>
              {intl.formatMessage(MESSAGES.tomorrow)}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onSnooze(nextMondayAt(9).toISOString())}>
              {intl.formatMessage(MESSAGES.nextWeek)}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onSnooze(null)}>
              {intl.formatMessage(MESSAGES.untilTheyReply)}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <span className="mx-1 h-5 w-px bg-border" />
        <button
          type="button"
          onClick={onClose}
          disabled={pending}
          className={cn(triggerClass, 'text-muted-foreground hover:text-foreground')}
        >
          {intl.formatMessage(MESSAGES.close)}
        </button>
      </div>
    </div>
  )
}

/**
 * The bar's Due date menu: quick presets, a "Pick a date" popover holding a
 * date-and-time picker bounded by the teammate window, and Clear. The picker
 * popover anchors to the trigger so it opens where the menu was.
 */
function BulkDueMenu({
  open,
  onOpenChange,
  disabled,
  onSetDue,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  disabled: boolean
  onSetDue: (dueAt: string | null) => void
}) {
  const intl = useIntl()
  const [pickOpen, setPickOpen] = useState(false)
  const [picked, setPicked] = useState<Date | undefined>(undefined)
  const [bounds, setBounds] = useState(() => ticketDueBounds('team'))

  const openPicker = () => {
    setPicked(undefined)
    setBounds(ticketDueBounds('team'))
    setPickOpen(true)
  }

  return (
    <Popover open={pickOpen} onOpenChange={setPickOpen}>
      <PopoverAnchor asChild>
        <span className="inline-flex">
          <DropdownMenu open={open} onOpenChange={onOpenChange}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                title={
                  disabled
                    ? intl.formatMessage({
                        id: 'admin.inbox.bulk.due.ticketsOnly',
                        defaultMessage: 'Only available for tickets',
                      })
                    : undefined
                }
                className={triggerClass}
              >
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.label',
                  defaultMessage: 'Due date',
                })}
                <ChevronUpIcon className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
              <DropdownMenuItem onClick={() => onSetDue(inHours(24).toISOString())}>
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.in24Hours',
                  defaultMessage: 'In 24 hours',
                })}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onSetDue(tomorrowAt(17).toISOString())}>
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.tomorrow',
                  defaultMessage: 'Tomorrow',
                })}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onSetDue(nextMondayAt(9).toISOString())}>
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.nextMonday',
                  defaultMessage: 'Next Monday',
                })}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openPicker}>
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.pick',
                  defaultMessage: 'Pick a date',
                })}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onSetDue(null)}>
                {intl.formatMessage({
                  id: 'admin.inbox.bulk.due.clear',
                  defaultMessage: 'Clear due date',
                })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </PopoverAnchor>
      <PopoverContent side="top" className="flex w-72 flex-col gap-2 p-3">
        <DateTimePicker
          value={picked}
          onChange={setPicked}
          minDate={bounds.min}
          maxDate={bounds.max}
          className="w-full"
        />
        <Button
          size="sm"
          disabled={!picked}
          onClick={() => {
            if (!picked) return
            setPickOpen(false)
            onSetDue(picked.toISOString())
          }}
        >
          {intl.formatMessage({ id: 'admin.inbox.bulk.due.apply', defaultMessage: 'Set due date' })}
        </Button>
      </PopoverContent>
    </Popover>
  )
}
