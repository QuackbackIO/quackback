import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { generateId } from '@quackback/ids'
import type { UserId, PrincipalId, SegmentId } from '@quackback/ids'
import {
  db,
  user,
  session,
  segments,
  principal,
  widgetIdentifiedSession,
  eq,
  and,
  gt,
  isNull,
  sql,
} from '@/lib/server/db'
import {
  ensurePrincipalForUser,
  updatePrincipalFields,
} from '@/lib/server/domains/principals/principal.factory'
import { isBlocked } from '@/lib/server/domains/principals/blocking'
import { isTeamMember } from '@/lib/shared/roles'
import { getWidgetConfig, getWidgetSecret } from '@/lib/server/domains/settings/settings.widget'
import { recordTokenExpiryWarning } from '@/lib/server/domains/settings/widget-token-expiry'
import { getAllUserVotedPostIds } from '@/lib/server/domains/posts/post.public'
import { absolutizeOffHostAssetUrl } from '@/lib/server/storage/asset-url'
import { getPublicUrlOrNull } from '@/lib/server/storage/s3'
import { resolveAndMergeAnonymousToken } from '@/lib/server/auth/identify-merge'
import {
  verifyWidgetIdentityToken,
  type WidgetTokenExpiry,
} from '@/lib/server/widget/identity-token'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'
import { safeEmail } from '@/lib/shared/utils/string'
import { checkWidgetIdentifyRateLimit } from '@/lib/server/auth/widget-rate-limit'
import {
  EXTERNAL_ID_KEY,
  metadataMergeSql,
  validateAndCoerceAttributes,
} from '@/lib/server/domains/users/user.attributes'
import { reconcileWidgetMemberships } from '@/lib/server/domains/segments/segment-membership.service'
import { reevaluateSegmentsForPerson } from '@/lib/server/domains/segments/segment-person-change'
import { writeUserUpdates } from '@/lib/server/domains/users/user.identify'
import {
  EVERY_PERSON_FIELD,
  changedMetadataFields,
  type PersonField,
} from '@/lib/server/domains/segments/segment-person-fields'
import { captureCountryFromHeaders } from '@/lib/server/auth/country-capture'
import { detectLocale } from '@/lib/server/auth/locale-capture'
import { normalizeLocale } from '@/lib/shared/i18n'
import { logger } from '@/lib/server/logger'
import { SEGMENT_SLUG_MAX } from '@/lib/shared/schemas/segments'

const log = logger.child({ component: 'widget-identify' })

// Identify is verified-only: a session for a real user is minted exclusively
// from an ssoToken signed by the customer's own backend with the widget
// secret. There is no unverified id+email path — accepting one would let any
// visitor claim an arbitrary email (see GH issue #300); anonymous visitors get
// anonymous sessions elsewhere and never identify.
const identifySchema = z.object({
  ssoToken: z.string().min(1),
  // Anonymous→identified merge: previous widget session token
  previousToken: z.string().optional(),
  // The host page's widget `locale`, recorded as the person's detected
  // language when the product has it (else the browser's language is).
  locale: z.string().max(64).optional(),
})

/** JWT claims that are identity fields or standard JWT metadata — not custom attributes */
export const RESERVED_JWT_CLAIMS = new Set([
  'sub',
  'id',
  'email',
  'email_verified',
  'name',
  'avatarURL',
  'avatarUrl',
  'segments',
  'iat',
  'exp',
  'nbf',
  'iss',
  'aud',
  'jti',
])

/** Extract non-reserved claims from a verified JWT payload for attribute processing */
export function extractCustomClaims(payload: Record<string, unknown>): Record<string, unknown> {
  const custom: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (!RESERVED_JWT_CLAIMS.has(key)) {
      custom[key] = value
    }
  }
  return custom
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
/** How many unknown claimed segment slugs one warning lists. */
const UNKNOWN_SLUGS_LOGGED = 20

function jsonError(code: string, message: string, status: number): Response {
  return Response.json({ error: { code, message } }, { status })
}

/**
 * Decide what a verified token's expiry means for this workspace. Returns a
 * refusal, or null to carry on.
 *
 * A token whose `exp` is no more than a day ahead needs nothing. One with no
 * `exp` is refused where the workspace requires an expiry. Everywhere else a
 * token with no `exp`, or one too far ahead, is accepted, recorded for the
 * Install page and logged, at most once an hour. Recording is best effort: a
 * failed write never fails the identify.
 */
async function checkTokenExpiry(expiry: WidgetTokenExpiry): Promise<Response | null> {
  if (expiry === 'ok') return null
  if (expiry === 'missing' && (await getWidgetConfig()).requireTokenExpiry === true) {
    return jsonError(
      'TOKEN_INVALID',
      'ssoToken must carry an exp claim, in seconds since the epoch',
      403
    )
  }
  try {
    if (await recordTokenExpiryWarning(expiry)) {
      log.warn(
        { token_expiry: expiry },
        expiry === 'missing'
          ? 'widget identity token accepted with no exp claim: it stays valid until the signing secret is regenerated'
          : 'widget identity token accepted with an exp more than 24 hours ahead: exp is in seconds, not milliseconds'
      )
    }
  } catch (err) {
    log.error({ err }, 'could not record the widget token expiry warning')
  }
  return null
}

/**
 * Record the HMAC-verification provenance of a widget-identified
 * session. Upsert semantics — re-identifying the same session flips
 * `hmacVerified` to the latest value, so a session that loses HMAC
 * verification on a re-identify must lose the trust it carries.
 *
 * The widget handoff route reads this row before inserting a
 * `widget_origin_session` marker; without an `hmacVerified=true`
 * row, the handoff refuses to grant the portal widget branch.
 *
 * Exported for unit-test reach. Called once per identify, after
 * `findOrCreateSession` returns the session token.
 */
export async function recordWidgetSessionProvenance(
  sessionId: string,
  hmacVerified: boolean
): Promise<void> {
  await db
    .insert(widgetIdentifiedSession)
    .values({ sessionId, hmacVerified })
    .onConflictDoUpdate({
      target: widgetIdentifiedSession.sessionId,
      set: { hmacVerified, identifiedAt: sql`now()` },
    })
}

async function findOrCreateSession(
  userId: UserId,
  request: Request,
  opts?: { teammate?: boolean }
): Promise<{ id: string; token: string }> {
  // Teammates must not reuse a portal-scoped session from an earlier
  // customer handoff — that token would pass widget-only mutation guards.
  const scopeClause = opts?.teammate
    ? eq(session.scope, 'widget')
    : sql`${session.scope} in ('widget', 'portal')`
  const existingSession = await db.query.session.findFirst({
    where: and(
      eq(session.userId, userId),
      gt(session.expiresAt, new Date()),
      scopeClause,
      sql`exists (select 1 from widget_identified_session wis where wis.session_id = ${session.id} and wis.hmac_verified = true)`
    ),
  })
  if (existingSession && !(opts?.teammate && existingSession.scope !== 'widget')) {
    await db
      .update(session)
      .set({ updatedAt: new Date() })
      .where(eq(session.id, existingSession.id))
    return { id: existingSession.id, token: existingSession.token }
  }
  const token = crypto.randomUUID()
  const id = crypto.randomUUID()
  const now = new Date()
  await db.insert(session).values({
    id,
    token,
    userId,
    scope: 'widget',
    expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    createdAt: now,
    updatedAt: now,
    ipAddress: getClientIp(request),
    userAgent: request.headers.get('user-agent') ?? null,
  })
  return { id, token }
}

/**
 * The REST identify's bounds for the same fields (api/v1/users/identify.ts).
 * A claim outside them still reaches the user row as before, but is not
 * copied onto the principal, whose name and picture are public on posts and
 * comments.
 */
const principalDisplayName = z.string().min(1).max(200)
const principalAvatarUrl = z.string().url()

interface IdentifiedUser {
  id: string
  email: string
  name?: string
  avatarURL?: string
}

export const Route = createFileRoute('/api/widget/identify')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const widgetConfig = await getWidgetConfig()
        if (!widgetConfig.enabled) {
          return jsonError('WIDGET_DISABLED', 'Widget is not enabled', 403)
        }

        // Bound identify attempts per client before any token work (Phase 6 R1):
        // this endpoint is open, so it must not be an unmetered ssoToken oracle.
        const rl = await checkWidgetIdentifyRateLimit(getClientIp(request.headers)).catch(() => ({
          allowed: true,
        }))
        if (!rl.allowed) {
          return jsonError(
            'RATE_LIMITED',
            'Too many identify attempts, please try again later',
            429
          )
        }

        let body: z.infer<typeof identifySchema>
        try {
          const raw = await request.json()
          body = identifySchema.parse(raw)
        } catch {
          return jsonError('VALIDATION_ERROR', 'Invalid request body', 400)
        }

        // Verified-only: the HMAC-signed JWT from the customer's backend is the
        // sole identity source (see identifySchema note / GH issue #300).
        const widgetSecret = await getWidgetSecret()
        if (!widgetSecret) {
          return jsonError('SERVER_ERROR', 'Widget secret not configured', 500)
        }
        const verified = verifyWidgetIdentityToken(body.ssoToken, widgetSecret)
        if (!verified) {
          return jsonError('TOKEN_INVALID', 'Invalid or expired ssoToken', 403)
        }
        const expiryRefusal = await checkTokenExpiry(verified.expiry)
        if (expiryRefusal) return expiryRefusal
        const claims: Record<string, unknown> = verified.payload

        // Extract identity fields from the JWT claims
        const sub =
          typeof claims.sub === 'string'
            ? claims.sub
            : typeof claims.id === 'string'
              ? claims.id
              : undefined
        const email = typeof claims.email === 'string' ? claims.email : undefined
        if (!sub || !email) {
          return jsonError(
            'TOKEN_INVALID',
            'ssoToken must contain sub (or id) and email claims',
            400
          )
        }

        // The host app's statement about the address. Only JSON booleans
        // count; any other value is treated as absent.
        const emailVerifiedClaim =
          typeof claims.email_verified === 'boolean' ? claims.email_verified : undefined
        const emailUnverified = emailVerifiedClaim === false

        const identified: IdentifiedUser = {
          id: sub,
          email,
          name: typeof claims.name === 'string' ? claims.name : undefined,
          avatarURL:
            typeof claims.avatarURL === 'string'
              ? claims.avatarURL
              : typeof claims.avatarUrl === 'string'
                ? claims.avatarUrl
                : undefined,
        }

        // Extract custom attributes (silently drop unknown/invalid)
        const customClaims = extractCustomClaims(claims)
        let validAttrs: Record<string, unknown> = {}
        if (Object.keys(customClaims).length > 0) {
          const { valid } = await validateAndCoerceAttributes(customClaims)
          validAttrs = valid
        }
        const hasAttrs = Object.keys(validAttrs).length > 0

        // Find or create user. Case-insensitive on email so a mixed-case
        // JWT ("ADMIN@x.com") cannot create a second row next to the stored
        // "admin@x.com" and break the one-email-per-account invariant. The
        // lookup mirrors segment-evaluator + recovery-codes.
        const normalizedEmail = identified.email.toLowerCase()
        // The JWT `sub` is the durable cross-device identity key — resolve by
        // it first so a returning visitor is recognized even after an email
        // change in the host app. Trusting it is safe: only the customer's
        // backend holds the widget secret that signed it.
        const externalId = identified.id
        let userRecord = await db.query.user.findFirst({
          where: eq(user.externalId, externalId),
        })
        if (userRecord) {
          const boundPrincipal = await db.query.principal.findFirst({
            where: eq(principal.userId, userRecord.id),
            columns: { id: true },
          })
          if (!boundPrincipal) {
            // Remove-from-portal leaves the Better-Auth user. If the unique
            // widget `sub` is still set, a later identify would resurrect that
            // husk (often with a stale email). Release it and treat as a miss.
            await db
              .update(user)
              .set({
                externalId: null,
                metadata: sql`(coalesce(nullif(${user.metadata}, ''), '{}')::jsonb - ${EXTERNAL_ID_KEY}::text)::text`,
                updatedAt: new Date(),
              })
              .where(eq(user.id, userRecord.id))
            userRecord = undefined
          }
        }
        if (!userRecord) {
          userRecord = await db.query.user.findFirst({
            where: sql`LOWER(${user.email}) = ${normalizedEmail}`,
          })
          if (userRecord) {
            // An email match joins an existing person only when the address
            // is not marked unverified, and moves a person from one subject
            // to another only when the host app says the address is verified.
            // Checked before the teammate branch so neither row kind is joined
            // or signed in on an email the host app does not vouch for.
            const boundElsewhere = !!userRecord.externalId && userRecord.externalId !== externalId
            if (emailUnverified || (boundElsewhere && emailVerifiedClaim !== true)) {
              log.warn(
                {
                  external_id: externalId,
                  claimed_email_masked: safeEmail(normalizedEmail),
                  matched_user_id: userRecord.id,
                  bound_external_id: userRecord.externalId,
                  email_verified: emailVerifiedClaim,
                },
                'verified identify email match refused for an account it cannot bind to'
              )
              return jsonError(
                'EMAIL_IN_USE',
                emailUnverified
                  ? 'This email is not verified by the host app and is already in use'
                  : 'This email is already bound to another account',
                409
              )
            }
          }
        }

        const country = captureCountryFromHeaders(request.headers)
        const detectedLocale = detectLocale(request.headers.get('accept-language'), body.locale)

        // The segment-readable details this identify changes.
        const segmentFields: PersonField[] = []
        if (userRecord) {
          // Do not write host-app profile fields onto a teammate row.
          const existingPrincipal = await db.query.principal.findFirst({
            where: eq(principal.userId, userRecord.id),
            columns: { role: true, type: true, displayName: true, avatarUrl: true },
          })
          const isTeammate = isTeamMember(existingPrincipal?.role)

          const updates: Record<string, unknown> = {}
          if (!isTeammate) {
            if (identified.name && identified.name !== userRecord.name) {
              updates.name = identified.name
            }
            if (identified.avatarURL && identified.avatarURL !== userRecord.image) {
              updates.image = identified.avatarURL
            }
            if (hasAttrs) {
              // Atomic JSONB merge in SQL (not a JS read/merge/write) so a
              // concurrent writer landing between the load above and this
              // update can never be clobbered. There are no removals on
              // this path.
              updates.metadata = metadataMergeSql(validAttrs, [])
            }
            if (externalId && !emailUnverified && userRecord.email !== normalizedEmail) {
              // `sub` is authoritative on a verified email change. Adopt the
              // new address, or fail closed when another account already holds
              // it — never keep a stale email on a signed identify.
              const emailHolder = await db.query.user.findFirst({
                columns: { id: true },
                where: sql`LOWER(${user.email}) = ${normalizedEmail}`,
              })
              if (emailHolder && emailHolder.id !== userRecord.id) {
                log.warn(
                  {
                    external_id: externalId,
                    claimed_email_masked: safeEmail(normalizedEmail),
                    bound_email_masked: safeEmail(userRecord.email),
                    bound_user_id: userRecord.id,
                    holder_user_id: emailHolder.id,
                  },
                  'verified identify email claim collides with another account'
                )
                return jsonError(
                  'EMAIL_IN_USE',
                  'This email is already bound to another account',
                  409
                )
              }
              updates.email = normalizedEmail
            }
            if (country && country !== userRecord.country) {
              updates.country = country
            }
            if (detectedLocale && detectedLocale !== userRecord.detectedLocale) {
              updates.detectedLocale = detectedLocale
              updates.detectedLocaleAt = new Date()
            }
            if (externalId && userRecord.externalId !== externalId) {
              // Stamp the durable subject: first sight of an unbound account, or
              // a rebind the host app vouched for with `email_verified: true`.
              updates.externalId = externalId
            }
            if (!userRecord.emailVerified && !emailUnverified) {
              // Address came from a signed JWT the host app does not mark unverified.
              updates.emailVerified = true
            }
          }

          if (Object.keys(updates).length > 0) {
            // A token that first verifies the address also clears the sign-in
            // links and sessions that predate it, in the same transaction.
            // Clearing them changes the sign-up source, which it reports.
            segmentFields.push(
              ...(await writeUserUpdates(userRecord.id, updates, userRecord.emailVerified))
            )
            if ('name' in updates) segmentFields.push('name')
            if ('email' in updates) segmentFields.push('email')
            if ('emailVerified' in updates) segmentFields.push('email_verified')
            if ('country' in updates) segmentFields.push('country')
            if ('metadata' in updates) {
              segmentFields.push(...changedMetadataFields(userRecord.metadata, validAttrs, []))
            }
            if (typeof updates.name === 'string') userRecord.name = updates.name
            if (typeof updates.email === 'string') userRecord.email = updates.email
            if ('image' in updates) userRecord.image = (updates.image as string | null) ?? null
            if (typeof updates.externalId === 'string') userRecord.externalId = updates.externalId
          }

          // Post and comment author labels read the principal, which
          // ensurePrincipalForUser never rewrites once it exists. Keep its
          // public name and picture in step with the claims, as the REST
          // identify does, for an ordinary portal user only. A principal that
          // already matches gets no write; the guards make the database
          // re-check the type and role read above.
          if (!isTeammate && existingPrincipal?.type === 'user') {
            const principalUpdates: { displayName?: string; avatarUrl?: string } = {}
            if (
              identified.name &&
              identified.name !== existingPrincipal.displayName &&
              principalDisplayName.safeParse(identified.name).success
            ) {
              principalUpdates.displayName = identified.name
            }
            if (
              identified.avatarURL &&
              identified.avatarURL !== existingPrincipal.avatarUrl &&
              principalAvatarUrl.safeParse(identified.avatarURL).success
            ) {
              principalUpdates.avatarUrl = identified.avatarURL
            }
            if (Object.keys(principalUpdates).length > 0) {
              await updatePrincipalFields({ userId: userRecord.id as UserId }, principalUpdates, {
                guards: { onlyType: 'user', onlyRole: 'user' },
              })
            }
          }
        } else {
          const [created] = await db
            .insert(user)
            .values({
              id: generateId('user'),
              name: identified.name || identified.email.split('@')[0],
              // Persist lowercase so future LOWER(email) lookups stay
              // index-eligible and the "one email per account" invariant
              // holds across mixed-case identify calls.
              email: normalizedEmail,
              emailVerified: !emailUnverified,
              image: identified.avatarURL ?? null,
              metadata: hasAttrs ? JSON.stringify(validAttrs) : null,
              country: country ?? null,
              detectedLocale,
              detectedLocaleAt: detectedLocale ? new Date() : null,
              // Only the verified path supplies a trusted subject; null otherwise.
              externalId,
              createdAt: new Date(),
              updatedAt: new Date(),
            })
            .returning()
          userRecord = created
          segmentFields.push(EVERY_PERSON_FIELD)
        }

        const userId = userRecord.id as UserId

        // Ensure principal record exists (read-first, race-safe).
        const { principal: principalRecord, created: principalCreated } =
          await ensurePrincipalForUser({
            userId,
            role: 'user',
            displayName: userRecord.name,
            avatarUrl: userRecord.image ?? null,
          })

        const principalId = principalRecord.id as PrincipalId
        // Before the response, so the session it returns already sees the
        // segments the new details grant (a plan upgrade, say). A principal
        // created just now was evaluated on every segment as it was made.
        if (!principalCreated) {
          await reevaluateSegmentsForPerson({ principalId }, segmentFields, 'widget_identify')
        }

        // Segments claim — the customer can tag the identified user with one
        // or more segment slugs in the signed JWT. Lookup by slug (unique),
        // not name. A slug that matches no live segment grants nothing and is
        // logged, since it usually means the token and the workspace disagree.
        //
        // The reconcile is what makes the claim authoritative on every
        // identify: adding NEW slugs grants membership, dropping a slug
        // from the JWT REMOVES the corresponding widget-sourced
        // membership. Without this, a canceled customer would keep their
        // `enterprise` membership forever and retain portal-access via
        // allowedSegmentIds. Manual / sso / api memberships are sticky
        // (addedBy='widget' filter inside reconcileWidgetMemberships).
        const rawSegments = Array.isArray(claims.segments) ? claims.segments : []
        // Dedupe and drop non-strings, then resolve every slug in one query:
        // this runs on the identify hot path.
        const slugSet = new Set<string>()
        for (const slug of rawSegments) {
          if (typeof slug === 'string' && slug.length > 0) slugSet.add(slug)
        }
        let resolvedSegmentIds: SegmentId[] = []
        if (slugSet.size > 0) {
          const slugList = Array.from(slugSet)
          const { inArray } = await import('@/lib/server/db')
          const rows = await db.query.segments.findMany({
            where: and(inArray(segments.slug, slugList), isNull(segments.deletedAt)),
            columns: { id: true, slug: true },
          })
          resolvedSegmentIds = rows.map((r) => r.id)
          const found = new Set(rows.map((r) => r.slug))
          const unknownSlugs = slugList.filter((slug) => !found.has(slug))
          if (unknownSlugs.length > 0) {
            // The claim is the host app's input: log a bounded sample.
            log.warn(
              {
                unknown_slugs: unknownSlugs
                  .slice(0, UNKNOWN_SLUGS_LOGGED)
                  .map((slug) => slug.slice(0, SEGMENT_SLUG_MAX)),
                unknown_slug_count: unknownSlugs.length,
                principal_id: principalId,
              },
              'widget identify claimed unknown segment slugs'
            )
          }
        }
        await reconcileWidgetMemberships({
          principalId,
          desiredSegmentIds: resolvedSegmentIds,
        })

        // Changelog auto-subscribe touchpoint (Changelog Settings §2): a
        // verified widget identify is one of the cheapest "we now know this
        // person" moments — already resolving/creating the principal on this
        // request. No-op when changelog.autoSubscribe is off or the row
        // already exists.
        const { ensureAutoSubscribed } =
          await import('@/lib/server/domains/changelog/changelog-subscription.service')
        ensureAutoSubscribed(principalId).catch((err) =>
          log.error({ err }, 'failed to auto-subscribe to changelog on widget identify')
        )

        // If the widget had a previous anonymous session, merge its activity.
        // Ownership check: the caller must send the previousToken as both a body
        // field AND the Authorization Bearer header to prove they own the session.
        if (body.previousToken) {
          const authHeader = request.headers.get('authorization') ?? ''
          const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null
          if (bearerToken && bearerToken === body.previousToken) {
            await resolveAndMergeAnonymousToken({
              previousToken: body.previousToken,
              targetPrincipalId: principalId,
              targetDisplayName: userRecord.name || 'User',
            })
          }
        }

        // Re-registration prevention (support platform §4.6): a blocked person
        // cannot mint a session by identifying. Checked AFTER the previousToken
        // merge so a block inherited from a blocked anonymous session (via the
        // fill-if-empty repoint step) is caught too.
        if (await isBlocked(principalId)) {
          return jsonError('BLOCKED', 'This account is blocked.', 403)
        }

        // Find/create session and fetch voted posts in parallel
        // (voted posts include any merged anonymous votes)
        const [sessionInfo, votedPostIdSet] = await Promise.all([
          findOrCreateSession(userId, request, {
            teammate: isTeamMember(principalRecord.role),
          }),
          getAllUserVotedPostIds(principalId),
        ])
        const votedPostIds = Array.from(votedPostIdSet)

        // Record HMAC-verification provenance for this session. The
        // widget-handoff route reads this to decide whether to grant
        // the portal widget branch. Identify is verified-only, so every
        // identified session carries hmacVerified=true.
        await recordWidgetSessionProvenance(sessionInfo.id, true)

        // No Set-Cookie — the widget sends the token as Bearer header.
        // An unsigned cookie here would poison Better Auth's signed-cookie
        // lookup in same-site deployments (#99).
        // Resolve avatar: custom upload (S3) takes priority over OAuth URL
        const storedAvatar = userRecord.imageKey ? getPublicUrlOrNull(userRecord.imageKey) : null
        const avatarUrl =
          (storedAvatar ? absolutizeOffHostAssetUrl(storedAvatar) : null) ??
          userRecord.image ??
          null

        return Response.json({
          sessionToken: sessionInfo.token,
          user: {
            id: userRecord.id,
            name: userRecord.name,
            email: userRecord.email,
            avatarUrl,
          },
          // The language the person chose in Preferences, which the widget
          // shows before the host page's locale; null for "Automatic".
          language: userRecord.preferredLanguage
            ? normalizeLocale(userRecord.preferredLanguage)
            : null,
          votedPostIds,
          // Teammates may use the widget as customers but must not mint a
          // portal OTT — that cookie would replace a dashboard login.
          canPortalHandoff: !isTeamMember(principalRecord.role),
        })
      },
    },
  },
})
