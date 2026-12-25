'use client'

import { trackerNoun } from '@/lib/shared/tracker-words'
import { words, itemWords } from '@/components/admin/linked-items/words'
import { IntegrationSection } from './integration-section'

import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ticketQueries } from '@/lib/client/queries/inbox'
import { useUpdateTicketStatusMappings } from '@/lib/client/mutations'
import type { ExternalStatus } from './status-sync-config'
import { errorText } from '@/lib/client/error-text'

interface TicketStatusSyncConfigProps {
  integrationType: string
  embedded?: boolean
  integrationId: string
  config: Record<string, unknown>
  enabled: boolean
  /** External statuses from the platform (e.g., GitHub issue Open/Closed) */
  externalStatuses: ExternalStatus[]
}

const IGNORE_VALUE = '__ignore__'

/**
 * Ticket-side sibling of StatusSyncConfig's mapping table: maps the same
 * inbound external statuses onto ticket statuses (config.ticketStatusMappings)
 * for tickets manually linked to issues. Rides the same inbound webhook as
 * the post mapping, so it only shows once status sync is enabled.
 */
export function TicketStatusSyncConfig({
  embedded,
  integrationType,
  integrationId,
  config,
  enabled,
  externalStatuses,
}: TicketStatusSyncConfigProps) {
  const intl = useIntl()
  const statusSyncEnabled = (config.statusSyncEnabled as boolean) ?? false
  const existingMappings = (config.ticketStatusMappings ?? {}) as Record<string, string | null>

  const [mappings, setMappings] = useState<Record<string, string | null>>(existingMappings)

  const statusesQuery = useQuery(ticketQueries.statuses())
  const ticketStatuses = statusesQuery.data ?? []

  const updateMappings = useUpdateTicketStatusMappings()
  const saving = updateMappings.isPending

  if (!statusSyncEnabled || externalStatuses.length === 0) return null

  const handleMappingChange = (externalStatusName: string, ticketStatusId: string) => {
    const value = ticketStatusId === IGNORE_VALUE ? null : ticketStatusId
    const newMappings = { ...mappings, [externalStatusName]: value }
    setMappings(newMappings)
    updateMappings.mutate({ integrationId, ticketStatusMappings: newMappings })
  }

  const mapping = (
    <div className="space-y-3">
      <div>
        <Label className="text-base font-medium">
          <FormattedMessage
            id="admin.settings.integrations.ticketStatusSyncConfig.ticketStatusMapping"
            defaultMessage="Ticket status mapping"
          />
        </Label>
        <p className="text-xs text-muted-foreground">
          {intl.formatMessage(words.mapping, {
            item: itemWords(intl, trackerNoun(integrationType)).item,
          })}
        </p>
      </div>

      <div className="space-y-2">
        {externalStatuses.map((ext) => (
          <div
            key={ext.id}
            className="flex items-center justify-between gap-4 rounded-lg border border-border/50 p-3"
          >
            <span className="text-sm font-medium min-w-0 truncate">{ext.name}</span>
            <Select
              value={mappings[ext.name] ?? IGNORE_VALUE}
              onValueChange={(value) => handleMappingChange(ext.name, value)}
              disabled={saving || !enabled || statusesQuery.isPending}
            >
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={IGNORE_VALUE}>
                  <span className="text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.integrations.ticketStatusSyncConfig.ignore"
                      defaultMessage="Ignore"
                    />
                  </span>
                </SelectItem>
                {ticketStatuses.map((status) => (
                  <SelectItem key={status.id} value={status.id}>
                    {status.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </div>

      {saving && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>
            <FormattedMessage
              id="admin.settings.integrations.ticketStatusSyncConfig.saving"
              defaultMessage="Saving…"
            />
          </span>
        </div>
      )}

      {updateMappings.isError && (
        <div className="text-sm text-destructive">
          {errorText(
            updateMappings.error,
            intl.formatMessage({
              id: 'admin.settings.integrations.ticketStatusSync.saveFailed',
              defaultMessage: 'Failed to save changes',
            })
          )}
        </div>
      )}
    </div>
  )
  return embedded ? (
    mapping
  ) : (
    <IntegrationSection
      area="support"
      summary={intl.formatMessage({
        id: 'admin.settings.integrations.ticketStatusSyncConfig.ticketStatusMapping',
        defaultMessage: 'Ticket status mapping',
      })}
    >
      {mapping}
    </IntegrationSection>
  )
}
