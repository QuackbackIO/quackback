import { useState } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { IntegrationFooter } from '@/components/admin/settings/integrations/integration-section'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { useIntl } from 'react-intl'
import {
  FEEDBACK_EVENTS,
  PROVIDER_WORDS,
} from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'
import { EventSections } from '@/components/admin/settings/integrations/shared/event-sections'
import { useStatusEventConfigs } from '@/components/admin/settings/integrations/shared/status-events'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface NtfyConfigProps {
  integrationId: string
  initialEventMappings: EventMapping[]
  enabled: boolean
}

export function NtfyConfig({ integrationId, initialEventMappings, enabled }: NtfyConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const statusEvents = useStatusEventConfigs()
  const events = [
    ...FEEDBACK_EVENTS.map((event) => ({
      id: event.id,
      label: intl.formatMessage(event.label),
      description: intl.formatMessage(event.description),
    })),
    ...statusEvents,
  ]
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      events.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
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

  const saving = updateMutation.isPending

  return (
    <div className="space-y-4">
      <EventSections
        events={events}
        active={(event) => !!eventSettings[event.id]}
        renderControl={(event) => (
          <Switch
            aria-label={event.label}
            checked={eventSettings[event.id] ?? false}
            onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
            disabled={saving || !integrationEnabled}
          />
        )}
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
              {intl.formatMessage(PROVIDER_WORDS.notificationsEnabled)}
            </Label>
            <p className="text-xs text-muted-foreground">
              {intl.formatMessage(PROVIDER_WORDS.pauseNotifications, { name: 'ntfy' })}
            </p>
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
