import { ServiceUnavailableError, withRefusalValues } from '@/lib/shared/errors'
import { providerFetch } from '@/lib/server/integrations/provider-fetch'
/**
 * Linear team listing via GraphQL.
 */

const LINEAR_API = 'https://api.linear.app/graphql'

/**
 * List Linear teams accessible to the authenticated user.
 */
export async function listLinearTeams(
  accessToken: string
): Promise<Array<{ id: string; name: string; key: string }>> {
  const response = await providerFetch(LINEAR_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      query: '{ teams { nodes { id name key } } }',
    }),
  })

  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to list Linear teams: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }

  const data = (await response.json()) as {
    data?: { teams?: { nodes: Array<{ id: string; name: string; key: string }> } }
  }

  return (data.data?.teams?.nodes ?? []).map((team) => ({
    id: team.id,
    name: team.name,
    key: team.key,
  }))
}
