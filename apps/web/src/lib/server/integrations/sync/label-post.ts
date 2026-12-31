import { z } from 'zod'
import { boardIdSchema } from '@quackback/ids/zod'
import { and, db, eq, integrations, postExternalLinks } from '@/lib/server/db'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { stripMarkdownPreview } from '@/lib/shared/utils/string'
import { NotFoundError } from '@/lib/shared/errors'
import { getIntegration } from '../index'
import { getIntegrationAuth } from '../token-refresh'
import { installationIdentity, syncDestination, syncHash } from './identity'
import { queueSyncOperation, type SyncTransaction } from './ledger'
import type { SyncClaim, SyncOutcome } from './types'

type Connection = typeof integrations.$inferSelect
const settings = z.object({
  enabled: z.literal(true),
  label: z.string().trim().min(1).max(80),
  boardId: boardIdSchema,
})
const issueData = z.object({
  externalId: z.string(),
  externalDisplayId: z.string(),
  externalUrl: z.string().nullable(),
  title: z.string().trim().min(1),
  content: z.string(),
  label: z.string(),
  boardId: boardIdSchema,
  state: z.string().optional(),
  assignee: z.object({ name: z.string(), avatarUrl: z.string().nullish() }).nullish(),
})
const linear = z.object({
  type: z.literal('Issue'),
  action: z.enum(['create', 'update']),
  data: z.object({ id: z.string().uuid(), teamId: z.string().optional() }),
})
const jira = z.object({
  webhookEvent: z.enum(['jira:issue_created', 'jira:issue_updated']),
  issue: z.object({ key: z.string().regex(/^[A-Z][A-Z0-9_]*-[0-9]+$/i) }),
})

export function labelReference(provider: string, body: string, channelId: string) {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  } catch {
    return
  }
  if (provider === 'linear') {
    const issue = linear.safeParse(payload).data?.data
    if (issue && (!issue.teamId || issue.teamId === channelId)) return issue.id
  }
  if (provider === 'jira') return jira.safeParse(payload).data?.issue.key.toUpperCase()
}

function matchesLink(integrationId: Connection['id'], externalId: string) {
  return and(
    eq(postExternalLinks.integrationId, integrationId),
    eq(postExternalLinks.externalId, externalId)
  )
}

function destination(row: Connection) {
  const config = row.config as Record<string, unknown>
  return syncDestination(
    { channelId: config.channelId },
    config,
    getIntegration(row.integrationType)
  )
}

// Only the authenticated issue identifier is a hint. Read the connected project or
// team before copying any text. In particular, Jira payload fields are not proof
// of site, project, label membership, or issue content.
export async function prepareLabelPost(row: Connection, body: unknown) {
  const config = row.config as Record<string, unknown>
  const rule = settings.safeParse(config.labelToPost).data
  if (!rule || typeof body !== 'string' || !row.principalId || typeof config.channelId !== 'string')
    return
  const id = labelReference(row.integrationType, body, config.channelId)
  if (!id) return
  if (
    await db.query.postExternalLinks.findFirst({
      where: matchesLink(row.id, id),
      columns: { id: true },
    })
  )
    return
  const inspect = getIntegration(row.integrationType)?.issues?.inspect
  if (!inspect) return
  const credentials = await getIntegrationAuth(row.id)
  const installation = installationIdentity(row)
  if (
    credentials.installation !== installation ||
    credentials.config.channelId !== config.channelId
  )
    return
  const issue = await inspect({
    reference: id,
    auth: { ...credentials.config, ...credentials.secrets, accessToken: credentials.accessToken },
    includeLabels: true,
  })
  if (
    issue.externalId !== id ||
    !issue.labels?.some((label) => label.trim().toLowerCase() === rule.label.toLowerCase())
  )
    return
  const data = issueData.parse({
    ...issue,
    label: rule.label,
    boardId: rule.boardId,
    content: stripMarkdownPreview(issue.content, 600),
  })
  // Keep the snapshot in the encrypted receipt. Only an eligible issue consumes
  // its permanent identity, so an unrelated update cannot prevent a later import.
  return (tx: SyncTransaction) =>
    queueSyncOperation(
      {
        operationKey: `label-post:${row.id}:${id}`,
        installation,
        integrationId: row.id,
        provider: row.integrationType,
        kind: 'label-post',
        direction: 'inbound',
        sourceType: 'event',
        sourceId: id,
        remoteId: id,
        destination: destination(row),
        payload: { executor: 'label-post', data },
      },
      tx
    )
}

class CancelImport extends Error {}
export async function applyLabelPost(
  claim: SyncClaim,
  row: Connection,
  payload: Record<string, unknown>
): Promise<SyncOutcome> {
  const data = issueData.parse(payload)
  const principalId = row.principalId
  const op = claim.operation
  function eligible(current: Connection) {
    const rule = settings.safeParse((current.config as Record<string, unknown>).labelToPost).data
    return (
      current.status === 'active' &&
      current.principalId === principalId &&
      installationIdentity(current) === op.installation &&
      rule?.boardId === data.boardId &&
      rule.label === data.label &&
      syncHash(destination(current)) === op.destinationKey
    )
  }
  if (!principalId || !eligible(row))
    return { state: 'cancelled', errorCode: 'installation_changed' }
  if (
    await db.query.postExternalLinks.findFirst({
      where: matchesLink(row.id, data.externalId),
      columns: { id: true },
    })
  )
    return { state: 'succeeded' }
  const { createPost } = await import('@/lib/server/domains/posts/post.service')
  try {
    await createPost(
      {
        boardId: data.boardId,
        title: data.title.slice(0, 200),
        content: data.content,
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: data.content ? [{ type: 'text', text: data.content }] : [],
            },
          ],
        },
      },
      { principalId, actor: boundedServiceActor(new Set([PERMISSIONS.POST_CREATE]), principalId) },
      {
        afterInsert: async (tx, postId) => {
          // The post service locks the board. Lock this connection and recheck the
          // rule and link in the same transaction as the insert, even on lease loss.
          const [current] = await tx
            .select()
            .from(integrations)
            .where(eq(integrations.id, row.id))
            .for('update')
          if (
            !current ||
            !eligible(current) ||
            (await tx.query.postExternalLinks.findFirst({
              where: matchesLink(row.id, data.externalId),
              columns: { id: true },
            }))
          )
            throw new CancelImport()
          await tx.insert(postExternalLinks).values({
            postId,
            integrationId: row.id,
            integrationType: row.integrationType,
            externalId: data.externalId,
            externalDisplayId: data.externalDisplayId,
            externalUrl: data.externalUrl,
            origin: 'reference',
            remoteTitle: data.title,
            remoteState: data.state,
            remoteAssigneeName: data.assignee?.name,
            remoteAssigneeAvatarUrl: data.assignee?.avatarUrl,
            syncScope: `${op.installation}:${op.destinationKey}`,
          })
        },
      }
    )
    return { state: 'succeeded' }
  } catch (error) {
    if (error instanceof CancelImport) return { state: 'cancelled' }
    if (error instanceof NotFoundError && error.code === 'BOARD_NOT_FOUND')
      return { state: 'failed', errorCode: 'source_unavailable' }
    throw error
  }
}
