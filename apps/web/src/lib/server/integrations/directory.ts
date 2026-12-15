import type { IntegrationDirectorySummary } from '@/lib/shared/integration-types'
import { hasSelectedDestination } from './sync/availability'

// The OAuth workspace (e.g. ClickUp's teamId) is not a selection in the form.
const PARENT_FIELD: Record<string, string> = {
  clickup: 'spaceId',
  teams: 'teamId',
  trello: 'boardId',
}

/** Project stored settings down to counts and setup hints. A channel ID can be
 * a private destination or a webhook URL and must never leave this function. */
export function directorySummary(installation: {
  integrationType: string
  config: Record<string, unknown>
  eventMappings: { eventType: string; actionConfig: Record<string, unknown>; enabled: boolean }[]
}): IntegrationDirectorySummary {
  const { integrationType, config, eventMappings } = installation
  const routed = integrationType === 'slack' || integrationType === 'discord'
  const events = new Set<string>()
  const channels = new Set<string>()
  let hasDestination = hasSelectedDestination(integrationType, config.channelId)
  for (const mapping of eventMappings) {
    const target = (routed && mapping.actionConfig?.channelId) || config.channelId
    if (typeof target !== 'string' || !hasSelectedDestination(integrationType, target)) continue
    hasDestination = true
    if (!mapping.enabled) continue
    events.add(mapping.eventType)
    channels.add(target)
  }
  return {
    hasDestination,
    hasParent: Boolean(PARENT_FIELD[integrationType] && config[PARENT_FIELD[integrationType]]),
    eventCount: events.size,
    channelCount: channels.size,
  }
}
