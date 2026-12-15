import { trackerSearch } from '@/lib/server/integrations/tracker-items'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
// Linear links use the inspected UUID, never a URL slug, for inbound webhook identity.
import type {
  IssueTrackerCapability,
  ParsedIssueRef,
  TrackerSearch,
} from '@/lib/server/integrations/types'
import { issueError } from '@/lib/server/integrations/message-utils'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'linear' })

const LINEAR_API = 'https://api.linear.app/graphql'

const CREATE_ISSUE_MUTATION = `
  mutation CreateIssue($input: IssueCreateInput!) {
    issueCreate(input: $input) {
      success
      issue {
        id
        identifier
        url
      }
    }
  }
`

async function linearGraphql(
  accessToken: string,
  query: string,
  variables?: Record<string, unknown>
): Promise<{ data?: Record<string, unknown>; errors?: Array<{ message: string }> }> {
  const response = await integrationFetch(LINEAR_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  })

  if (!response.ok) {
    const status = response.status
    if (status === 401) throw issueError('Unauthorized', { status })
    if (status === 429) throw issueError('Rate limited', { status, retryable: true })
    throw issueError(`HTTP ${status}`, { status })
  }

  return response.json() as Promise<{
    data?: Record<string, unknown>
    errors?: Array<{ message: string }>
  }>
}

export const linearIssues: IssueTrackerCapability = {
  async inspect({ auth, reference, includeLabels }) {
    reference =
      /^https?:\/\/linear\.app\/[^/]+\/issue\/([a-zA-Z][a-zA-Z0-9]*-\d+)(?:[/?#]|$)/i.exec(
        reference
      )?.[1] ?? reference
    if (!/^(?:[a-zA-Z][a-zA-Z0-9]*-\d+|[a-fA-F0-9-]{36})$/.test(reference))
      throw new Error('Use the Linear issue identifier or model UUID')
    const result = await linearGraphql(
      String(auth.accessToken),
      `query SyncIssue($id: String!) { issue(id: $id) { id identifier url title description updatedAt team { id } assignee { name avatarUrl } state { name } ${includeLabels ? 'labels(first: 250) { nodes { name } }' : ''} } }`,
      { id: reference }
    )
    const issue = result.data?.issue as
      | {
          id: string
          identifier: string
          url: string
          title: string
          labels?: { nodes: { name: string }[] }
          description: string | null
          updatedAt: string
          team: { id: string }
          state?: { name: string }
          assignee?: { name: string; avatarUrl?: string } | null
        }
      | undefined
    if (result.errors?.length || !issue || issue.team.id !== auth.channelId)
      throw new Error('Issue is unavailable in this destination')
    return {
      externalId: issue.id,
      externalDisplayId: issue.identifier,
      externalUrl: issue.url,
      title: issue.title,
      ...(includeLabels ? { labels: issue.labels?.nodes.map((x) => x.name) ?? [] } : {}),
      state: issue.state?.name,
      assignee: issue.assignee,
      content: issue.description ?? '',
      version: issue.updatedAt,
    }
  },
  async create({ auth, title, bodyMarkdown }): Promise<ParsedIssueRef> {
    const teamId = auth.channelId as string
    const accessToken = auth.accessToken as string

    const result = await linearGraphql(accessToken, CREATE_ISSUE_MUTATION, {
      input: { teamId, title, description: bodyMarkdown },
    })

    if (result.errors?.length) {
      log.error({ error_message: result.errors[0].message, team_id: teamId }, 'graphql error')
      throw issueError(result.errors[0].message, { retryable: false })
    }
    const issue = (
      result.data?.issueCreate as { issue?: { id: string; identifier: string; url: string } }
    )?.issue
    if (!issue) {
      throw issueError('No issue returned', { retryable: false })
    }

    return { externalId: issue.id, externalDisplayId: issue.identifier, externalUrl: issue.url }
  },
}

export const searchIssues: TrackerSearch = trackerSearch(
  linearIssues,
  /^(?:[\w]+-\d+|[a-fA-F0-9-]{36})$|^https?:\/\//,
  async ({ accessToken, config, query }) => {
    const result = await linearGraphql(
      accessToken,
      String.raw`query LinkedIssues($filter: IssueFilter!) {
        issues(first: 10, filter: $filter) {
          nodes { id identifier title url team { id } }
        }
      }`,
      { filter: { team: { id: { eq: config.channelId } }, title: { containsIgnoreCase: query } } }
    )
    if (result.errors?.length) throw issueError('TRACKER_SEARCH_FAILED', {})
    const issues = result.data?.issues as {
      nodes: { id: string; identifier: string; title: string; url: string; team: { id: string } }[]
    }
    return issues.nodes
      .filter((item) => item.team.id === config.channelId)
      .map((item) => ({
        externalId: item.id,
        displayId: item.identifier,
        title: item.title,
        url: item.url,
      }))
  }
)
