/**
 * Routing UI for chat-style integrations (Slack, Discord, Teams).
 *
 * Lets admins pick a destination channel per event with optional board filter.
 *
 * NOT for ticket-creation integrations (Jira, Linear, Asana) or
 * broadcast/digest integrations (email, webhooks). Those have a different
 * mental model and should get their own UI rather than be forced through here.
 */

import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useState, useRef, useMemo, useEffect, type ReactNode, type CSSProperties } from 'react'
import {
  ArrowPathIcon,
  XMarkIcon,
  PlusIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  ChevronUpDownIcon,
  CheckIcon,
} from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/shared/utils'
import { isBoardScopedEvent } from '@/lib/shared/board-scoped-events'
import {
  useAddNotificationChannel,
  useUpdateNotificationChannel,
  useRemoveNotificationChannel,
} from '@/lib/client/mutations'
import type { EventType } from '@/lib/server/events/types'
import { errorText } from '@/lib/client/error-text'
import type { MonitorAlertEventType } from '@/lib/shared/status-monitor-alert'

// ============================================
// Public types
// ============================================

export interface Channel {
  id: string
  name: string
  /** False when the integration can't post here (e.g. its bot can't see the channel). */
  canPost?: boolean
}

export interface NotificationChannel {
  channelId: string
  events: { eventType: string; enabled: boolean }[]
  boardIds: string[] | null
}

export interface EventConfig {
  /** An event type; a monitor's Down alerts and Up alerts are chosen by their own. */
  id: EventType | MonitorAlertEventType
  label: string
  shortLabel: string
  description: string
  /** Column group (e.g. Feedback, Support). When any event has one, the table
   *  labels its column groups and a new channel starts with nothing picked,
   *  so different kinds of notice are never mixed by default. */
  group?: string
}

export interface Board {
  id: string
  name: string
}

interface NotificationChannelRouterProps<TChannel extends Channel> {
  integrationId: string
  enabled: boolean
  events: EventConfig[]
  channels: TChannel[]
  notificationChannels: NotificationChannel[]
  boards: Board[]
  loadingChannels: boolean
  channelError: string | null
  onRefreshChannels: () => void
  renderChannelIcon: (channel: TChannel | undefined) => ReactNode
}

// ============================================
// Public component
// ============================================

export function NotificationChannelRouter<TChannel extends Channel>(
  props: NotificationChannelRouterProps<TChannel>
) {
  const [addDialogOpen, setAddDialogOpen] = useState(false)
  const existingChannelIds = useMemo(
    () => props.notificationChannels.map((c) => c.channelId),
    [props.notificationChannels]
  )

  return (
    <div className="space-y-3">
      {props.channelError && <p className="text-sm text-destructive">{props.channelError}</p>}

      {props.notificationChannels.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border/50 p-8 text-center">
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.noNotificationChannelsConfigured"
              defaultMessage="No notification channels configured yet."
            />
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3 gap-1.5"
            onClick={() => setAddDialogOpen(true)}
            disabled={!props.enabled}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.addYourFirstChannel"
              defaultMessage="Add your first channel"
            />
          </Button>
        </div>
      ) : (
        <RoutingTable<TChannel>
          channels={props.notificationChannels}
          channelInfoList={props.channels}
          integrationId={props.integrationId}
          disabled={!props.enabled}
          boards={props.boards}
          events={props.events}
          renderChannelIcon={props.renderChannelIcon}
          onAddChannel={props.enabled ? () => setAddDialogOpen(true) : undefined}
        />
      )}

      <AddChannelDialog<TChannel>
        open={addDialogOpen}
        onOpenChange={setAddDialogOpen}
        integrationId={props.integrationId}
        channels={props.channels}
        loadingChannels={props.loadingChannels}
        existingChannelIds={existingChannelIds}
        boards={props.boards}
        events={props.events}
        renderChannelIcon={props.renderChannelIcon}
        onRefreshChannels={props.onRefreshChannels}
      />
    </div>
  )
}

// ============================================
// Helpers
// ============================================

/** Consecutive runs of events sharing a group, or null when nothing is grouped. */
function eventGroups(events: EventConfig[]): { name: string; events: EventConfig[] }[] | null {
  if (!events.some((e) => e.group)) return null
  const groups: { name: string; events: EventConfig[] }[] = []
  for (const event of events) {
    const name = event.group ?? ''
    const last = groups.at(-1)
    if (last && last.name === name) last.events.push(event)
    else groups.push({ name, events: [event] })
  }
  return groups
}

/** Events that open a new group after the first, drawn with a divider before them. */
function groupStarts(events: EventConfig[]): Set<string> {
  const groups = eventGroups(events)
  return new Set((groups ?? []).slice(1).map((g) => g.events[0].id))
}

function getBoardSummary(intl: IntlShape, channel: NotificationChannel, boards: Board[]): string {
  if (!channel.boardIds?.length) {
    return intl.formatMessage({
      id: 'admin.settings.integrations.channelRouter.allBoards',
      defaultMessage: 'All boards',
    })
  }
  const count = channel.boardIds.length
  const firstName = boards.find((b) => b.id === channel.boardIds![0])?.name
  if (count === 1 && firstName) return firstName
  if (firstName) {
    return intl.formatMessage(
      {
        id: 'admin.settings.integrations.channelRouter.boardAndMore',
        defaultMessage: '{name} + {count} more',
      },
      { name: firstName, count: count - 1 }
    )
  }
  return intl.formatMessage(
    {
      id: 'admin.settings.integrations.channelRouter.boardCount',
      defaultMessage: '{count, plural, one {# board} other {# boards}}',
    },
    { count }
  )
}

/**
 * Inline grid-template-columns for the routing table.
 *
 * Built as inline style instead of a `grid-cols-[...]` Tailwind class because
 * Tailwind's JIT scanner only emits CSS for class strings it sees literally
 * in source — a dynamic template-literal class wouldn't get its CSS generated
 * and the grid would silently collapse.
 */
function tableGridStyle(eventCount: number): CSSProperties {
  return { gridTemplateColumns: `minmax(12rem,1fr) ${'5rem '.repeat(eventCount).trim()}` }
}

// ============================================
// Internal component interfaces
// ============================================

interface RoutingTableProps<TChannel extends Channel> {
  channels: NotificationChannel[]
  channelInfoList: TChannel[]
  integrationId: string
  disabled: boolean
  boards: Board[]
  events: EventConfig[]
  renderChannelIcon: (channel: TChannel | undefined) => ReactNode
  onAddChannel?: () => void
}

interface AddChannelDialogProps<TChannel extends Channel> {
  open: boolean
  onOpenChange: (open: boolean) => void
  integrationId: string
  channels: TChannel[]
  loadingChannels: boolean
  existingChannelIds: string[]
  boards: Board[]
  events: EventConfig[]
  renderChannelIcon: (channel: TChannel | undefined) => ReactNode
  onRefreshChannels: () => void
}

// ============================================
// Searchable Channel Picker
// ============================================

function ChannelPicker<TChannel extends Channel>({
  channels,
  value,
  onSelect,
  loading,
  onRefresh,
  renderChannelIcon,
  placeholder: placeholderProp,
}: {
  channels: TChannel[]
  value: string
  onSelect: (channelId: string) => void
  loading?: boolean
  onRefresh?: () => void
  renderChannelIcon: (channel: TChannel | undefined) => ReactNode
  placeholder?: string
}) {
  const intl = useIntl()
  const placeholder =
    placeholderProp ??
    intl.formatMessage({
      id: 'admin.settings.integrations.channelRouter.selectChannel',
      defaultMessage: 'Select a channel…',
    })
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const selected = channels.find((c) => c.id === value)
  const filtered = useMemo(
    () =>
      search
        ? channels.filter((c) => c.name.toLowerCase().includes(search.toLowerCase()))
        : channels,
    [channels, search]
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-label={intl.formatMessage({
            id: 'admin.settings.integrations.notificationChannelRouter.channel',
            defaultMessage: 'Channel',
          })}
          aria-expanded={open}
          className="w-full justify-between font-normal"
        >
          {loading ? (
            <span className="flex items-center gap-2 text-muted-foreground">
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              <FormattedMessage
                id="admin.settings.integrations.notificationChannelRouter.loadingChannels"
                defaultMessage="Loading channels…"
              />
            </span>
          ) : selected ? (
            <span className="flex items-center gap-2">
              {renderChannelIcon(selected)}
              {selected.name}
            </span>
          ) : (
            <span className="text-muted-foreground">{placeholder}</span>
          )}
          <ChevronUpDownIcon className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--anchor-width) p-0" align="start" initialFocus={inputRef}>
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <MagnifyingGlassIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={intl.formatMessage({
              id: 'admin.settings.integrations.notificationChannelRouter.searchChannels',
              defaultMessage: 'Search channels…',
            })}
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              title={intl.formatMessage({
                id: 'admin.settings.integrations.notificationChannelRouter.refreshChannels',
                defaultMessage: 'Refresh channels',
              })}
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
        <div className="max-h-[200px] overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <div className="px-2 py-4 text-center text-sm text-muted-foreground">
              {search
                ? intl.formatMessage({
                    id: 'admin.settings.integrations.channelRouter.noMatch',
                    defaultMessage: 'No channels match your search.',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.integrations.channelRouter.noneAvailable',
                    defaultMessage: 'No channels available.',
                  })}
            </div>
          ) : (
            filtered.map((channel) => {
              const blocked = channel.canPost === false
              return (
                <button
                  key={channel.id}
                  type="button"
                  disabled={blocked}
                  title={
                    blocked
                      ? intl.formatMessage({
                          id: 'admin.settings.integrations.channelRouter.noAccessHint',
                          defaultMessage: 'Give the bot access to this channel, then refresh',
                        })
                      : undefined
                  }
                  className={cn(
                    'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm transition-colors',
                    channel.id === value ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50',
                    blocked && 'cursor-not-allowed text-muted-foreground hover:bg-transparent'
                  )}
                  onClick={() => {
                    onSelect(channel.id)
                    setOpen(false)
                    setSearch('')
                  }}
                >
                  {renderChannelIcon(channel)}
                  <span className="truncate">{channel.name}</span>
                  {blocked && (
                    <span className="ms-auto shrink-0 text-xs">
                      <FormattedMessage
                        id="admin.settings.integrations.notificationChannelRouter.noAccess"
                        defaultMessage="No access"
                      />
                    </span>
                  )}
                </button>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

// ============================================
// Board Filter (searchable multi-select)
// ============================================

function BoardFilterCombobox({
  boardIds,
  boards,
  onBoardIdsChange,
  disabled,
  ariaLabel: ariaLabelProp,
}: {
  boardIds: string[] | null
  boards: Board[]
  onBoardIdsChange: (boardIds: string[] | null) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  const intl = useIntl()
  const ariaLabel =
    ariaLabelProp ??
    intl.formatMessage({
      id: 'admin.settings.integrations.channelRouter.boardFilter',
      defaultMessage: 'Board filter',
    })
  const [open, setOpen] = useState(false)
  const isAllBoards = !boardIds?.length
  const selectedSet = useMemo(() => new Set(boardIds ?? []), [boardIds])

  const triggerLabel = useMemo(() => {
    if (isAllBoards)
      return intl.formatMessage({
        id: 'admin.settings.integrations.channelRouter.allBoards',
        defaultMessage: 'All boards',
      })
    if (boardIds!.length === 1) {
      return boards.find((b) => b.id === boardIds![0])?.name ?? '1 board'
    }
    return `${boardIds!.length} boards`
  }, [isAllBoards, boardIds, boards, intl])

  const toggleBoard = (id: string) => {
    if (selectedSet.has(id)) {
      const next = (boardIds ?? []).filter((b) => b !== id)
      onBoardIdsChange(next.length > 0 ? next : null)
    } else {
      onBoardIdsChange([...(boardIds ?? []), id])
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          <span className={cn('truncate', isAllBoards && 'text-muted-foreground')}>
            {triggerLabel}
          </span>
          <ChevronUpDownIcon className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--anchor-width) p-0">
        {open && (
          <Command>
            <CommandInput
              placeholder={intl.formatMessage({
                id: 'admin.settings.integrations.notificationChannelRouter.searchBoards',
                defaultMessage: 'Search boards…',
              })}
            />
            <CommandList>
              <CommandEmpty>
                <FormattedMessage
                  id="admin.settings.integrations.notificationChannelRouter.noBoardsFound"
                  defaultMessage="No boards found."
                />
              </CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value="__all_boards__"
                  onSelect={() => {
                    onBoardIdsChange(null)
                    setOpen(false)
                  }}
                >
                  <CheckIcon
                    className={cn('me-2 h-4 w-4', isAllBoards ? 'opacity-100' : 'opacity-0')}
                  />
                  <FormattedMessage
                    id="admin.settings.integrations.notificationChannelRouter.allBoards"
                    defaultMessage="All boards"
                  />
                </CommandItem>
              </CommandGroup>
              {boards.length > 0 && <CommandSeparator />}
              <CommandGroup>
                {boards.map((board) => (
                  <CommandItem
                    key={board.id}
                    value={board.name}
                    onSelect={() => toggleBoard(board.id)}
                  >
                    <CheckIcon
                      className={cn(
                        'me-2 h-4 w-4',
                        selectedSet.has(board.id) ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                    <span className="truncate">{board.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  )
}

// ============================================
// Channel Row (table row with expandable detail)
// ============================================

function ChannelRow<TChannel extends Channel>({
  channel,
  channelInfo,
  integrationId,
  disabled,
  expanded,
  onToggleExpand,
  boards,
  hasBorder,
  events,
  renderChannelIcon,
}: {
  channel: NotificationChannel
  channelInfo: TChannel | undefined
  integrationId: string
  disabled: boolean
  expanded: boolean
  onToggleExpand: () => void
  boards: Board[]
  hasBorder: boolean
  events: EventConfig[]
  renderChannelIcon: (c: TChannel | undefined) => ReactNode
}) {
  const intl = useIntl()
  const updateMutation = useUpdateNotificationChannel()
  const removeMutation = useRemoveNotificationChannel()
  const [confirmRemove, setConfirmRemove] = useState(false)

  const channelName = channelInfo?.name || channel.channelId
  const saving = updateMutation.isPending
  const hasFilter = !!channel.boardIds?.length

  const handleEventToggle = (eventId: string, checked: boolean) => {
    updateMutation.mutate({
      integrationId,
      channelId: channel.channelId,
      events: events.map((e) => ({
        eventType: e.id,
        enabled:
          e.id === eventId
            ? checked
            : (channel.events.find((ev) => ev.eventType === e.id)?.enabled ?? false),
      })),
      boardIds: channel.boardIds,
    })
  }

  const handleBoardIdsChange = (boardIds: string[] | null) => {
    updateMutation.mutate({
      integrationId,
      channelId: channel.channelId,
      events: events.map((e) => ({
        eventType: e.id,
        enabled: channel.events.find((ev) => ev.eventType === e.id)?.enabled ?? false,
      })),
      boardIds,
    })
  }

  // Closing the confirmation drops a failed attempt so reopening starts clean.
  const handleConfirmRemoveChange = (open: boolean) => {
    setConfirmRemove(open)
    if (!open) removeMutation.reset()
  }

  const starts = groupStarts(events)
  const showBoardFilter = channel.events.some((e) => e.enabled && isBoardScopedEvent(e.eventType))

  const handleRemove = () => {
    removeMutation.mutate(
      { integrationId, channelId: channel.channelId },
      { onSuccess: () => setConfirmRemove(false) }
    )
  }

  return (
    <>
      <div className={hasBorder ? 'border-b border-border/50' : ''}>
        <div
          className="grid items-center hover:bg-muted/10 transition-colors cursor-pointer"
          style={tableGridStyle(events.length)}
          onClick={onToggleExpand}
        >
          <div className="flex items-center gap-2 px-4 py-3">
            <ChevronRightIcon
              className={`rtl:-scale-x-100 h-3 w-3 text-muted-foreground shrink-0 transition-transform duration-150 ${
                expanded ? 'rotate-90 rtl:-rotate-90' : ''
              }`}
            />
            {renderChannelIcon(channelInfo)}
            <div className="min-w-0 flex flex-col items-start gap-0.5">
              <span className="max-w-full text-sm font-medium truncate">{channelName}</span>
              {hasFilter && (
                <span className="max-w-full text-[11px] text-muted-foreground truncate">
                  {getBoardSummary(intl, channel, boards)}
                </span>
              )}
            </div>
          </div>

          {events.map((event) => {
            const enabled = channel.events.find((e) => e.eventType === event.id)?.enabled ?? false
            return (
              <div
                key={event.id}
                className={cn(
                  'flex justify-center self-stretch items-center py-3',
                  starts.has(event.id) && 'border-s border-border/50'
                )}
                onClick={(e) => e.stopPropagation()}
              >
                <Checkbox
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.integrations.channelRouter.eventFor',
                      defaultMessage: '{event} for #{channel}',
                    },
                    { event: event.label, channel: channelName }
                  )}
                  checked={enabled}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked === true)}
                  disabled={disabled || saving}
                />
              </div>
            )
          })}
        </div>

        {updateMutation.isError && (
          <p className="px-4 pb-3 ps-11 text-sm text-destructive">
            {errorText(
              updateMutation.error,
              intl.formatMessage({
                id: 'admin.settings.integrations.channelRouter.saveFailed',
                defaultMessage: "Couldn't save the change. Try again.",
              })
            )}
          </p>
        )}

        {expanded && (
          <div className="border-t border-border/30 bg-muted/5 px-4 pb-4">
            <div className="ps-10 pt-3 space-y-3">
              {showBoardFilter && (
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.integrations.notificationChannelRouter.boardFilter"
                      defaultMessage="Board filter"
                    />
                  </Label>
                  <BoardFilterCombobox
                    boardIds={channel.boardIds}
                    boards={boards}
                    onBoardIdsChange={handleBoardIdsChange}
                    disabled={disabled || saving}
                  />
                </div>
              )}
              <div className={cn(showBoardFilter && 'pt-2 border-t border-border/30')}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-muted-foreground hover:text-destructive"
                  onClick={() => setConfirmRemove(true)}
                  disabled={disabled}
                >
                  <XMarkIcon className="h-3.5 w-3.5 me-1" />
                  <FormattedMessage
                    id="admin.settings.integrations.notificationChannelRouter.removeChannel"
                    defaultMessage="Remove channel"
                  />
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      <Dialog open={confirmRemove} onOpenChange={handleConfirmRemoveChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage
                id="admin.settings.integrations.notificationChannelRouter.removeNotificationChannel"
                defaultMessage="Remove notification channel"
              />
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="admin.settings.integrations.channelRouter.removeDescription"
                defaultMessage="Stop sending notifications to #{channel}? This will delete all event mappings for this channel."
                values={{ channel: channelName }}
              />
            </DialogDescription>
          </DialogHeader>
          {removeMutation.isError && (
            <p className="text-sm text-destructive">
              {errorText(
                removeMutation.error,
                intl.formatMessage({
                  id: 'admin.settings.integrations.channelRouter.removeFailed',
                  defaultMessage: "Couldn't remove the channel. Try again.",
                })
              )}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => handleConfirmRemoveChange(false)}>
              <FormattedMessage
                id="admin.settings.integrations.notificationChannelRouter.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button
              variant="destructive"
              onClick={handleRemove}
              disabled={removeMutation.isPending}
            >
              {removeMutation.isPending
                ? intl.formatMessage({
                    id: 'admin.settings.integrations.channelRouter.removing',
                    defaultMessage: 'Removing…',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.integrations.channelRouter.remove',
                    defaultMessage: 'Remove',
                  })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

// ============================================
// Routing Table
// ============================================

function RoutingTable<TChannel extends Channel>({
  channels: notificationChannels,
  channelInfoList,
  integrationId,
  disabled,
  boards,
  events,
  renderChannelIcon,
  onAddChannel,
}: RoutingTableProps<TChannel>) {
  const intl = useIntl()
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const groups = eventGroups(events)
  const starts = groupStarts(events)

  return (
    <div
      className="rounded-lg border border-border/50 overflow-x-auto"
      role="region"
      aria-label={intl.formatMessage({
        id: 'admin.settings.integrations.notificationChannelRouter.notificationChannelRouting',
        defaultMessage: 'Notification channel routing',
      })}
      tabIndex={0}
    >
      <div style={{ minWidth: `${12 + events.length * 5}rem` }}>
        <div
          className="grid items-end bg-muted/40 border-b border-border/50"
          style={tableGridStyle(events.length)}
        >
          {groups ? (
            <>
              <div className="row-span-2 self-end px-4 py-2 text-[11px] font-medium text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.integrations.notificationChannelRouter.channel2"
                  defaultMessage="Channel"
                />
              </div>
              {groups.map((group, i) => (
                <div
                  key={group.name}
                  className={cn(
                    'pt-2 text-[11px] font-semibold text-foreground/80 text-center',
                    i > 0 && 'border-s border-border/50'
                  )}
                  style={{ gridColumn: `span ${group.events.length}` }}
                >
                  {group.name}
                </div>
              ))}
            </>
          ) : (
            <div className="px-4 py-2 text-[11px] font-medium text-muted-foreground">
              <FormattedMessage
                id="admin.settings.integrations.notificationChannelRouter.channel3"
                defaultMessage="Channel"
              />
            </div>
          )}
          {events.map((event) => (
            <div
              key={event.id}
              className={cn(
                'py-2 text-[11px] font-medium text-muted-foreground text-center leading-tight',
                groups && 'pt-1',
                starts.has(event.id) && 'border-s border-border/50'
              )}
              title={event.description}
            >
              {event.shortLabel}
            </div>
          ))}
        </div>

        {notificationChannels.map((nc, idx) => (
          <ChannelRow<TChannel>
            key={nc.channelId}
            channel={nc}
            channelInfo={channelInfoList.find((c) => c.id === nc.channelId)}
            integrationId={integrationId}
            disabled={disabled}
            expanded={expandedId === nc.channelId}
            onToggleExpand={() =>
              setExpandedId((prev) => (prev === nc.channelId ? null : nc.channelId))
            }
            boards={boards}
            hasBorder={idx < notificationChannels.length - 1 || expandedId === nc.channelId}
            events={events}
            renderChannelIcon={renderChannelIcon}
          />
        ))}

        {onAddChannel && (
          <button
            type="button"
            className="flex items-center gap-1.5 px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground hover:bg-muted/10 transition-colors w-full border-t border-border/50"
            onClick={onAddChannel}
            disabled={disabled}
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.addChannel"
              defaultMessage="Add channel"
            />
          </button>
        )}
      </div>
    </div>
  )
}

// ============================================
// Add Channel Dialog
// ============================================

function AddChannelDialog<TChannel extends Channel>({
  open,
  onOpenChange,
  integrationId,
  channels,
  loadingChannels,
  existingChannelIds,
  boards,
  events,
  renderChannelIcon,
  onRefreshChannels,
}: AddChannelDialogProps<TChannel>) {
  const intl = useIntl()
  const addMutation = useAddNotificationChannel()
  const [selectedChannelId, setSelectedChannelId] = useState('')
  const groups = eventGroups(events)
  // Grouped events start unpicked so a channel never mixes kinds by default.
  const startPicked = groups === null
  const [selectedEvents, setSelectedEvents] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(events.map((e) => [e.id, startPicked]))
  )
  const [boardIds, setBoardIds] = useState<string[] | null>(null)
  const resetAdd = addMutation.reset

  // Reset form state whenever the dialog closes (cancel, X, or save).
  useEffect(() => {
    if (!open) {
      setSelectedChannelId('')
      setSelectedEvents(Object.fromEntries(events.map((e) => [e.id, startPicked])))
      setBoardIds(null)
      resetAdd()
    }
  }, [open, events, startPicked, resetAdd])

  const availableChannels = channels.filter((c) => !existingChannelIds.includes(c.id))
  // A refresh can mark the picked channel unpostable; treat that as no selection.
  const channelId = availableChannels.some((c) => c.id === selectedChannelId && c.canPost !== false)
    ? selectedChannelId
    : ''
  const allEventsSelected = events.every((e) => selectedEvents[e.id])
  const noEventsSelected = events.every((e) => !selectedEvents[e.id])
  const showBoardFilter = events.some((e) => selectedEvents[e.id] && isBoardScopedEvent(e.id))

  const handleSave = () => {
    if (!channelId) return
    const eventsToSave = Object.entries(selectedEvents)
      .filter(([, enabled]) => enabled)
      .map(([eventType]) => eventType)

    if (eventsToSave.length === 0) return

    addMutation.mutate(
      {
        integrationId,
        channelId,
        events: eventsToSave,
        boardIds: (showBoardFilter && boardIds) || undefined,
      },
      {
        onSuccess: () => onOpenChange(false),
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.addNotificationChannel"
              defaultMessage="Add notification channel"
            />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.routeEventsToA"
              defaultMessage="Route events to a channel."
            />
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>
              <FormattedMessage
                id="admin.settings.integrations.notificationChannelRouter.channel4"
                defaultMessage="Channel"
              />
            </Label>
            <ChannelPicker<TChannel>
              channels={availableChannels}
              value={channelId}
              onSelect={(channelId) => {
                setSelectedChannelId(channelId)
                resetAdd()
              }}
              loading={loadingChannels}
              onRefresh={onRefreshChannels}
              renderChannelIcon={renderChannelIcon}
            />
          </div>

          {groups ? (
            <div className="space-y-3">
              {groups.map((group) => {
                const allPicked = group.events.every((e) => selectedEvents[e.id])
                return (
                  <div key={group.name} className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label>{group.name}</Label>
                      <button
                        type="button"
                        aria-label={
                          allPicked
                            ? intl.formatMessage(
                                {
                                  id: 'admin.settings.integrations.channelRouter.clearGroup',
                                  defaultMessage: 'Clear {group}',
                                },
                                { group: group.name }
                              )
                            : intl.formatMessage(
                                {
                                  id: 'admin.settings.integrations.channelRouter.selectAllGroup',
                                  defaultMessage: 'Select all {group}',
                                },
                                { group: group.name }
                              )
                        }
                        onClick={() =>
                          setSelectedEvents((prev) => ({
                            ...prev,
                            ...Object.fromEntries(group.events.map((e) => [e.id, !allPicked])),
                          }))
                        }
                        className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                      >
                        {allPicked
                          ? intl.formatMessage({
                              id: 'admin.settings.integrations.channelRouter.clear',
                              defaultMessage: 'Clear',
                            })
                          : intl.formatMessage({
                              id: 'admin.settings.integrations.channelRouter.selectAll',
                              defaultMessage: 'Select all',
                            })}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                      {group.events.map((event) => (
                        <EventCheckbox
                          key={event.id}
                          event={event}
                          checked={selectedEvents[event.id] ?? false}
                          onChange={(checked) =>
                            setSelectedEvents((prev) => ({ ...prev, [event.id]: checked }))
                          }
                        />
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>
                  <FormattedMessage
                    id="admin.settings.integrations.notificationChannelRouter.events"
                    defaultMessage="Events"
                  />
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    const next = !allEventsSelected
                    setSelectedEvents(Object.fromEntries(events.map((e) => [e.id, next])))
                  }}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  {allEventsSelected
                    ? intl.formatMessage({
                        id: 'admin.settings.integrations.channelRouter.deselectAll',
                        defaultMessage: 'Deselect all',
                      })
                    : intl.formatMessage({
                        id: 'admin.settings.integrations.channelRouter.selectAll',
                        defaultMessage: 'Select all',
                      })}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                {events.map((event) => (
                  <EventCheckbox
                    key={event.id}
                    event={event}
                    checked={selectedEvents[event.id] ?? true}
                    onChange={(checked) =>
                      setSelectedEvents((prev) => ({ ...prev, [event.id]: checked }))
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {showBoardFilter && (
            <div className="space-y-1.5">
              <Label>
                <FormattedMessage
                  id="admin.settings.integrations.notificationChannelRouter.boardFilter2"
                  defaultMessage="Board filter"
                />
              </Label>
              <BoardFilterCombobox
                boardIds={boardIds}
                boards={boards}
                onBoardIdsChange={setBoardIds}
                disabled={addMutation.isPending}
              />
            </div>
          )}

          {addMutation.isError && (
            <p className="text-sm text-destructive">
              {errorText(
                addMutation.error,
                intl.formatMessage({
                  id: 'admin.settings.integrations.channelRouter.addFailed',
                  defaultMessage: "Couldn't add the channel. Try again.",
                })
              )}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <FormattedMessage
              id="admin.settings.integrations.notificationChannelRouter.cancel2"
              defaultMessage="Cancel"
            />
          </Button>
          <Button
            onClick={handleSave}
            disabled={!channelId || noEventsSelected || addMutation.isPending}
          >
            {addMutation.isPending
              ? intl.formatMessage({
                  id: 'admin.settings.integrations.channelRouter.adding',
                  defaultMessage: 'Adding…',
                })
              : intl.formatMessage({
                  id: 'admin.settings.integrations.channelRouter.addChannel',
                  defaultMessage: 'Add channel',
                })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function EventCheckbox({
  event,
  checked,
  onChange,
}: {
  event: EventConfig
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label
      title={event.description}
      className="flex items-center gap-2 text-sm cursor-pointer py-1"
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(next) => onChange(next === true)}
        data-in-label
      />
      {event.label}
    </label>
  )
}
