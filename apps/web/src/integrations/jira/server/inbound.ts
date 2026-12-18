/**
 * Jira inbound webhook handler.
 *
 * OAuth 2.0 dynamic webhooks authenticate with a bearer JWT signed by the
 * app client secret, not HMAC X-Hub-Signature (that is the admin-webhook API).
 * The token carries no body hash, so it proves the sender but not the body.
 * A status changelog entry is only a trigger: the issue is read back from the
 * connected site and must belong to the connected project.
 */

import { jwtVerify } from 'jose'
import type {
  InboundWebhookHandler,
  InboundWebhookResult,
} from '@/lib/server/integrations/inbound-types'
import { isoTimestamp } from '@/lib/server/integrations/inbound-time'
import { getJiraIssueStatus, type JiraIssueStatus } from '@/integrations/jira/server/issues'
import { jiraProjectRef } from '@/integrations/jira/server/webhook-registration'
import { jwtClaimNames, observeJiraDeliverySite } from '@/integrations/jira/server/inbound-site'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'jira-inbound' })

/** True or false when the project can be compared, null when either side is unknown. */
function matchesProject(projectRef: string, issue: JiraIssueStatus): boolean | null {
  if (!projectRef) return null
  // The ref is a numeric project id; legacy configs hold a project key.
  if (/^\d+$/.test(projectRef)) {
    return issue.projectId ? issue.projectId === projectRef : null
  }
  return issue.projectKey ? issue.projectKey.toLowerCase() === projectRef.toLowerCase() : null
}

async function verifyHs256Jwt(token: string, secret: string): Promise<boolean> {
  try {
    await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      clockTolerance: '60s',
    })
    return true
  } catch {
    return false
  }
}

/**
 * Record what a verified delivery says about where it came from: the claim
 * names on its token and whether its payload names the connected site. A
 * delivery for another site is logged at warn and still processed.
 */
function logDeliveryOrigin(token: string, body: string, config: Record<string, unknown>): void {
  try {
    const site = observeJiraDeliverySite(body, config)
    const fields = {
      claim_names: jwtClaimNames(token),
      site_check: site.check,
      site_evidence: site.evidence,
    }
    if (site.check === 'mismatch') {
      log.warn(
        { ...fields, delivered_site: site.deliveredSite, connected_site: config.cloudId },
        'jira inbound webhook names a site other than the connected one'
      )
      return
    }
    log.info(fields, 'jira inbound webhook verified')
  } catch (err) {
    log.debug({ err }, 'jira inbound webhook origin not recorded')
  }
}

export const jiraInboundHandler: InboundWebhookHandler = {
  statusMode: 'automatic',
  async verifySignature(
    request: Request,
    body: string,
    _secret: string,
    context?: { config: Record<string, unknown> }
  ): Promise<true | Response> {
    const raw = request.headers.get('Authorization')
    const token = raw?.startsWith('Bearer ') ? raw.slice('Bearer '.length).trim() : ''
    if (!token) {
      return new Response('Missing bearer token', { status: 401 })
    }

    const { getPlatformCredentials } =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    const credentials = await getPlatformCredentials('jira')
    const clientSecret = credentials?.clientSecret
    if (!clientSecret) {
      return new Response('Jira credentials not configured', { status: 401 })
    }

    if (!(await verifyHs256Jwt(token, clientSecret))) {
      return new Response('Invalid signature', { status: 401 })
    }

    logDeliveryOrigin(token, body, context?.config ?? {})
    return true
  },

  async parseStatusChange(
    body: string,
    config: Record<string, unknown>,
    secrets: Record<string, unknown>
  ): Promise<InboundWebhookResult | null> {
    const payload = JSON.parse(body)

    if (
      !payload.webhookEvent?.includes('issue_updated') &&
      payload.webhookEvent !== 'jira:issue_updated'
    ) {
      return null
    }

    const statusChange = payload.changelog?.items?.find(
      (item: { field: string }) => item.field === 'status'
    )
    if (!statusChange) return null

    const issueKey = payload.issue?.key
    if (typeof issueKey !== 'string' || !issueKey) return null

    const eventType = 'jira:issue_updated'
    const cloudId = typeof config.cloudId === 'string' ? config.cloudId : null
    const token = typeof secrets.accessToken === 'string' ? secrets.accessToken : null
    if (!cloudId || !token) {
      return { externalId: issueKey, externalStatus: statusChange.toString, eventType }
    }

    // The issue id survives a project move; the key does not.
    const issueId = String(payload.issue?.id ?? '')
    const current = await getJiraIssueStatus(
      token,
      cloudId,
      /^\d+$/.test(issueId) ? issueId : issueKey
    )
    if (!current?.status) return null
    // The unsigned key picks the link, so it must name the issue that was read back.
    const sameIssue = current.key ? current.key.toUpperCase() === issueKey.toUpperCase() : null
    if (sameIssue === false) return null

    const channelId = typeof config.channelId === 'string' ? config.channelId : ''
    const projectMatch = matchesProject(jiraProjectRef(channelId), current)
    if (projectMatch === false) return null

    return {
      // Links store the key the issue had when linked; a moved issue keeps its old key there.
      externalId: issueKey,
      externalStatus: current.status,
      ...(current.title || current.assignee !== undefined
        ? { presentation: { title: current.title, assignee: current.assignee } }
        : {}),
      eventType,
      destinationId: projectMatch && sameIssue ? channelId : undefined,
      occurredAt: isoTimestamp(current.updated),
    }
  },
}
