import { createHash, randomBytes } from 'node:crypto'
import { and, db, eq, gt, like, lt, session, user, verification } from '@/lib/server/db'
import {
  getRequestPrincipal,
  getRequestPermissions,
  getRequestSession,
} from '@/lib/server/auth/request-session'
import { requestWorkspaceHost } from '@/lib/server/workspaces/saas-edge-host'
import { logger } from '@/lib/server/logger'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'
import { incrementBucket } from '@/lib/server/utils/rate-bucket'
import { requireSettingsCached } from '@/lib/server/domains/settings/settings.helpers'
import { isPausedTeamSeat } from '@/lib/server/domains/plan-limits/plan-limits.seats'
import { hostingOf, keyPolicy } from '@/lib/server/domains/api/hosting'
import { stripInvisible } from '@/lib/shared/files/file-name'
import { isTeamMember, type Role } from '@/lib/shared/roles'
import { type PersonalKeyRequest, personalKeyRequest } from '@/lib/shared/personal-key-request'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { checkPersonalGrant, issuePersonalKey, personalKeysAllowed } from './personal-key-issue'
import { ForbiddenError } from '@/lib/shared/errors'
import { z } from 'zod'

const log = logger.child({ component: 'cli-login' })
const TTL_SECONDS = 300
const PREFIX = 'cli:login:'
const WAIT = PREFIX + 'waiting:'
const READY = PREFIX + 'approved:'
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const deviceName = z
  .string()
  .transform((name) => stripInvisible(name).trim())
  .refine((name) => Array.from(name).length <= 60)
const device = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('begin'), device: deviceName.optional() }),
  z.strictObject({
    action: z.literal('exchange'),
    deviceCode: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  }),
])
const binding = z.object({ host: z.string(), workspaceId: z.string() })
const waiting = binding.extend({ device: deviceName.optional() })
const approval = binding.extend({
  sid: z.string(),
  principalId: z.string(),
  options: personalKeyRequest,
})
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
const unavailable = () => reply({ error: 'login_unavailable' }, 403)
const expired = () => reply({ error: 'login_expired' }, 410)

// Use the edge-verified workspace host on Cloud. Preserve the listening port on
// loopback so separate local workspaces never share a device namespace.
function hostname(request: Request) {
  const host = requestWorkspaceHost(request)
  if (!host) throw Error('A workspace host is required')
  const url = new URL(request.url)
  return host === url.hostname ? url.host : host
}

async function throttle(request: Request, reason: string, maximum: number) {
  const { count } = await incrementBucket({
    key: 'cli:login:' + reason + ':' + digest(getClientIp(request)),
    windowSeconds: 60,
  })
  return count === null || count > maximum
}

// Only the CLI receives the high-entropy secret. The browser enters a second
// code and cannot read the secret. No personal key exists before exchange.
async function begin(request: Request, device?: string) {
  if (!(await personalKeysAllowed())) return unavailable()
  const workspace = await requireSettingsCached()
  const host = hostname(request)
  const deviceCode = randomBytes(32).toString('base64url')
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const code = Array.from(randomBytes(10), (byte) => alphabet[byte % 32]).join('')
  const now = Date.now()
  await db
    .delete(verification)
    .where(
      and(like(verification.identifier, PREFIX + '%'), lt(verification.expiresAt, new Date(now)))
    )
  await db.insert(verification).values({
    id: PREFIX + digest(code),
    identifier: WAIT + digest(deviceCode),
    value: JSON.stringify({ host, workspaceId: workspace.id, device }),
    expiresAt: new Date(now + TTL_SECONDS * 1000),
  })
  return reply({
    protocol: 1,
    deviceCode,
    userCode: code.slice(0, 5) + '-' + code.slice(5),
    expiresIn: TTL_SECONDS,
    interval: 3,
  })
}

async function browserSession(auth: AuthContext, userCode: string) {
  const code = userCode.trim().toUpperCase().replace('-', '')
  const current = await getRequestSession()
  if (
    auth.scope !== 'dashboard' ||
    current?.session.scope !== 'dashboard' ||
    current.user.id !== auth.user.id ||
    !/^[A-HJ-NP-Z2-9]{10}$/.test(code)
  )
    return null
  return { id: PREFIX + digest(code), sid: current.session.id }
}

function readWaiting(value: string, host: string, workspaceId: string) {
  const pending = waiting.parse(JSON.parse(value))
  return pending.host === host && pending.workspaceId === workspaceId ? pending : null
}

async function pendingLogin(request: Request, auth: AuthContext, id: string) {
  const [row] = await db
    .select()
    .from(verification)
    .where(
      and(
        eq(verification.id, id),
        gt(verification.expiresAt, new Date()),
        like(verification.identifier, WAIT + '%')
      )
    )
    .limit(1)
  if (!row) return null
  const pending = readWaiting(row.value, hostname(request), auth.settings.id)
  return pending && { row, pending }
}

export async function previewCliLogin(request: Request, auth: AuthContext, userCode: string) {
  const browser = await browserSession(auth, userCode)
  if (!browser) return { ok: false, code: 'INVALID_CODE' } as const
  if (await throttle(request, 'preview', 12)) return { ok: false, code: 'RATE_LIMITED' } as const
  const login = await pendingLogin(request, auth, browser.id)
  if (!login) return { ok: false, code: 'INVALID_CODE' } as const
  return {
    ok: true,
    device: login.pending.device || null,
    startedAt: login.row.createdAt.toISOString(),
  } as const
}

// Only the signed-in personal-key page can approve a terminal. No callback URL,
// key grants or role can be supplied by an anonymous CLI request.
export async function approveCliLogin(
  request: Request,
  auth: AuthContext,
  userCode: string,
  options: PersonalKeyRequest
) {
  const browser = await browserSession(auth, userCode)
  if (!browser) return { ok: false, code: 'INVALID_CODE' } as const
  if (await throttle(request, 'approve', 12)) return { ok: false, code: 'RATE_LIMITED' } as const

  // Only the signed-in browser gets advice about its own key policy or grants.
  // Check them before looking up the code so the advice doesn't depend on a match.
  try {
    const refusal = await checkPersonalGrant(auth, options)
    if (refusal) return { ok: false, code: refusal.code } as const
  } catch (error) {
    if (error instanceof ForbiddenError) return { ok: false, code: 'INVALID' } as const
    throw error
  }
  const login = await pendingLogin(request, auth, browser.id)
  if (!login) return { ok: false, code: 'INVALID_CODE' } as const
  const { row, pending } = login
  const approved = await db
    .update(verification)
    .set({
      identifier: READY + row.identifier.slice(WAIT.length),
      value: JSON.stringify({
        host: pending.host,
        workspaceId: pending.workspaceId,
        sid: browser.sid,
        principalId: auth.principal.id,
        options,
      }),
    })
    .where(
      and(
        eq(verification.id, row.id),
        eq(verification.value, row.value),
        eq(verification.identifier, row.identifier),
        gt(verification.expiresAt, new Date())
      )
    )
    .returning({ id: verification.id })
  return approved.length === 1
    ? ({ ok: true } as const)
    : ({ ok: false, code: 'INVALID_CODE' } as const)
}

// Load the current dashboard session and assigned permissions again. Never
// store a browser session token, key or snapshot of permissions in the grant.
async function approvingActor(grant: z.infer<typeof approval>): Promise<AuthContext | null> {
  const [person] = await db
    .select({ id: user.id, email: user.email, name: user.name, image: user.image })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .where(
      and(
        eq(session.id, grant.sid),
        eq(session.scope, 'dashboard'),
        gt(session.expiresAt, new Date())
      )
    )
    .limit(1)
  if (!person?.email) return null
  const record = await getRequestPrincipal(person.id)
  if (
    !record ||
    record.id !== grant.principalId ||
    !isTeamMember(record.role as Role) ||
    (await isPausedTeamSeat(record))
  )
    return null
  const settings = await requireSettingsCached()
  if (settings.id !== grant.workspaceId) return null
  return {
    settings: {
      id: settings.id,
      name: settings.name,
      slug: settings.slug,
      logoKey: settings.logoKey ?? null,
    },
    user: { ...person, email: person.email },
    principal: { id: record.id, type: record.type, role: record.role as Role },
    permissions: [...(await getRequestPermissions(record))],
    scope: 'dashboard',
  }
}

async function exchange(request: Request, deviceCode: string) {
  const hash = digest(deviceCode)
  const [row] = await db
    .select({ identifier: verification.identifier, value: verification.value })
    .from(verification)
    .where(and(eq(verification.identifier, WAIT + hash), gt(verification.expiresAt, new Date())))
    .limit(1)
  const workspace = await requireSettingsCached()
  const host = hostname(request)
  if (row)
    return readWaiting(row.value, host, workspace.id)
      ? reply({ status: 'pending' }, 202)
      : expired()
  // Delete and return the grant as a single operation, including across workers.
  const [claimed] = await db
    .delete(verification)
    .where(and(eq(verification.identifier, READY + hash), gt(verification.expiresAt, new Date())))
    .returning({ value: verification.value })
  if (!claimed) return expired()
  const grant = approval.parse(JSON.parse(claimed.value))
  if (grant.host !== host || grant.workspaceId !== workspace.id) return expired()
  const auth = await approvingActor(grant)
  if (!auth) return unavailable()
  const issued = await issuePersonalKey(auth, grant.options)
  if (!issued.ok) return unavailable()
  return reply({ status: 'approved', key: issued.plainTextKey, workspaceId: workspace.id })
}

export async function cliEndpoint(request: Request) {
  try {
    if (request.method === 'GET') {
      if (await throttle(request, 'info', 60)) return reply({ error: 'rate_limited' }, 429)
      const workspace = await db.query.settings.findFirst({
        columns: { cloud: true, developerConfig: true },
      })
      const hosting = await hostingOf(workspace?.cloud)
      return reply({
        protocol: 1,
        hosting,
        deviceLogin: keyPolicy(workspace?.developerConfig ?? null),
        operatorSetup: hosting === 'self-hosted',
      })
    }
    if (
      request.method !== 'POST' ||
      request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' ||
      !request.body
    )
      return reply({ error: 'bad_request' }, 400)
    if (await throttle(request, 'device', 180)) return reply({ error: 'rate_limited' }, 429)
    // The CLI sends a fixed-length JSON request. Require the bound before buffering.
    const size = Number(request.headers.get('content-length'))
    if (!Number.isSafeInteger(size) || size < 2 || size > 512)
      return reply({ error: 'bad_request' }, 400)
    const result = device.safeParse(await request.json().catch(() => null))
    if (!result.success) return reply({ error: 'bad_request' }, 400)
    if (result.data.action === 'begin') {
      if (await throttle(request, 'begin', 10)) return reply({ error: 'rate_limited' }, 429)
      return await begin(request, result.data.device)
    }
    return await exchange(request, result.data.deviceCode)
  } catch (error) {
    if (error instanceof ForbiddenError) return unavailable()
    // Keep submitted codes, stored values and exception messages out of the response and logs.
    log.warn(
      { error_class: error instanceof Error ? error.constructor.name : 'Unknown' },
      'CLI login unavailable'
    )
    return reply({ error: 'login_unavailable' }, 503)
  }
}
