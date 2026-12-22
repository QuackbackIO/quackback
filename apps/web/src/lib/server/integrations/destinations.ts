import type { IntegrationId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { getIntegration } from './index'
import { withIntegrationReadAuth } from './token-refresh'
import type { DestinationItem, IntegrationDefinition } from './types'

type Kinds = NonNullable<IntegrationDefinition['destinations']>
type Target = { id: IntegrationId; status: string; secrets: string | null; integrationType: string }
const routed = ['slack', 'discord']
export function isRouted(provider: string) {
  return routed.includes(provider)
}

function kinds(provider: string): Kinds {
  if (provider === 'slack')
    return {
      channel: {
        label: 'Channel',
        list: async ({ accessToken }) => {
          const { listSlackChannels } = await import('@/integrations/slack/server/channels')
          return listSlackChannels(accessToken, { force: true })
        },
      },
    }
  if (provider === 'discord')
    return {
      channel: {
        label: 'Channel',
        list: async ({ accessToken, config }) => {
          if (typeof config.guildId !== 'string') return []
          const { listDiscordChannels } = await import('@/integrations/discord/server/channels')
          return (await listDiscordChannels(accessToken, config.guildId)).filter((c) => c.canPost)
        },
      },
    }
  if (provider === 'teams')
    return {
      team: {
        label: 'Team',
        list: async ({ accessToken }) =>
          (await import('@/integrations/teams/server/channels')).listTeams(accessToken),
      },
      channel: {
        label: 'Channel',
        childOf: 'team',
        list: async ({ accessToken, parentId }) =>
          parentId
            ? (await import('@/integrations/teams/server/channels')).listTeamsChannels(
                accessToken,
                parentId
              )
            : [],
      },
    }
  return getIntegration(provider)?.destinations ?? {}
}
export function destinationKinds(provider: string) {
  const choices = kinds(provider)
  return Object.entries(choices).map(([kind, spec]) => ({
    kind,
    label: spec.label,
    parent: spec.childOf ?? null,
    selectable: !Object.values(choices).some((item) => item.childOf === kind),
  }))
}
function invalid(): never {
  throw new ValidationError(
    'INVALID_DESTINATION',
    'Select a destination from the connected account.'
  )
}
async function read(target: Target, kind: string, parentId?: string): Promise<DestinationItem[]> {
  const available = kinds(target.integrationType)
  if (!Object.hasOwn(available, kind)) return invalid()
  const spec = available[kind]!
  if (Boolean(spec.childOf) !== Boolean(parentId)) return invalid()
  if (!target.secrets || target.status !== 'active')
    throw new ValidationError(
      'INTEGRATION_UNAVAILABLE',
      'Connect and enable the integration first.'
    )
  // Provider libraries may use the parent's id in a request path. Only
  // forward IDs the provider returned for this connection.
  if (spec.childOf && !(await read(target, spec.childOf)).some((item) => item.id === parentId))
    return invalid()
  try {
    const rows = await withIntegrationReadAuth(target.id, (auth) =>
      auth.accessToken
        ? spec.list({ accessToken: auth.accessToken, config: auth.config, parentId })
        : Promise.resolve([])
    )
    return rows.map(({ id, name }) => ({ id, name }))
  } catch {
    throw new ValidationError(
      'DESTINATIONS_UNAVAILABLE',
      'Could not list destinations. Check the connection and try again.'
    )
  }
}
export function availableDestinations(
  target: Target,
  selection: { kind: string; parentId?: string }
) {
  return read(target, selection.kind, selection.parentId)
}
export async function ensureDestination(
  target: Target,
  selection: { kind: string; parentId?: string; destinationId: string }
) {
  if (
    !destinationKinds(target.integrationType).some(
      (entry) => entry.kind === selection.kind && entry.selectable
    )
  )
    return invalid()
  if (
    !(await availableDestinations(target, selection)).some((d) => d.id === selection.destinationId)
  )
    return invalid()
}
export async function selectDestination(
  target: Target,
  selection: { kind: string; parentId?: string; destinationId: string }
) {
  if (isRouted(target.integrationType))
    throw new ValidationError(
      'INVALID_DESTINATION',
      'Configure the events for this channel instead.'
    )
  await ensureDestination(target, selection)
  const { parentId, destinationId: channelId } = selection
  switch (target.integrationType) {
    case 'jira':
    case 'azure_devops':
      if (!parentId || parentId.includes(':')) return invalid()
      return { channelId: parentId + ':' + channelId }
    case 'teams':
      return { teamId: parentId, channelId }
    case 'clickup':
      return { spaceId: parentId, channelId }
    case 'trello':
      return { boardId: parentId, channelId }
    case 'monday':
      return { boardId: channelId, channelId }
    default:
      return { channelId }
  }
}
