import { providerFetch } from '@/lib/server/integrations/provider-fetch'
import { ServiceUnavailableError, ValidationError, withRefusalValues } from '@/lib/shared/errors'
/**
 * ClickUp space and list listing via REST API.
 */

const CLICKUP_API = 'https://api.clickup.com/api/v2'

/**
 * The ClickUp workspace (team) the stored config names, checked against the
 * token's workspaces. Older installs saved the chosen space over `teamId`, so a
 * value the token cannot see falls back to its first workspace, as at connect.
 */
export async function resolveClickUpTeamId(
  accessToken: string,
  config: Record<string, unknown>
): Promise<string> {
  const response = await providerFetch(`${CLICKUP_API}/team`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to read ClickUp workspaces: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }
  const { teams = [] } = (await response.json()) as { teams?: Array<{ id?: unknown }> }
  const ids = teams.map((team) => String(team?.id ?? '')).filter(Boolean)
  const saved = typeof config.teamId === 'string' ? config.teamId : ''
  const teamId = ids.includes(saved) ? saved : ids[0]
  if (!teamId)
    throw new ValidationError('INTEGRATION_RECONNECT_REQUIRED', 'No ClickUp workspace found')
  return teamId
}

/**
 * List ClickUp spaces accessible in a team (workspace).
 */
export async function listClickUpSpaces(
  accessToken: string,
  teamId: string
): Promise<Array<{ id: string; name: string }>> {
  const response = await fetch(`${CLICKUP_API}/team/${teamId}/space`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to list ClickUp spaces: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }

  const data = (await response.json()) as {
    spaces?: Array<{ id: string; name: string }>
  }

  return (data.spaces ?? []).map((space) => ({
    id: space.id,
    name: space.name,
  }))
}

/**
 * List ClickUp lists in a space (folderless lists).
 */
export async function listClickUpLists(
  accessToken: string,
  spaceId: string
): Promise<Array<{ id: string; name: string }>> {
  const response = await fetch(`${CLICKUP_API}/space/${spaceId}/list`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to list ClickUp lists: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }

  const data = (await response.json()) as {
    lists?: Array<{ id: string; name: string }>
  }

  return (data.lists ?? []).map((list) => ({
    id: list.id,
    name: list.name,
  }))
}
