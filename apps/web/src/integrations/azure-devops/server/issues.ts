import { trackerSearch } from '@/lib/server/integrations/tracker-items'
/**
 * Azure DevOps issue-tracker capability: manual ref parsing for ticket
 * linking. The externalId namespace is the numeric work item id — matching
 * what `azureDevOpsInboundHandler.parseStatusChange` emits for reverse
 * lookup. URL-only on purpose: a bare number is ambiguous across projects,
 * and unlike GitHub there is no compact owner/repo#n shorthand convention.
 */
import type {
  IssueTrackerCapability,
  ParsedIssueRef,
  TrackerSearch,
} from '@/lib/server/integrations/types'
import {
  createWorkItem,
  azureDevOpsApi,
  getWorkItemStatus,
} from '@/integrations/azure-devops/server/api'
import { organizationFromUrl } from '@/integrations/azure-devops/server/url'
import { escapeHtml, issueError } from '@/lib/server/integrations/message-utils'
import { ValidationError, withRefusalValues } from '@/lib/shared/errors'

/** Markdown → minimal HTML for the work-item description field: escaped text,
 *  one <p> per blank-line-separated block, <br> within blocks. Deliberately
 *  lossy, same trade-off as the Jira capability's minimal ADF. */
function markdownToHtml(markdown: string): string {
  const blocks = markdown.split(/\n{2,}/).filter((b) => b.trim().length > 0)
  if (blocks.length === 0) return '<p></p>'
  return blocks.map((b) => `<p>${escapeHtml(b).replaceAll('\n', '<br>')}</p>`).join('')
}

// A work item URL on dev.azure.com or a visualstudio.com legacy host, e.g.
// https://dev.azure.com/org/project/_workitems/edit/123 or
// https://org.visualstudio.com/project/_workitems/edit/123
const WORK_ITEM_URL_RE =
  /^https?:\/\/(dev\.azure\.com\/[^/\s]+|[^/.\s]+\.visualstudio\.com)\/[^\s]*_workitems\/edit\/(\d+)\/?(?:[?#].*)?$/i

export const azureDevOpsIssues: IssueTrackerCapability = {
  async inspect({ auth, reference }) {
    const id =
      /^(?:AB)?#?(\d+)$/i.exec(reference)?.[1] ??
      azureDevOpsIssues.parseRef!(reference, auth)?.externalId
    const project = String(auth.channelId ?? '').split(':')[0]
    if (!id || !project || !auth.organizationName) throw issueError('INVALID_ISSUE_REF')
    const org = String(auth.organizationName)
    const item = await getWorkItemStatus(String(auth.accessToken), org, id)
    if (!item.title || item.project?.toLowerCase() !== project.toLowerCase())
      throw issueError('TRACKER_REF_UNAVAILABLE')
    return {
      externalId: id,
      externalDisplayId: `AB#${id}`,
      externalUrl: `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_workitems/edit/${id}`,
      title: item.title,
      state: item.state,
      assignee: item.assignee,
      content: '',
      version: item.changedDate,
    }
  },
  parseRef(input: string, config: Record<string, unknown>): ParsedIssueRef | null {
    const trimmed = input.trim()
    const m = WORK_ITEM_URL_RE.exec(trimmed)
    if (!m) return null
    const id = Number.parseInt(m[2], 10)
    if (!Number.isSafeInteger(id) || id <= 0) return null
    // Pin the connected organization when known: inbound reverse-lookup is by
    // bare work item id, so a foreign org's #123 would collide.
    const urlOrg = organizationFromUrl(trimmed)?.toLowerCase()
    const configuredOrg =
      typeof config.organizationName === 'string' ? config.organizationName.toLowerCase() : null
    if (configuredOrg && urlOrg && urlOrg !== configuredOrg) {
      throw withRefusalValues(
        new ValidationError(
          'ORG_MISMATCH',
          `Work item must belong to the connected organization (${configuredOrg})`
        ),
        { organization: configuredOrg }
      )
    }
    return { externalId: String(id), externalDisplayId: `#${id}`, externalUrl: trimmed }
  },

  async create({ auth, title, bodyMarkdown }): Promise<ParsedIssueRef> {
    const channelId = auth.channelId as string
    const pat = auth.accessToken as string
    const organizationName = auth.organizationName as string
    const [project, workItemType] = channelId.split(':')
    if (!project || !workItemType) {
      throw issueError('Invalid configuration: missing project or work item type', {
        retryable: false,
      })
    }

    try {
      const result = await createWorkItem(pat, organizationName, project, workItemType, {
        title,
        description: markdownToHtml(bodyMarkdown),
      })
      return {
        externalId: String(result.id),
        externalDisplayId: `#${result.id}`,
        externalUrl: result.url,
      }
    } catch (error) {
      const status = (error as { status?: number }).status
      if (status === 401 || status === 403) {
        throw issueError('Authentication failed. Please reconnect Azure DevOps.', {
          status,
          retryable: false,
        })
      }
      throw error
    }
  },
}

export const searchIssues: TrackerSearch = trackerSearch(
  azureDevOpsIssues,
  /^(?:AB)?#?\d+$|^https?:\/\//i,
  async ({ accessToken, config, query }) => {
    const project = String(config.channelId).split(':')[0]
    const title = query.replace(/[^\p{L}\p{N} _-]/gu, ' ').trim()
    if (!title || !project || !config.organizationName) return []
    const base = `https://dev.azure.com/${encodeURIComponent(String(config.organizationName))}/${encodeURIComponent(project)}/_apis/wit`
    const search = await azureDevOpsApi(
      'POST',
      `${base}/wiql?$top=10&api-version=7.1`,
      accessToken,
      {
        query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.Title] CONTAINS '${title}' ORDER BY [System.ChangedDate] DESC`,
      }
    )
    const data = (await search.json()) as { workItems: { id: number }[] }
    const ids = data.workItems
      .map((i) => i.id)
      .filter(Number.isSafeInteger)
      .slice(0, 10)
    if (!ids.length) return []
    const result = await azureDevOpsApi(
      'GET',
      `${base}/workitems?ids=${ids.join(',')}&fields=System.TeamProject,System.Title&api-version=7.1`,
      accessToken
    )
    const items = (await result.json()) as {
      value: { id: number; fields: Record<string, string> }[]
    }
    return items.value
      .filter(
        (item) =>
          ids.includes(item.id) &&
          item.fields['System.TeamProject']?.toLowerCase() === project.toLowerCase()
      )
      .map((item) => ({
        externalId: String(item.id),
        displayId: `AB#${item.id}`,
        title: item.fields['System.Title'],
      }))
  }
)
