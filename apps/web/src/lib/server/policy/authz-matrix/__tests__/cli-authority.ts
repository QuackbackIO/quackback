import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedSurface } from '../resolve'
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

/** Compare the CLI's advertised grants with the gates checked by the server.
 * Field-dependent permissions need separate tests with real request bodies.
 * Wrappers serving the same handler resolve to that handler, aliases included.
 */
export function cliAuthorityErrors(
  src: string,
  surfaces: ResolvedSurface[],
  entries: EntryPoint[]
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
  for (const [operation, policy] of Object.entries(manifest)) {
    const surface =
      resolved.get(operation) ?? resolved.get(operation.replace(' /members', ' /principals'))
    if (!surface) {
      problems.push(operation + ' missing authorization gate')
      continue
    }
    const auth = surface.authz
    const permission = policy.permission?.replace(' (personal key only)', '') ?? ''
    const matches = (text: string) => permission === text || permission.startsWith(text + ' plus ')
    const check = (permissionText: string, scopes: ApiKeyScope[]) => {
      if (!matches(permissionText))
        problems.push(
          operation +
            ' expects permission ' +
            permissionText +
            ' but CLI lists ' +
            policy.permission
        )
      const expected = required(...scopes).join(' + ')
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
      if (expected !== provided)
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
      case 'dynamic_permission':
        if (!policy.scope || !policy.permission)
          problems.push(operation + ' must document field-specific access')
        break
      default:
        problems.push(operation + ' has an unrecognized API gate ' + auth.type)
    }
  }
  return problems
}
