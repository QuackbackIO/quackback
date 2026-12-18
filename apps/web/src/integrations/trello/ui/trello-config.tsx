import {
  IntegrationSection,
  IntegrationFooter,
} from '@/components/admin/settings/integrations/integration-section'
import { automaticCreationLabel } from '@/components/admin/settings/integrations/provider-words'
import { useState, useEffect, useCallback } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import {
  useUpdateIntegration,
  useEnableStatusSync,
  useDisableStatusSync,
} from '@/lib/client/mutations'
import { OnDeleteConfig } from '@/components/admin/settings/integrations/on-delete-config'
import {
  StatusSyncConfig,
  type ExternalStatus,
} from '@/components/admin/settings/integrations/status-sync-config'
import { TicketStatusSyncConfig } from '@/components/admin/settings/integrations/ticket-status-sync-config'
import { fetchExternalStatusesFn } from '@/lib/server/functions/external-statuses'
import {
  fetchTrelloBoardsFn,
  fetchTrelloListsFn,
  type TrelloBoard,
  type TrelloList,
} from '@/integrations/trello/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { errorText } from '@/lib/client/error-text'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface TrelloConfigProps {
  integrationId: string
  initialConfig: {
    channelId?: string
    boardId?: string
    statusSyncEnabled?: boolean
    externalWebhookId?: string
  }
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.trello.eventDescription',
    defaultMessage: 'Create a Trello card when a user submits new feedback',
  },
  listsFailed: {
    id: 'admin.integrationProviders.trello.listsFailed',
    defaultMessage: 'Failed to load lists. Please try again.',
  },
  pause: {
    id: 'admin.integrationProviders.trello.pause',
    defaultMessage: 'Turn off to pause card creation in Trello',
  },
  board: { id: 'admin.integrationProviders.trello.board', defaultMessage: 'Trello board' },
  boardHint: {
    id: 'admin.integrationProviders.trello.boardHint',
    defaultMessage: 'Choose which Trello board cards should be created in',
  },
  list: { id: 'admin.integrationProviders.trello.list', defaultMessage: 'Trello list' },
  loadingLists: {
    id: 'admin.integrationProviders.trello.loadingLists',
    defaultMessage: 'Loading lists…',
  },
  selectList: {
    id: 'admin.integrationProviders.trello.selectList',
    defaultMessage: 'Select a list',
  },
  destination: {
    id: 'admin.integrationProviders.trello.destination',
    defaultMessage: 'New feedback cards will be created in this list',
  },
  chooseEvents: {
    id: 'admin.integrationProviders.trello.chooseEvents',
    defaultMessage: 'Choose which events trigger card creation',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function TrelloConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: TrelloConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const enableSync = useEnableStatusSync()
  const disableSync = useDisableStatusSync()
  const [resyncError, setResyncError] = useState<string | null>(null)
  const statusSyncEnabled = initialConfig.statusSyncEnabled === true
  const [boards, setBoards] = useState<TrelloBoard[]>([])
  const [lists, setLists] = useState<TrelloList[]>([])
  const [loadingBoards, setLoadingBoards] = useState(false)
  const [loadingLists, setLoadingLists] = useState(false)
  const [boardError, setBoardError] = useState<string | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [selectedBoard, setSelectedBoard] = useState(initialConfig.boardId || '')
  const [selectedList, setSelectedList] = useState(initialConfig.channelId || '')
  const [externalStatuses, setExternalStatuses] = useState<ExternalStatus[]>([])
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      EVENT_CONFIG.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )

  const fetchBoards = useCallback(async () => {
    setLoadingBoards(true)
    setBoardError(null)
    try {
      const result = await fetchTrelloBoardsFn()
      setBoards(result)
    } catch {
      setBoardError(intl.formatMessage(PROVIDER_WORDS.boardsFailed))
    } finally {
      setLoadingBoards(false)
    }
  }, [intl])

  const fetchLists = useCallback(
    async (boardId: string) => {
      setLoadingLists(true)
      setListError(null)
      try {
        const result = await fetchTrelloListsFn({ data: { boardId } })
        setLists(result)
      } catch {
        setListError(intl.formatMessage(WORDS.listsFailed))
      } finally {
        setLoadingLists(false)
      }
    },
    [intl]
  )

  const fetchStatuses = useCallback(async () => {
    try {
      const statuses = await fetchExternalStatusesFn({ data: { integrationType: 'trello' } })
      setExternalStatuses(statuses)
    } catch {
      // Non-critical — status mapping just won't show options
    }
  }, [])

  useEffect(() => {
    fetchBoards()
    fetchStatuses()
  }, [fetchBoards, fetchStatuses])

  useEffect(() => {
    if (selectedBoard) {
      fetchLists(selectedBoard)
    } else {
      setLists([])
      setSelectedList('')
    }
  }, [selectedBoard, fetchLists])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleBoardChange = async (boardId: string) => {
    setSelectedBoard(boardId)
    setSelectedList('')
    setResyncError(null)
    try {
      await updateMutation.mutateAsync({ id: integrationId, config: { boardId, channelId: '' } })
    } catch {
      return
    }
    if (!statusSyncEnabled) return
    // The status sync webhook watches one board, so it moves with the board.
    const target = { integrationId, integrationType: 'trello' }
    try {
      await disableSync.mutateAsync(target)
    } catch {
      setResyncError(
        intl.formatMessage({
          id: 'admin.integrationProviders.trello.resyncStillPrevious',
          defaultMessage:
            'Status sync still follows the previous board. Turn it off and on to follow this one.',
        })
      )
      return
    }
    try {
      await enableSync.mutateAsync(target)
    } catch (error) {
      const reason = errorText(
        error,
        intl.formatMessage({
          id: 'admin.integrationProviders.trello.resyncBoardNotWatched',
          defaultMessage: 'the new board could not be watched',
        })
      )
      setResyncError(
        intl.formatMessage(
          {
            id: 'admin.integrationProviders.trello.resyncOff',
            defaultMessage: 'Status sync is off: {reason}',
          },
          { reason }
        )
      )
    }
  }

  const handleListChange = (listId: string) => {
    setSelectedList(listId)
    updateMutation.mutate({
      id: integrationId,
      config: { boardId: selectedBoard, channelId: listId },
    })
  }

  const handleEventToggle = (eventId: string, checked: boolean) => {
    const newSettings = { ...eventSettings, [eventId]: checked }
    setEventSettings(newSettings)
    updateMutation.mutate({
      id: integrationId,
      eventMappings: Object.entries(newSettings).map(([eventType, enabled]) => ({
        eventType,
        enabled,
      })),
    })
  }

  const saving = updateMutation.isPending || enableSync.isPending || disableSync.isPending

  return (
    <div className="space-y-4">
      <IntegrationSection
        area="destination"
        summary={
          lists.find((l) => l.id === selectedList)?.name ||
          intl.formatMessage(PROVIDER_WORDS.selectBoard)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="board-select">{intl.formatMessage(WORDS.board)}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchBoards}
              disabled={loadingBoards}
              className="h-8 gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingBoards ? 'animate-spin' : ''}`} />
              {intl.formatMessage(PROVIDER_WORDS.refresh)}
            </Button>
          </div>
          {boardError ? (
            <p className="text-sm text-destructive">{boardError}</p>
          ) : (
            <Select
              value={selectedBoard}
              onValueChange={handleBoardChange}
              disabled={loadingBoards || saving || !integrationEnabled}
            >
              <SelectTrigger id="board-select" className="w-full">
                {loadingBoards ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(PROVIDER_WORDS.loadingBoards)}</span>
                  </div>
                ) : (
                  <SelectValue placeholder={intl.formatMessage(PROVIDER_WORDS.selectBoard)} />
                )}
              </SelectTrigger>
              <SelectContent>
                {boards.map((board) => (
                  <SelectItem key={board.id} value={board.id}>
                    {board.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.boardHint)}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="list-select">{intl.formatMessage(WORDS.list)}</Label>
          {listError ? (
            <p className="text-sm text-destructive">{listError}</p>
          ) : (
            <Select
              value={selectedList}
              onValueChange={handleListChange}
              disabled={loadingLists || saving || !integrationEnabled || !selectedBoard}
            >
              <SelectTrigger id="list-select" className="w-full">
                {loadingLists ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(WORDS.loadingLists)}</span>
                  </div>
                ) : (
                  <SelectValue
                    placeholder={
                      selectedBoard
                        ? intl.formatMessage(WORDS.selectList)
                        : intl.formatMessage(PROVIDER_WORDS.selectBoardFirst)
                    }
                  />
                )}
              </SelectTrigger>
              <SelectContent>
                {lists.map((list) => (
                  <SelectItem key={list.id} value={list.id}>
                    {list.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'trello')}>
        <div className="space-y-3">
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.events)}
          </Label>
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.chooseEvents)}</p>
          <div className="space-y-3 pt-2">
            {EVENT_CONFIG.map((event) => (
              <div
                key={event.id}
                className="flex items-center justify-between rounded-lg border border-border/50 p-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {automaticCreationLabel(intl, 'trello')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'trello')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        {resyncError && <div className="text-sm text-destructive">{resyncError}</div>}

        {statusSyncEnabled && !initialConfig.externalWebhookId && (
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.integrationProviders.trello.finishSetup',
              defaultMessage: 'Turn status sync off and on to finish setup.',
            })}
          </p>
        )}

        <StatusSyncConfig
          integrationId={integrationId}
          integrationType="trello"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="trello"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="trello"
        integrationId={integrationId}
        config={initialConfig}
        enabled={integrationEnabled}
        externalStatuses={externalStatuses}
      />
      {saving && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>{intl.formatMessage(PROVIDER_WORDS.saving)}</span>
        </div>
      )}

      {updateMutation.isError && (
        <div className="text-sm text-destructive">
          {errorText(updateMutation.error, intl.formatMessage(PROVIDER_WORDS.saveFailed))}
        </div>
      )}
      <IntegrationFooter>
        <div className="flex items-center justify-between">
          <div>
            <Label htmlFor="enabled-toggle" className="text-base font-medium">
              {intl.formatMessage(PROVIDER_WORDS.integrationEnabled)}
            </Label>
            <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.pause)}</p>
          </div>
          <Switch
            id="enabled-toggle"
            checked={integrationEnabled}
            onCheckedChange={handleEnabledChange}
            disabled={saving}
          />
        </div>
      </IntegrationFooter>
    </div>
  )
}
