import { trackerSearch } from '@/lib/server/integrations/tracker-items'
import { integrationFetch } from '@/lib/server/integrations/sync/transport'
/**
 * Jira issue-tracker capability: manual ref parsing for ticket linking.
 * The externalId namespace is the issue KEY (e.g. "PROJ-42") — matching what
 * `jiraInboundHandler.parseStatusChange` emits (`payload.issue.key`) for
 * reverse lookup.
 */
import type {
  IssueTrackerCapability,
  ParsedIssueRef,
  TrackerSearch,
} from '@/lib/server/integrations/types'
import { issueError } from '@/lib/server/integrations/message-utils'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'

/** Markdown → minimal ADF: one paragraph per blank-line-separated block.
 *  Deliberately lossy (markdown syntax renders literally) — converting GFM to
 *  full ADF is a project of its own; the jira HOOK keeps its richer
 *  event-specific ADF construction and does not route through here. */
function markdownToAdf(markdown: string): Record<string, unknown> {
  const blocks = markdown.split(/\n{2,}/).filter((b) => b.trim().length > 0)
  const content = (blocks.length > 0 ? blocks : ['']).map((block) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: block }],
  }))
  return { version: 1, type: 'doc', content }
}

// A browse URL on any Jira site (cloud or server) or the bare KEY-123
// shorthand. Keys are uppercased for storage — Jira keys are canonically
// uppercase and the inbound payload always reports them that way.
const BROWSE_URL_RE = /^https?:\/\/([^/\s]+)\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)\/?(?:[?#].*)?$/
const KEY_RE = /^([A-Za-z][A-Za-z0-9_]*-\d+)$/

function jiraText(node: unknown, depth = 0): string {
  if (depth > 32 || !node || typeof node !== 'object') return ''
  const { text, content, type } = node as { text?: unknown; content?: unknown; type?: string }
  if (typeof text === 'string') return text
  if (type === 'hardBreak') return ' '
  return Array.isArray(content)
    ? content.map((x) => jiraText(x, depth + 1)).join(type === 'paragraph' ? '' : ' ')
    : ''
}

export interface JiraIssueStatus {
  labels?: string[]
  content?: string
  /** The current key, which differs from the requested one after a project move. */
  key?: string
  status?: string
  projectId?: string
  projectKey?: string
  title?: string
  assignee?: { name: string; avatarUrl?: string } | null
  /** Jira's own format, e.g. `2026-11-24T13:07:35.977+0000`. */
  updated?: string
}

function jiraFailure(status: number, detail: string): Error {
  if (status === 401) {
    return issueError('Authentication failed. Please reconnect Jira.', {
      status,
      retryable: false,
    })
  }
  if (status === 429) return issueError('Rate limited by Jira API.', { status, retryable: true })
  return issueError(`HTTP ${status}: ${detail}`, { status })
}

/**
 * Read an issue's current status and project from the connected site.
 * Returns null on 404, which Jira also sends when the token cannot see the issue.
 */
export async function getJiraIssueStatus(
  accessToken: string,
  cloudId: string,
  issueIdOrKey: string,
  includeLabels = false
): Promise<JiraIssueStatus | null> {
  const response = await integrationFetch(
    `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/issue/${encodeURIComponent(issueIdOrKey)}?fields=status,project,updated,summary,assignee${includeLabels ? ',labels,description' : ''}`,
    {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    }
  )
  if (response.status === 404) return null
  if (!response.ok) throw jiraFailure(response.status, await response.text())

  const data = (await response.json()) as {
    key?: unknown
    fields?: {
      status?: { name?: unknown }
      summary?: string
      labels?: string[]
      description?: unknown
      assignee?: { displayName: string; avatarUrls?: Record<string, string> } | null
      project?: { id?: unknown; key?: unknown }
      updated?: unknown
    }
  }
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  return {
    key: text(data.key),
    status: text(data.fields?.status?.name),
    title: text(data.fields?.summary),
    ...(includeLabels
      ? { labels: data.fields?.labels ?? [], content: jiraText(data.fields?.description) }
      : {}),
    assignee: data.fields?.assignee
      ? {
          name: data.fields.assignee.displayName,
          avatarUrl: data.fields.assignee.avatarUrls?.['48x48'],
        }
      : data.fields?.assignee === null
        ? null
        : undefined,
    projectId: text(data.fields?.project?.id),
    projectKey: text(data.fields?.project?.key),
    updated: text(data.fields?.updated),
  }
}

function sameProject(project: string, id?: string, key?: string) {
  return Boolean(
    project &&
    (/^\d+$/.test(project) ? project === id : project.toUpperCase() === key?.toUpperCase())
  )
}
export const jiraIssues: IssueTrackerCapability = {
  async inspect({ auth, reference, includeLabels }) {
    const ref = jiraIssues.parseRef!(reference, auth)
    if (!ref || !auth.cloudId || !auth.channelId) throw issueError('INVALID_ISSUE_REF')
    const data = await getJiraIssueStatus(
      String(auth.accessToken),
      String(auth.cloudId),
      ref.externalId,
      includeLabels
    )
    if (
      !data?.title ||
      data.key !== ref.externalId ||
      !sameProject(String(auth.channelId).split(':')[0], data.projectId, data.projectKey)
    )
      throw issueError('TRACKER_REF_UNAVAILABLE')
    return {
      ...jiraIssues.parseRef!(data.key, auth)!,
      title: data.title,
      content: data.content ?? '',
      ...(includeLabels ? { labels: data.labels } : {}),
      state: data.status,
      assignee: data.assignee,
      version: data.updated,
    }
  },
  parseRef(input: string, config: Record<string, unknown>): ParsedIssueRef | null {
    const trimmed = input.trim()
    const urlMatch = BROWSE_URL_RE.exec(trimmed)
    if (urlMatch) {
      // Pin the connected site when known: inbound reverse-lookup is by bare
      // issue key, so a foreign site's PROJ-42 would collide with the real one.
      const configuredHost =
        typeof config.siteUrl === 'string' ? new URL(config.siteUrl).host.toLowerCase() : null
      if (configuredHost && urlMatch[1].toLowerCase() !== configuredHost) {
        throw withRefusalValues(
          new ValidationError(
            'SITE_MISMATCH',
            `Issue must belong to the connected Jira site (${configuredHost})`
          ),
          { host: configuredHost }
        )
      }
      const key = urlMatch[2].toUpperCase()
      return { externalId: key, externalDisplayId: key, externalUrl: trimmed }
    }
    const keyMatch = KEY_RE.exec(trimmed)
    if (!keyMatch) return null
    const key = keyMatch[1].toUpperCase()
    // Best-effort URL from the connected site when configured; the link is
    // still fully functional (inbound sync keys on externalId) without one.
    const siteUrl = typeof config.siteUrl === 'string' ? config.siteUrl.replace(/\/$/, '') : null
    return {
      externalId: key,
      externalDisplayId: key,
      externalUrl: siteUrl ? `${siteUrl}/browse/${key}` : null,
    }
  },

  async create({ auth, title, bodyMarkdown }): Promise<ParsedIssueRef> {
    // The config UI stores the connected project as the composite
    // channelId "projectId:issueTypeId" (see jira-config.tsx); a legacy
    // single-value channelId has no issue type and lets Jira pick a default.
    if (typeof auth.channelId !== 'string' || auth.channelId.length === 0) {
      throw issueError('No Jira project configured', { retryable: false })
    }
    const [projectId, channelIssueTypeId] = auth.channelId.split(':')
    const cloudId = auth.cloudId as string
    const accessToken = auth.accessToken as string
    const siteUrl = typeof auth.siteUrl === 'string' ? auth.siteUrl.replace(/\/$/, '') : null
    const issueTypeId =
      channelIssueTypeId ?? (typeof auth.issueTypeId === 'string' ? auth.issueTypeId : undefined)

    const response = await integrationFetch(
      `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          fields: {
            project: { id: projectId },
            summary: title,
            description: markdownToAdf(bodyMarkdown),
            ...(issueTypeId ? { issuetype: { id: issueTypeId } } : {}),
          },
        }),
      }
    )

    if (!response.ok) throw jiraFailure(response.status, await response.text())

    const result = (await response.json()) as { key?: string }
    if (!result.key) {
      throw issueError('No issue key returned', { retryable: false })
    }
    return {
      externalId: result.key,
      externalDisplayId: result.key,
      externalUrl: siteUrl ? `${siteUrl}/browse/${result.key}` : null,
    }
  },
}

export const searchIssues: TrackerSearch = trackerSearch(
  jiraIssues,
  /^[\w]+-\d+$|^https?:\/\//,
  async ({ accessToken, config, query }) => {
    const project = String(config.channelId).split(':')[0]
    const title = query.replace(/[^\p{L}\p{N} _]/gu, ' ').trim()
    if (!config.cloudId || !title || !/^\w+$/.test(project)) return []
    const response = await integrationFetch(
      `https://api.atlassian.com/ex/jira/${encodeURIComponent(String(config.cloudId))}/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jql: String.raw`project = "${project}" AND summary ~ "${title}" ORDER BY updated DESC`,
          fields: ['summary', 'project'],
          maxResults: 10,
        }),
      }
    )
    if (!response.ok) throw jiraFailure(response.status, 'TRACKER_SEARCH_FAILED')
    const data = (await response.json()) as {
      issues: { key: string; fields: { summary: string; project: { id: string; key: string } } }[]
    }
    return data.issues
      .filter((x) => sameProject(project, x.fields.project.id, x.fields.project.key))
      .map((x) => ({ externalId: x.key, title: x.fields.summary }))
  }
)
