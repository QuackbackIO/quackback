import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { SegmentId, InviteId } from '@quackback/ids'
import { db, invitation, eq, desc, lt, and, segments, inArray, isNull } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError, ConflictError } from '@/lib/shared/errors'
import { normalizeDomain } from '@/lib/server/auth/normalize-domain'
import { getBaseUrl } from '@/lib/server/config'
import {
  readSettingsRow,
  parsePortalConfig,
  writeLockedSettings,
} from '../settings/settings.helpers'
import { getPortalConfig, updatePortalConfig } from '../settings/settings.service'
import type { PortalConfig, UpdatePortalConfigInput } from '../settings/settings.types'
import { auditPortalAccess } from '../settings/portal-audit'
import { changeModeration } from '../settings/portal-moderation'
import { portalAppearance, publishPortalCustomisation } from '../settings/portal-customise.service'
import { apiScopeHeld, apiKeyAuditActor, type ApiAuthContext } from './auth'
import {
  invitationPage,
  type sendPortalInviteSchema,
  type accessPolicy,
  type appearanceChange,
  type moderationDefaultSchema,
} from './portal-contract'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import { profileRow } from './account'
import {
  inviteCustomers,
  cancelPortalInvitation,
  resendPortalInvitation,
} from '../principals/portal-invitations'

function revisionOf(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function accessReview(config: PortalConfig) {
  const policy = {
    visibility: config.access?.visibility ?? 'public',
    allowedDomains: config.access?.allowedDomains ?? [],
    allowedSegmentIds: config.access?.allowedSegmentIds ?? [],
    widgetSignIn: config.access?.widgetSignIn ?? false,
    // A null answer inherits workspace signup policy.
    openSignup: config.openSignup ?? null,
    allowAnonymous: config.features.allowAnonymous,
    support: config.support?.enabled ?? false,
  }
  return { revision: revisionOf(policy), ...policy }
}

export async function getPortalAccess() {
  return accessReview(await getPortalConfig('fresh'))
}

export async function setPortalAccess(
  auth: ApiAuthContext,
  input: z.infer<typeof accessPolicy>,
  headers: Headers
) {
  const domains = input.allowedDomains?.map((raw) => {
    const domain = normalizeDomain(raw.replace(/^@/, ''))
    if (!domain)
      throw new ValidationError(
        'INVALID_DOMAIN',
        'Choose valid email domains without protocols or paths.'
      )
    return domain
  })
  const { before, access, result } = await writeLockedSettings({}, async (tx, row) => {
    const before = parsePortalConfig(row.portalConfig)
    const previous = accessReview(before)
    if (previous.revision !== input.revision)
      throw new ConflictError(
        'STALE_REVIEW',
        'Read the current portal policy and repeat the change.'
      )
    if (input.allowedSegmentIds?.length) {
      const selected = await tx
        .select({ id: segments.id })
        .from(segments)
        .where(
          and(
            inArray(segments.id, input.allowedSegmentIds as SegmentId[]),
            isNull(segments.deletedAt)
          )
        )
        .for('share')
      if (selected.length !== input.allowedSegmentIds.length)
        throw new ValidationError(
          'INVALID_SEGMENTS',
          'Choose distinct, active segments from this workspace.'
        )
    }
    const access = {
      visibility: input.visibility ?? previous.visibility,
      allowedDomains: domains ? [...new Set(domains)] : previous.allowedDomains,
      allowedSegmentIds: input.allowedSegmentIds ?? previous.allowedSegmentIds,
      widgetSignIn: input.widgetSignIn ?? previous.widgetSignIn,
    }
    const patch: UpdatePortalConfigInput = { access }
    if (input.openSignup !== undefined) patch.openSignup = input.openSignup
    if (input.allowAnonymous !== undefined)
      patch.features = { allowAnonymous: input.allowAnonymous }
    if (input.support !== undefined) patch.support = { enabled: input.support }
    const updated = await updatePortalConfig(patch, { executor: tx })
    return { before, access, result: accessReview(updated) }
  })
  await auditPortalAccess(before, access, apiKeyAuditActor(auth), headers)
  return result
}

/** The branding editor combines multiple permission domains in one atomic
 * publish. A settings-only key cannot read or publish Help Center fields. */
function permitted(auth: ApiAuthContext, write = false) {
  const helpCenter = apiScopeHeld(auth, write ? 'write:article' : 'read:article')
  return new Set(
    [...auth.permissions].filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE || helpCenter)
  )
}
export async function appearance(auth: ApiAuthContext) {
  const value = portalAppearance(await readSettingsRow('fresh'), permitted(auth))
  return { revision: revisionOf(value), value }
}
export async function publish(
  auth: ApiAuthContext,
  input: z.infer<typeof appearanceChange>,
  headers: Headers
) {
  const before = await appearance(auth)
  const { revision, ...patch } = input
  if (revision !== before.revision)
    throw new ConflictError('STALE_REVIEW', 'Review the current portal appearance first.')
  const result = await publishPortalCustomisation(
    { ...patch, before: before.value },
    {
      headers,
      permissions: [...permitted(auth, true)],
      actor: apiKeyAuditActor(auth),
      baseUrl: getBaseUrl(),
    }
  )
  if (!result.ok) {
    if (result.code === 'SETTINGS_CHANGED') throw new ConflictError(result.code, result.message)
    throw new ValidationError(result.code, result.message)
  }
  return { parts: result.parts, ...(await appearance(auth)) }
}
export async function getModeration() {
  return { moderationDefault: (await getPortalConfig('fresh')).moderationDefault }
}
export async function setModeration(
  auth: ApiAuthContext,
  input: z.infer<typeof moderationDefaultSchema>
) {
  return changeModeration(input, apiKeyAuditActor(auth))
}

// Keyset pagination over sortable invite IDs. Never select tokens, invitation
// links, team roles, or a team invitation even if a caller supplies its ID.
export async function portalInvites(url: URL) {
  const { limit, status, cursor } = validatedQuery(url, invitationPage)
  const { id, email, createdAt, expiresAt, lastSentAt } = invitation
  const rows = await db
    .select({ id, email, status: invitation.status, createdAt, expiresAt, lastSentAt })
    .from(invitation)
    .where(
      and(
        eq(invitation.kind, 'portal'),
        status ? eq(invitation.status, status) : undefined,
        cursor ? lt(id, cursor as InviteId) : undefined
      )
    )
    .orderBy(desc(id))
    .limit(limit + 1)
  const data = rows.slice(0, limit),
    hasMore = rows.length > limit
  return { data, pagination: { hasMore, cursor: hasMore ? data.at(-1)!.id : null } }
}

async function invitationContext(auth: ApiAuthContext, headers: Headers) {
  const [{ userId }, settings] = await Promise.all([
    profileRow(auth),
    db.query.settings.findFirst({ columns: { name: true } }),
  ])
  if (!settings) throw new ValidationError('NOT_CONFIGURED', 'Workspace unavailable.')
  return { auth: { user: { id: userId }, settings }, headers, actor: apiKeyAuditActor(auth) }
}

const inviteId = (id: string) => parseTypeId<InviteId>(id, 'invite', 'portal invitation ID')

export async function invite(
  auth: ApiAuthContext,
  data: z.infer<typeof sendPortalInviteSchema>,
  headers: Headers
) {
  const ctx = await invitationContext(auth, headers)
  const { results } = await inviteCustomers(data, ctx)
  return {
    results: results.map((item) =>
      item.ok
        ? item
        : {
            email: item.email,
            ok: false,
            code: item.code ?? 'DELIVERY_UNKNOWN',
          }
    ),
  }
}
export async function cancelInvite(auth: ApiAuthContext, id: string, headers: Headers) {
  return cancelPortalInvitation(inviteId(id), await invitationContext(auth, headers))
}
export async function resendInvite(auth: ApiAuthContext, id: string, headers: Headers) {
  const { inviteId: target, emailSent } = await resendPortalInvitation(
    inviteId(id),
    await invitationContext(auth, headers)
  )
  return { inviteId: target, emailSent }
}
