import { ServiceUnavailableError, withRefusalValues } from '@/lib/shared/errors'
import { providerFetch } from '@/lib/server/integrations/provider-fetch'
/**
 * Jira project and issue type listing via REST API.
 */

const JIRA_API_BASE = 'https://api.atlassian.com/ex/jira'

/**
 * List Jira projects accessible to the authenticated user.
 */
export async function listJiraProjects(
  accessToken: string,
  cloudId: string
): Promise<Array<{ id: string; name: string; key: string }>> {
  const response = await providerFetch(`${JIRA_API_BASE}/${cloudId}/rest/api/3/project/search`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to list Jira projects: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }

  const data = (await response.json()) as {
    values?: Array<{ id: string; name: string; key: string }>
  }

  return (data.values ?? []).map((project) => ({
    id: project.id,
    name: project.name,
    key: project.key,
  }))
}

/**
 * List Jira issue types for a given project.
 */
export async function listJiraIssueTypes(
  accessToken: string,
  cloudId: string,
  projectId: string
): Promise<Array<{ id: string; name: string; subtask: boolean }>> {
  const params = new URLSearchParams({ projectId })
  const response = await providerFetch(
    `${JIRA_API_BASE}/${cloudId}/rest/api/3/issuetype/project?${params}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    }
  )

  if (!response.ok) {
    throw withRefusalValues(
      new ServiceUnavailableError(
        'PROVIDER_REQUEST_FAILED',
        `Failed to list Jira issue types: HTTP ${response.status}`
      ),
      { status: response.status }
    )
  }

  const data = (await response.json()) as Array<{
    id: string
    name: string
    subtask: boolean
  }>

  return data.map((issueType) => ({
    id: issueType.id,
    name: issueType.name,
    subtask: issueType.subtask,
  }))
}
