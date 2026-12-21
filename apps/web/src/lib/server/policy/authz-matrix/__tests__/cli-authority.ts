import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedSurface } from '../resolve'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { EntryPoint } from '../scan'
import {
  API_KEY_SCOPES,
  hasApiScope,
  scopeForPermission,
  type ApiKeyScope,
} from '@/lib/shared/api-key-scopes'

type Policy = { permission: string | null; scope: string | null }
const route = 'routes/api/v1/'
function endpoint(file: string, method: string) {
  const path = file
    .slice(route.length, -3)
    .replaceAll('.', '/')
    .replace(/\/index$/, '')
    .replace(/\$(\w+)/g, '{$1}')
  return method + ' /' + path
}
function required(...scopes: ApiKeyScope[]) {
  const unique = [...new Set(scopes)]
  return unique
    .filter(
      (scope) =>
        !hasApiScope(
          unique.filter((other) => other !== scope),
          scope
        )
    )
    .sort()
}

// Most dynamic gates derive their scope from the candidate permissions.
// These routes have explicit read, review or per-purpose scope rules.
// Keep the permission candidates anchored to the server's closed set.
function dynamicPolicy(
  operation: string,
  auth: Extract<ResolvedSurface['authz'], { type: 'dynamic_permission' }>
) {
  const choices = auth.permissions.join(' | ')
  const permissions = [...(auth.also ?? []), choices].join(' + ')
  const scopes = required(
    ...auth.permissions.map(scopeForPermission),
    ...(auth.also ?? []).map(scopeForPermission),
    ...(auth.alsoScopes ?? [])
  )
  const scope = scopes.join(' + ')
  if (operation.includes(' /help-center/'))
    return { permission: choices + ' for drafts and restricted content', scope: 'read:article' }
  switch (operation) {
    case 'PATCH /posts/{postId}':
      return {
        permission:
          (auth.also ?? []).join(' + ') +
          ' plus the permission for each changed field (' +
          choices +
          ')',
        scope,
      }
    case 'POST /conversations/bulk':
    case 'POST /tickets/bulk':
      return { permission: permissions + ' plus the permission for the chosen action', scope }
    case 'PATCH /messages/{messageId}':
    case 'DELETE /messages/{messageId}':
      return {
        permission:
          permissions +
          ' plus visibility and ownership of the selected message' +
          (operation.startsWith('DELETE ') ? ' unless moderating' : ''),
        scope,
      }
    case 'POST /files':
      return { permission: choices, scope: scopes.join(' | ') }
    case 'GET /settings':
    case 'GET /settings/{area}':
      return { permission: 'Varies by settings area', scope: 'read:settings' }
    case 'PATCH /settings/{area}':
      return { permission: 'Varies by settings area', scope: 'read:settings + write:settings' }
    case 'POST /settings/receipts/{receiptId}/undo':
      return { permission: choices, scope: 'write:settings' }
    case 'GET /settings/email/footer':
      return { permission: choices, scope: 'read:settings' }
    case 'GET /settings/email/switches':
      return { permission: 'Varies by email purpose', scope: 'read:settings' }
    case 'PATCH /settings/email/switches/{purposeId}':
      return { permission: 'Varies by email purpose', scope: 'write:settings' }
    case 'POST /settings/email/test':
      return { permission: choices, scope: 'write:account + email purpose scope' }
    default:
      return { permission: permissions, scope }
  }
}

// Allow different ordering only in a plain disjunction. A conditional
// description or a conjunction must preserve the required terms.
function alternatives(value: string) {
  return /^[a-z_.:]+(?: \| [a-z_.:]+)*$/.test(value) ? value.split(' | ').sort().join(' | ') : value
}

const conditions: Record<string, string> = {
  'POST /posts': ' plus post.set_status, post.set_tags or post.set_author if supplied',
  'POST /posts/{postId}/vote/proxy': ' plus admin and post.set_author for original dates',
}

/** Compare the CLI's advertised grants with the gates checked by the server.
 * Field-dependent permissions need separate tests with real request bodies.
 * Wrappers serving the same handler resolve to that handler, aliases included.
 */
export function cliAuthorityErrors(
  src: string,
  surfaces: ResolvedSurface[],
  entries: EntryPoint[],
  overrides: Record<string, Partial<Policy>> = {}
) {
  const manifest = JSON.parse(
    readFileSync(join(src, '../../../packages/cli/src/api/manifest.json'), 'utf8')
  ) as Record<string, Policy>
  const problems: string[] = []
  const scopes: string[] = JSON.parse(
    readFileSync(join(src, '../../../packages/cli/src/api/shared-scopes.json'), 'utf8')
  )
  if (scopes.sort().join(',') !== [...API_KEY_SCOPES].sort().join(','))
    problems.push(
      'CLI shared scopes differ from API_KEY_SCOPES. Personal scopes must never be implied by a legacy key.'
    )
  const resolved = new Map<string, ResolvedSurface>()
  const delegates = new Map<string, ResolvedSurface>()
  for (const s of surfaces) {
    if (!s.file.startsWith(route)) continue
    if (/^[A-Z]+$/.test(s.surface)) resolved.set(endpoint(s.file, s.surface), s)
    else if (s.file.startsWith(route + 'status/-')) delegates.set(s.surface, s)
  }
  for (const e of entries) {
    if (!e.file.startsWith(route + 'status/') || e.gated) continue
    const source = readFileSync(join(src, e.file), 'utf8')
    const name = new RegExp(
      '\\b' + e.surface + '\\s*:\\s*async\\s*\\([^)]*\\)\\s*=>\\s*(\\w+Handler)\\('
    ).exec(source)?.[1]
    if (name && delegates.has(name)) resolved.set(endpoint(e.file, e.surface), delegates.get(name)!)
  }
  const permissionKeys = new Set<string>(ALL_PERMISSIONS)
  for (const [operation, saved] of Object.entries(manifest)) {
    const policy = { ...saved, ...overrides[operation] }
    const surface =
      resolved.get(operation) ?? resolved.get(operation.replace(' /members', ' /principals'))
    if (!surface) {
      problems.push(operation + ' missing authorization gate')
      continue
    }
    const auth = surface.authz
    const permission = policy.permission?.replace(' (personal key only)', '') ?? ''
    for (const key of permission.match(/\b[a-z_]+(?:\.[a-z_]+)+\b/g) ?? [])
      if (!permissionKeys.has(key)) problems.push(operation + ' lists unknown permission ' + key)
    const check = (base: string, scopes: ApiKeyScope[] | string) => {
      const permissionText = base + (conditions[operation] ?? '')
      if (alternatives(permission) !== alternatives(permissionText))
        problems.push(
          operation +
            ' expects permission ' +
            permissionText +
            ' but CLI lists ' +
            policy.permission
        )
      const expected = (
        typeof scopes === 'string' ? scopes.split(' + ').sort() : required(...scopes)
      ).join(' + ')
      // Webhook events and import destinations add read/write gates per request.
      const provided =
        policy.scope
          ?.split(' + ')
          .filter(
            (p) =>
              !(operation.includes(' /webhooks') && p === 'event read scopes') &&
              !(operation.includes(' /imports/') && p === 'destination read/write')
          )
          .sort()
          .join(' + ') ?? ''
      if (alternatives(expected) !== alternatives(provided))
        problems.push(operation + ' expects scope ' + expected + ' but CLI lists ' + policy.scope)
    }
    switch (auth.type) {
      case 'permission': {
        const perms = [auth.permission, ...(auth.also ?? [])]
        check(perms.join(' + '), [...perms.map(scopeForPermission), ...(auth.alsoScopes ?? [])])
        break
      }
      case 'scoped_read':
        check([auth.permissions.join(' | '), ...(auth.also ?? [])].join(' + '), [
          auth.scope,
          ...(auth.also ?? []).map(scopeForPermission),
          ...(auth.alsoScopes ?? []),
        ])
        break
      case 'scoped_all':
        check(auth.permissions.join(' + '), [auth.scope])
        break
      case 'scoped_write':
        check('', [auth.scope])
        break
      case 'key_identity':
        check('', [])
        break
      case 'dynamic_permission': {
        const dynamic = dynamicPolicy(operation, auth)
        check(dynamic.permission, dynamic.scope)
        break
      }
      default:
        problems.push(operation + ' has an unrecognized API gate ' + auth.type)
    }
  }
  return problems
}
