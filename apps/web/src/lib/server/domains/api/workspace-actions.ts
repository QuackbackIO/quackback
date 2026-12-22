import type { z } from 'zod'
import type { ImportRunId } from '@quackback/ids'
import { db, settings, eq, importRuns, importRunReviews, sql, and, desc } from '@/lib/server/db'
import { config, getBaseUrl } from '@/lib/server/config'
import { isEmailConfigured } from '@quackback/email'
import { isS3Usable } from '@/lib/server/storage/s3'
import { checkAddress } from '@/lib/server/install-checks'
import {
  buildWidgetLoaderSnippet,
  buildWidgetInstallSnippet,
} from '@/lib/shared/widget/install-prompt'
import { getMessengerInstallStatus } from '../onboarding/messenger-install'
import { sendInstructions } from '../onboarding/install-instructions'
import { ownedWorkspaces } from '../settings/cloud/owner-access'
import { getCloudConfig } from '../settings/cloud/cloud.service'
import { resolveFeatureFlags } from '../settings/settings.types'
import { isAdmin } from '@/lib/shared/roles'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError, ValidationError, NotFoundError } from '@/lib/shared/errors'
import { profileRow } from './account'
import { assertApiPermissions, type ApiAuthContext } from './auth'
import { validatedQuery } from './query'
import { importRunPage, type instructionEmail } from './workspace-actions-contract'

async function workspace() {
  const [row] = await db
    .select({
      id: settings.id,
      slug: settings.slug,
      name: settings.name,
      featureFlags: settings.featureFlags,
    })
    .from(settings)
    .limit(1)
  if (!row) throw new NotFoundError('WORKSPACE_NOT_FOUND', 'Workspace unavailable.')
  return row
}

export async function overview(headers: Headers) {
  const { id, name, slug, featureFlags } = await workspace()
  const cloud = await getCloudConfig()
  return {
    id,
    name,
    slug,
    baseUrl: getBaseUrl(),
    cloud: cloud.enabled,
    modules: resolveFeatureFlags(featureFlags),
    install: config.isPooledTenancy
      ? null
      : {
          email: isEmailConfigured(),
          storage: isS3Usable(),
          address: checkAddress(
            config.baseUrl,
            headers.get('x-forwarded-host') ?? headers.get('host'),
            headers.get('x-forwarded-proto')
          ),
        },
  }
}

export async function siblings(auth: ApiAuthContext) {
  const { userId, email, principalId } = await profileRow(auth)
  const result = await ownedWorkspaces({
    user: { id: userId, email },
    principal: { id: principalId },
  })
  // No owner handoff tokens, paths, user info or query strings in API output.
  return result.map(({ instanceId, displayName, url }) => {
    let origin: string | null = null
    if (url)
      try {
        const value = new URL(url)
        if (value.protocol === 'https:' && !value.username && !value.password) origin = value.origin
      } catch {
        /* No public address yet. */
      }
    return { instanceId, displayName, origin }
  })
}
export async function snippet() {
  const url = getBaseUrl()
  return {
    enabled: (await getMessengerInstallStatus()).enabled,
    snippet: buildWidgetLoaderSnippet(url),
    instructions: buildWidgetInstallSnippet(url),
  }
}

export async function emailInstructions(
  auth: ApiAuthContext,
  input: z.infer<typeof instructionEmail>
) {
  const { userId, email, emailVerified, name, principalId } = await profileRow(auth)
  if (!email || !emailVerified)
    throw new ForbiddenError(
      'VERIFIED_SENDER_REQUIRED',
      'Verify your email before sending instructions.'
    )
  return sendInstructions(
    {
      settings: await workspace(),
      user: { id: userId, name, email },
      principal: { id: principalId, role: auth.role },
    },
    input
  )
}

export async function history(auth: ApiAuthContext, url: URL) {
  const { view, cursor, limit } = validatedQuery(url, importRunPage)
  if (view === 'workspace') {
    assertApiPermissions(auth, [PERMISSIONS.AUDIT_VIEW])
    if (!isAdmin(auth.role))
      throw new ForbiddenError(
        'ADMIN_REQUIRED',
        'Only admins can review import history across this workspace.'
      )
  }
  const scope =
    view === 'mine' ? eq(importRuns.initiatedByPrincipalId, auth.principalId) : undefined
  // Keep Postgres microseconds in the cursor. Never put a raw filename,
  // customer data, rejected rows or a destination payload in this list.
  let after
  if (cursor) {
    const [anchor] = await db
      .select({ time: sql<string>`${importRuns.createdAt}::text` })
      .from(importRuns)
      .where(and(scope, eq(importRuns.id, cursor as ImportRunId)))
    if (!anchor) throw new ValidationError('INVALID_CURSOR', 'Refresh import history.')
    after = sql`(${importRuns.createdAt},${importRuns.id}) < (${anchor.time}::timestamptz,${sql.param(cursor as ImportRunId, importRuns.id)})`
  }
  const records = await db
    .select({
      id: importRuns.id,
      source: importRuns.source,
      status: importRuns.status,
      createdAt: importRuns.createdAt,
      finishedAt: importRuns.finishedAt,
      totals: importRuns.totals,
      reviewed: sql<boolean>`${importRunReviews.runId} IS NOT NULL`,
      mine: eq(importRuns.initiatedByPrincipalId, auth.principalId),
    })
    .from(importRuns)
    .leftJoin(importRunReviews, eq(importRuns.id, importRunReviews.runId))
    .where(and(scope, after))
    .orderBy(desc(importRuns.createdAt), desc(importRuns.id))
    .limit(limit + 1)
  const data = records.slice(0, limit)
  const hasMore = records.length > limit
  return { data, pagination: { hasMore, cursor: hasMore ? data.at(-1)!.id : null } }
}
