import { describe, expect, it, vi } from 'vitest'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { BARE_GATE_CLASSIFICATIONS, gateKey, type Classification } from '../classifications'
import { evaluate } from '../matrix'
import { PRINCIPAL_CLASS_BY_ID } from '../principals'
import { resolveSurfaces } from '../resolve'
import { scanAuthzSurfaces, scanSourceFile } from '../scan'

// Feed isolated route snippets into the real scanner and resolver. The complete
// workspace registry and the rendered permission table have their own tests.
vi.mock('../scan', async (original) => ({
  ...(await original<typeof import('../scan')>()),
  scanAuthzSurfaces: vi.fn(),
}))
vi.mock('../classifications', async (original) => ({
  ...(await original<typeof import('../classifications')>()),
  BARE_GATE_CLASSIFICATIONS: {},
  INLINE_CLASSIFICATIONS: {},
  ALIAS_RESOLUTIONS: {},
}))

function resolve(classification?: Omit<Classification, 'why'>, checks = '') {
  const file = 'routes/api/v1/example.ts'
  const key = gateKey(file, 'PATCH')
  const gate = classification ? '' : ', { permission: PERMISSIONS.POST_CREATE }'
  const code = `export const Route = r({ server: { handlers: { PATCH: async ({ request }) => {
    const auth = await withApiKeyAuth(request${gate})
    ${checks}
  } } } })`
  if (classification) BARE_GATE_CLASSIFICATIONS[key] = { ...classification, why: 'test handler' }
  try {
    vi.mocked(scanAuthzSurfaces).mockReturnValueOnce(scanSourceFile(file, code))
    return resolveSurfaces('fixture')
  } finally {
    delete BARE_GATE_CLASSIFICATIONS[key]
  }
}

function route(...args: Parameters<typeof resolve>) {
  const { surfaces, errors } = resolve(...args)
  expect(errors).toEqual([])
  expect(surfaces).toHaveLength(1)
  return surfaces[0]
}

function key(permissions: PermissionKey[], scopes: ApiKeyScope[]) {
  return {
    ...PRINCIPAL_CLASS_BY_ID.full_api_key,
    permissions: new Set(permissions),
    restScopes: new Set(scopes),
  }
}

describe('combined REST requirements', () => {
  it('requires the primary permission, every additional permission and the extra scope on the same key', () => {
    const handler = route(
      undefined,
      `
      assertApiPermissions(auth, [PERMISSIONS.POST_CREATE, PERMISSIONS.POST_VIEW_PRIVATE])
      assertApiScope(auth, 'read:access')
      assertApiScope(auth, 'read:access')
      if (privateOnly) assertApiScope(auth, 'read:billing')
      assertApiScope(other, 'write:settings')
    `
    )
    expect(handler.authz).toEqual({
      type: 'permission',
      permission: P.POST_CREATE,
      also: [P.POST_VIEW_PRIVATE],
      alsoScopes: ['read:access'],
    })
    const both = [P.POST_CREATE, P.POST_VIEW_PRIVATE]
    expect(evaluate(key(both, ['read:access']), handler)).toBe('allow')
    expect(evaluate(key(both, ['write:access']), handler)).toBe('allow')
    expect(evaluate(key(both, ['write:feedback']), handler)).toBe('deny')
    expect(evaluate(key([P.POST_CREATE], ['read:access']), handler)).toBe('deny')
    expect(evaluate(key([P.POST_VIEW_PRIVATE], ['read:access']), handler)).toBe('deny')
  })

  it('requires all mandatory grants as well as one field-specific grant', () => {
    const handler = route(
      {
        intent: 'DYNAMIC_PERMISSION',
        resolvesToAny: [P.MEMBER_MANAGE, P.SETTINGS_MANAGE],
        requiredPermissions: [P.MEMBER_VIEW],
      },
      "assertApiScope(auth, 'write:access')"
    )
    const both = [P.MEMBER_VIEW, P.MEMBER_MANAGE]
    expect(evaluate(key(both, ['write:access']), handler)).toBe('allow')
    expect(evaluate(key([P.MEMBER_VIEW, P.SETTINGS_MANAGE], ['write:access']), handler)).toBe(
      'allow'
    )
    expect(evaluate(key([P.MEMBER_MANAGE], ['write:access']), handler)).toBe('deny')
    expect(evaluate(key([P.MEMBER_VIEW], ['write:access']), handler)).toBe('deny')
    expect(evaluate(key(both, ['read:access']), handler)).toBe('deny')
  })

  it('requires a write scope for a personal action', () => {
    const handler = route({ intent: 'SCOPED_WRITE', scope: 'write:account' })
    expect(evaluate(key([], ['write:account']), handler)).toBe('allow')
    expect(evaluate(key([], ['read:account']), handler)).toBe('deny')
    expect(evaluate(PRINCIPAL_CLASS_BY_ID.full_api_key, handler)).toBe('deny')
  })

  it('requires the explicit export scope and every permission on the role', () => {
    const handler = route({
      intent: 'SCOPED_ALL',
      scope: 'write:exports',
      requiredPermissions: [P.POST_CREATE, P.SETTINGS_MANAGE],
    })
    const granted = key([], ['write:exports'])
    expect(evaluate(granted, handler)).toBe('allow')
    expect(evaluate({ ...granted, role: 'member' }, handler)).toBe('deny')
    expect(evaluate(key([], ['read:exports']), handler)).toBe('deny')
  })

  it('rejects read-only declarations on write routes and empty all-of requirements', () => {
    for (const intent of ['SCOPED_WRITE', 'SCOPED_ALL'] as const) {
      const result = resolve({
        intent,
        scope: 'read:exports',
        requiredPermissions: [P.POST_CREATE],
      })
      expect(result.errors).toEqual([expect.stringContaining(intent)])
      expect(result.surfaces).toEqual([])
    }
    const empty = resolve({ intent: 'SCOPED_ALL', scope: 'write:exports' })
    expect(empty.errors).toEqual([expect.stringContaining('SCOPED_ALL')])
    expect(empty.surfaces).toEqual([])
  })

  it('reports misspelled additional checks instead of omitting them silently', () => {
    const { errors } = resolve(
      undefined,
      `
      assertApiScope(auth, 'read:unknown')
      assertApiPermissions(auth, [PERMISSIONS.UNKNOWN])
    `
    )
    expect(errors).toContainEqual(expect.stringContaining('unknown key scope read:unknown'))
    expect(errors).toContainEqual(expect.stringContaining('unknown PERMISSIONS.UNKNOWN'))
  })
})
