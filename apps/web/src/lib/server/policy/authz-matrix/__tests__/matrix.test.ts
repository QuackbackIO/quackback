import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'
import { SETTINGS_AREA_META } from '@/lib/shared/settings-registry'
import { cliAuthorityErrors } from './cli-authority'
import { resolveSurfaces } from '../resolve'
import { scanAllMcpTools, scanAllEntryPoints } from '../scan'
import { PRINCIPAL_CLASS_BY_ID, ALL_MCP_SCOPES } from '../principals'
import { evaluate, evaluateMcpTool, renderMatrixDoc } from '../matrix'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import {
  hasApiScope,
  isPersonalScope,
  PERSONAL_KEY_SCOPES,
  permissionsWithinScopes,
  type ApiKeyScope,
} from '@/lib/shared/api-key-scopes'
import type { PermissionKey } from '@/lib/shared/permissions'
import { STATUS_PAGE_READ_PERMISSIONS } from '@/routes/api/v1/status/-serialize'

const SRC_ROOT = join(__dirname, '../../../../..') // apps/web/src
const { surfaces } = resolveSurfaces(SRC_ROOT)
const tools = scanAllMcpTools(SRC_ROOT)
const entryPoints = scanAllEntryPoints(SRC_ROOT)

const byId = (id: string) => PRINCIPAL_CLASS_BY_ID[id as keyof typeof PRINCIPAL_CLASS_BY_ID]
const MANAGER = resolveActorPermissions('member')

const permServerFns = surfaces.filter(
  (s) => s.channel === 'server-fn' && s.authz.type === 'permission'
)
const endUserFns = surfaces.filter((s) => s.authz.type === 'end_user')

describe('server-function permission gates', () => {
  it('admin (Owner preset) passes every permission gate', () => {
    expect(permServerFns.every((s) => evaluate(byId('admin'), s) === 'allow')).toBe(true)
  })

  it('member outcome tracks the Manager preset exactly (allow AND deny)', () => {
    for (const s of permServerFns) {
      const expected = MANAGER.has((s.authz as { permission: PermissionKey }).permission)
        ? 'allow'
        : 'deny'
      expect(evaluate(byId('member'), s), `${s.file}::${s.surface}`).toBe(expected)
    }
    // The preset genuinely splits: some gates deny member, some allow.
    const memberDenied = permServerFns.filter((s) => evaluate(byId('member'), s) === 'deny')
    expect(memberDenied.length).toBeGreaterThan(0)
    expect(memberDenied.length).toBeLessThan(permServerFns.length)
  })

  it('portal + every widget class are denied all teammate permission gates', () => {
    for (const id of ['portal_user', 'anon_widget', 'unverified_widget', 'verified_widget']) {
      expect(
        permServerFns.every((s) => evaluate(byId(id), s) === 'deny'),
        id
      ).toBe(true)
    }
  })

  it('end-user gates admit portal + widget classes', () => {
    expect(endUserFns.length).toBeGreaterThan(0)
    for (const id of ['portal_user', 'anon_widget', 'verified_widget']) {
      expect(
        endUserFns.every((s) => evaluate(byId(id), s) === 'allow'),
        id
      ).toBe(true)
    }
  })
})

describe('widget class collapse', () => {
  it('anon / unverified / verified widgets are authorization-identical everywhere', () => {
    for (const s of surfaces) {
      const a = evaluate(byId('anon_widget'), s)
      expect(evaluate(byId('unverified_widget'), s)).toBe(a)
      expect(evaluate(byId('verified_widget'), s)).toBe(a)
    }
  })
})

describe('API-route channel reachability', () => {
  const apiSurfaces = surfaces.filter((s) => s.channel === 'api-route')

  it('cookie-session classes cannot reach REST (no API key) — the anonymous-to-REST baseline', () => {
    expect(apiSurfaces.length).toBeGreaterThan(0)
    for (const id of ['admin', 'member', 'portal_user', 'verified_widget']) {
      expect(
        apiSurfaces.every((s) => evaluate(byId(id), s) === 'n/a'),
        id
      ).toBe(true)
    }
  })

  it('an API key resolves REST gates against its owner permissions', () => {
    for (const s of apiSurfaces) {
      const expected =
        s.authz.type === 'public_data'
          ? 'allow'
          : s.authz.type === 'permission'
            ? [s.authz.permission, ...(s.authz.also ?? [])].every((p) =>
                byId('full_api_key').permissions.has(p)
              ) && (s.authz.alsoScopes ?? []).every((scope) => hasApiScope(ALL_MCP_SCOPES, scope))
              ? 'allow'
              : 'deny'
            : evaluate(byId('full_api_key'), s)
      expect(evaluate(byId('full_api_key'), s), `${s.file}::${s.surface}`).toBe(expected)
    }
  })
})

describe('portal customise authorization (decision Q2)', () => {
  it('lets settings.branding alone publish, import a brand, and read the tabs and welcome message', () => {
    const withOnly = (permission: PermissionKey) => ({
      ...byId('admin'),
      permissions: new Set<PermissionKey>([permission]),
    })
    for (const [file, name] of [
      ['lib/server/functions/portal-customise.ts', 'publishPortalCustomisationFn'],
      ['lib/server/functions/portal-customise.ts', 'importBrandFn'],
      ['lib/server/functions/portal-customise.ts', 'askPortalCustomiseFn'],
      ['lib/server/functions/settings.ts', 'fetchPortalPageConfigFn'],
      ['lib/server/functions/portal-summary.ts', 'fetchPortalSummaryFn'],
    ]) {
      const surface = surfaces.find((item) => item.file === file && item.surface === name)
      expect(surface, name).toBeDefined()
      expect(evaluate(withOnly('settings.branding'), surface!), name).toBe('allow')
      expect(evaluate(withOnly('help_center.manage'), surface!), name).toBe('deny')
      expect(evaluate(byId('portal_user'), surface!), name).toBe('deny')
    }
  })

  it('keeps the whole portal config, read and write, with settings.manage', () => {
    for (const name of ['fetchPortalConfig', 'updatePortalConfigFn']) {
      const surface = surfaces.find(
        (item) => item.file === 'lib/server/functions/settings.ts' && item.surface === name
      )
      expect(surface, name).toBeDefined()
      const withOnly = (permission: PermissionKey) => ({
        ...byId('admin'),
        permissions: new Set<PermissionKey>([permission]),
      })
      expect(evaluate(withOnly('settings.manage'), surface!), name).toBe('allow')
      expect(evaluate(withOnly('settings.branding'), surface!), name).toBe('deny')
    }
  })
})

describe('wide logo writes', () => {
  // The publish is the one way to set or clear the wide logo: it checks the
  // key was staged and keeps the old object for the sweep. No server
  // function saves or deletes it directly.
  it('has no direct save or delete of the header logo key', () => {
    for (const name of ['saveHeaderLogoKeyFn', 'deleteHeaderLogoFn']) {
      expect(
        surfaces.find(
          (item) => item.file === 'lib/server/functions/settings.ts' && item.surface === name
        ),
        name
      ).toBeUndefined()
    }
  })
})

describe('API key scope enforcement (owner permissions ∩ key scopes)', () => {
  it('keeps the CLI catalog aligned with the enforced scopes and permissions', () => {
    expect(cliAuthorityErrors(SRC_ROOT, surfaces, entryPoints)).toEqual([])
  })

  it('detects a weak scope, missing permissions and invented conditions in the CLI catalogue', () => {
    const errors = cliAuthorityErrors(SRC_ROOT, surfaces, entryPoints, {
      'PATCH /posts/{postId}': { scope: 'read:feedback', permission: 'post.view_private' },
      'POST /posts': { scope: 'write:feedback', permission: 'post.create plus post.unknown' },
      'POST /files': { scope: 'write:feedback + write:chat' },
      'GET /help-center/articles': {
        permission: 'post.view_private for drafts and restricted content',
      },
      'POST /settings/email/test': { permission: 'settings.manage' },
    })
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('PATCH /posts/{postId} expects scope write:feedback'),
        expect.stringContaining('PATCH /posts/{postId} expects permission'),
        expect.stringContaining('POST /posts expects permission'),
        expect.stringContaining('POST /posts lists unknown permission post.unknown'),
        expect.stringContaining('POST /files expects scope'),
        expect.stringContaining('GET /help-center/articles expects permission help_center.manage'),
        expect.stringContaining('POST /settings/email/test expects permission'),
      ])
    )
  })

  // The CLI describes these grants by area or purpose. Check the full set of
  // possible permissions independently of that short description.
  const areas = Object.values(SETTINGS_AREA_META).map((area) => area.permission)
  it.each([
    ['GET', 'index', areas],
    ['GET', '$area', areas],
    ['PATCH', '$area', areas],
    ['POST', 'receipts.$receiptId.undo', areas],
    ['GET', 'email/switches', EMAIL_SWITCH_READ_PERMISSIONS],
    ['PATCH', 'email/switches.$purposeId', EMAIL_SWITCH_READ_PERMISSIONS],
    ['POST', 'email/test', EMAIL_SWITCH_READ_PERMISSIONS],
  ] as const)('checks the registered permissions for %s settings/%s', (method, file, expected) => {
    const route = surfaces.find(
      (s) => s.file === 'routes/api/v1/settings/' + file + '.ts' && s.surface === method
    )
    expect(route?.authz.type).toBe('dynamic_permission')
    if (route?.authz.type === 'dynamic_permission')
      expect(new Set(route.authz.permissions)).toEqual(new Set(expected))
  })

  it('a read-only scoped key is denied every write tool a full key passes', () => {
    const writeTools = tools.filter((t) => t.scopes.every((s) => s.startsWith('write:')))
    expect(writeTools.length).toBeGreaterThan(0)
    for (const t of writeTools) {
      expect(evaluateMcpTool(byId('full_api_key'), t), t.name).toBe('allow')
      expect(evaluateMcpTool(byId('scoped_api_key'), t), t.name).toBe('deny')
    }
  })

  it('the scoped key still invokes read tools within its scopes', () => {
    const readTool = tools.find(
      (t) => t.scopes.includes('read:feedback') && !t.scopes.some((s) => s.startsWith('write:'))
    )!
    expect(readTool).toBeTruthy()
    expect(evaluateMcpTool(byId('scoped_api_key'), readTool)).toBe('allow')
  })

  it('the scoped key holds strictly fewer REST permissions than the full key', () => {
    const scoped = byId('scoped_api_key').permissions
    const full = byId('full_api_key').permissions
    expect(scoped.size).toBeGreaterThan(0)
    expect(scoped.size).toBeLessThan(full.size)
    for (const p of scoped) expect(full.has(p), p).toBe(true)
  })

  it('a read-only key is denied write-mapped REST permission gates the full key passes', () => {
    const tightened = surfaces.filter(
      (s) =>
        s.channel === 'api-route' &&
        evaluate(byId('full_api_key'), s) === 'allow' &&
        evaluate(byId('scoped_api_key'), s) === 'deny'
    )
    expect(tightened.length).toBeGreaterThan(0)
  })

  it('scoped reads admit a read-only key and refuse a key without the read scope', () => {
    const scopedReads = surfaces.filter((s) => s.authz.type === 'scoped_read')
    expect(scopedReads.length).toBeGreaterThan(0)
    const chatOnly = { ...byId('scoped_api_key'), restScopes: new Set(['read:chat']) }
    for (const s of scopedReads) {
      if (s.authz.type !== 'scoped_read') continue
      const expected = [s.authz.scope, ...(s.authz.alsoScopes ?? [])].some(isPersonalScope)
        ? 'deny'
        : 'allow'
      expect(evaluate(byId('scoped_api_key'), s), `${s.file}::${s.surface}`).toBe(expected)
      if (expected === 'deny') {
        const own = {
          ...byId('scoped_api_key'),
          restScopes: new Set([s.authz.scope, ...(s.authz.alsoScopes ?? [])]),
        }
        if (s.authz.alsoScopes?.length)
          expect(evaluate({ ...own, restScopes: new Set([s.authz.scope]) }, s)).toBe('deny')
        expect(evaluate(own, s)).toBe('allow')
        expect(evaluate(byId('full_api_key'), s)).toBe('deny')
      }
      expect(evaluate(chatOnly, s), `${s.file}::${s.surface}`).toBe(
        s.authz.scope === 'read:chat' && !s.authz.alsoScopes?.length ? 'allow' : 'deny'
      )
      const noReadScope = { ...byId('scoped_api_key'), restScopes: new Set<string>() }
      expect(evaluate(noReadScope, s)).toBe('deny')
    }
  })

  it('requires workflow scopes for editing and visibility permission for a preview', () => {
    const surface = (file: string, method: string) =>
      surfaces.find(
        (s) => s.surface === method && s.file === 'routes/api/v1/workflows/' + file + '.ts'
      )!
    const full = byId('full_api_key')
    const edit = surface('$workflowId', 'PATCH')
    expect(edit.authz).toEqual({
      type: 'permission',
      permission: 'workflow.manage',
      alsoScopes: ['write:settings'],
    })
    expect(evaluate(full, edit)).toBe('allow')
    expect(evaluate({ ...full, restScopes: new Set(['write:chat']) }, edit)).toBe('deny')
    const preview = surface('$workflowId.preview.$conversationId', 'GET')
    expect(preview.authz).toEqual({
      type: 'scoped_read',
      scope: 'read:chat',
      permissions: ['routing.manage'],
      also: ['conversation.view'],
    })
    const permissions = new Set(full.permissions)
    permissions.delete('conversation.view')
    expect(evaluate({ ...full, permissions }, preview)).toBe('deny')
  })
  it('requires every permission for a cross-domain write', () => {
    const conversion = surfaces.find(
      (s) =>
        s.surface === 'POST' && s.file === 'routes/api/v1/conversations/$conversationId.posts.ts'
    )!
    expect(conversion.authz).toEqual({
      type: 'permission',
      permission: 'post.create',
      also: ['post.set_author', 'conversation.reply', 'conversation.view'],
    })
    const full = byId('full_api_key')
    expect(evaluate(full, conversion)).toBe('allow')
    for (const without of [
      'post.create',
      'post.set_author',
      'conversation.reply',
      'conversation.view',
    ] as const) {
      const permissions = new Set(full.permissions)
      permissions.delete(without)
      expect(evaluate({ ...full, permissions }, conversion)).toBe('deny')
    }
  })

  it('requires both grants on a personal key for board access while keeping MCP isolated', () => {
    const edit = surfaces.find(
      (s) => s.surface === 'PUT' && s.file === 'routes/api/v1/boards/$boardId.access.ts'
    )!
    const legacy = byId('full_api_key')
    const optedIn = {
      ...legacy,
      permissions: resolveActorPermissions('admin'),
      restScopes: new Set(PERSONAL_KEY_SCOPES),
    }
    expect(evaluate(legacy, edit)).toBe('deny')
    expect(evaluate(optedIn, edit)).toBe('allow')
    expect(evaluate({ ...optedIn, permissions: new Set<PermissionKey>() }, edit)).toBe('deny')
    expect(optedIn.mcpScopes?.has('write:account')).toBe(false)
    expect(optedIn.mcpScopes?.has('write:access')).toBe(false)
    expect(optedIn.mcpScopes?.has('write:billing')).toBe(false)
  })

  it('a reaction requires write access before evaluating visibility of the comment', () => {
    const writes = surfaces.filter((s) => s.authz.type === 'scoped_write')
    expect(writes.length).toBeGreaterThan(0)
    for (const s of writes) {
      expect(evaluate(byId('scoped_api_key'), s)).toBe('deny')
      if (s.authz.type === 'scoped_write' && s.authz.scope === 'write:account') {
        expect(evaluate(byId('full_api_key'), s)).toBe('deny')
        expect(
          evaluate({ ...byId('full_api_key'), restScopes: new Set(['read:account']) }, s)
        ).toBe('deny')
        expect(
          evaluate({ ...byId('full_api_key'), restScopes: new Set(['write:account']) }, s)
        ).toBe('allow')
      } else expect(evaluate(byId('full_api_key'), s)).toBe('allow')
    }
  })

  it('requires an explicit export grant and every data permission on all ZIP routes', () => {
    const exports = surfaces.filter((s) => s.file.startsWith('routes/api/v1/exports/'))
    expect(exports).toHaveLength(4)
    for (const surface of exports) {
      const full = byId('full_api_key')
      const reader = { ...full, restScopes: new Set(['read:exports']) }
      expect(surface.authz.type).toBe('scoped_all')
      expect(evaluate(full, surface)).toBe('deny')
      expect(evaluate({ ...full, restScopes: new Set(['write:exports']) }, surface)).toBe('allow')
      expect(evaluate(reader, surface)).toBe(surface.surface === 'GET' ? 'allow' : 'deny')
      expect(evaluate({ ...reader, role: 'member' }, surface)).toBe('deny')
    }
  })

  it('reserves billing for explicit personal grants on every route', () => {
    const billing = surfaces.filter((s) => s.file.startsWith('routes/api/v1/billing/'))
    expect(billing).toHaveLength(12)
    for (const s of billing) {
      for (const key of ['scoped_api_key', 'full_api_key'])
        expect(evaluate(byId(key), s), s.file).toBe('deny')
    }
  })

  it('billing requires an explicit personal grant even for an owner', () => {
    const billing = surfaces.filter((s) => s.file.startsWith('routes/api/v1/billing/'))
    expect(billing).toHaveLength(12)
    const owner = byId('full_api_key')
    function billingKey(scope: ApiKeyScope) {
      const restScopes = new Set([scope])
      return {
        ...owner,
        restScopes,
        permissions: permissionsWithinScopes(resolveActorPermissions('admin'), restScopes),
      }
    }
    const reader = billingKey('read:billing')
    const writer = billingKey('write:billing')
    for (const route of billing) {
      expect(evaluate(owner, route), route.file).toBe('deny')
      expect(evaluate(reader, route), route.file).toBe(
        route.authz.type === 'scoped_read' ? 'allow' : 'deny'
      )
      expect(evaluate(writer, route), route.file).toBe('allow')
    }
  })

  it('a scoped read that lists permissions refuses a key whose creator holds none', () => {
    const gated = surfaces.filter(
      (s) => s.authz.type === 'scoped_read' && s.authz.permissions.length > 0
    )
    expect(gated.length).toBeGreaterThan(0)
    const portalRole = { ...byId('scoped_api_key'), role: 'user' as const }
    for (const s of gated) {
      expect(evaluate(portalRole, s), `${s.file}::${s.surface}`).toBe('deny')
    }
  })

  it('a status page scoped read lists exactly the permissions its route checks', () => {
    const statusReads = surfaces.filter(
      (s) => s.authz.type === 'scoped_read' && s.file.startsWith('routes/api/v1/status/')
    )
    expect(statusReads.length).toBeGreaterThan(0)
    for (const s of statusReads) {
      if (s.authz.type !== 'scoped_read') continue
      expect(s.authz.scope, `${s.file}::${s.surface}`).toBe('read:feedback')
      if (s.file.endsWith('summary.ts')) {
        expect(s.authz.permissions, `${s.file}::${s.surface}`).toEqual([])
      } else if (
        s.file.startsWith('routes/api/v1/status/subscribers/') ||
        s.file.endsWith('.uptime.ts') ||
        s.file.endsWith('groups/index.ts')
      ) {
        expect(s.authz.permissions, `${s.file}::${s.surface}`).toEqual(['status_page.manage'])
      } else if (
        s.file.endsWith('overview.ts') ||
        s.file.endsWith('templates/index.ts') ||
        s.file.endsWith('incidents/linkable.ts') ||
        s.file.endsWith('.conversations.ts')
      ) {
        expect(s.authz.permissions, `${s.file}::${s.surface}`).toEqual(['status_page.publish'])
      } else {
        expect([...s.authz.permissions].sort(), `${s.file}::${s.surface}`).toEqual(
          [...STATUS_PAGE_READ_PERMISSIONS].sort()
        )
      }
    }
  })

  it('only key identity, permissions and self-revocation operate on the calling grant alone', () => {
    const self = surfaces.filter((s) => s.authz.type === 'key_identity')
    expect(self.map((s) => `${s.file}::${s.surface}`).sort()).toEqual([
      'routes/api/v1/me.key.ts::DELETE',
      'routes/api/v1/me.permissions.ts::GET',
      'routes/api/v1/me.ts::GET',
    ])
    for (const id of ['scoped_api_key', 'full_api_key']) {
      for (const s of self) expect(evaluate(byId(id), s)).toBe('allow')
    }
  })

  it('no workspace data read is open to any valid key: each names a scope or a permission', () => {
    const publicReads = surfaces.filter(
      (s) => s.channel === 'api-route' && s.authz.type === 'public_data'
    )
    expect(publicReads.map((s) => `${s.file}::${s.surface}`)).toEqual([])
  })
})

describe('OAuth scope enforcement (same model as scoped keys)', () => {
  it('a read-only OAuth grant is denied write tools a full (legacy) key passes', () => {
    const contrast = tools.filter(
      (t) =>
        evaluateMcpTool(byId('full_api_key'), t) === 'allow' &&
        evaluateMcpTool(byId('oauth_client'), t) === 'deny'
    )
    expect(contrast.length).toBeGreaterThan(0)
  })

  it('the OAuth grant can invoke read tools within its scopes', () => {
    const readTool = tools.find(
      (t) => t.scopes.includes('read:feedback') && !t.scopes.some((s) => s.startsWith('write:'))
    )!
    expect(evaluateMcpTool(byId('oauth_client'), readTool)).toBe('allow')
  })
})

describe('inline secondary gates', () => {
  it.each([
    ['personal-api-keys', 'createMyApiKeyFn'],
    ['cli-login', 'previewCliLoginFn'],
    ['cli-login', 'approveCliLoginFn'],
  ])('keeps %s restricted to teammates at the dashboard boundary', (file, handler) => {
    const gates = surfaces.filter(
      (s) =>
        s.file === 'lib/server/functions/' + file + '.ts' &&
        s.surface === handler &&
        s.authz.type === 'role_gate'
    )
    expect(gates).toHaveLength(1)
    const gate = gates[0]!
    expect(evaluate(byId('admin'), gate)).toBe('allow')
    expect(evaluate(byId('member'), gate)).toBe('allow')
    expect(evaluate(byId('portal_user'), gate)).toBe('deny')
    expect(evaluate(byId('verified_widget'), gate)).toBe('deny')
    expect(evaluate(byId('full_api_key'), gate)).toBe('n/a')
  })

  const stream = surfaces.find((s) => s.channel === 'sse' && s.authz.type === 'role_gate')
  const onboarding = surfaces.find((s) => s.authz.type === 'role_gate' && s.authz.bar === 'admin')

  it('SSE inbox/presence scopes are team-only; visitors denied; keys never reach it', () => {
    expect(stream, 'expected an SSE role_gate surface from the inline scan').toBeTruthy()
    expect(evaluate(byId('admin'), stream!)).toBe('allow')
    expect(evaluate(byId('member'), stream!)).toBe('allow')
    expect(evaluate(byId('portal_user'), stream!)).toBe('deny')
    expect(evaluate(byId('verified_widget'), stream!)).toBe('deny')
    expect(evaluate(byId('full_api_key'), stream!)).toBe('n/a')
  })

  it('the onboarding admin-only gate denies members, not just visitors', () => {
    expect(onboarding, 'expected an admin-bar role_gate from the inline scan').toBeTruthy()
    expect(evaluate(byId('admin'), onboarding!)).toBe('allow')
    expect(evaluate(byId('member'), onboarding!)).toBe('deny')
    expect(evaluate(byId('portal_user'), onboarding!)).toBe('deny')
  })
})

describe('MCP scope universe', () => {
  it('every scope the tools reference is a known catalogue scope', () => {
    const scanned = new Set(tools.flatMap((t) => t.scopes))
    for (const s of scanned) expect(ALL_MCP_SCOPES as readonly string[]).toContain(s)
  })

  it('every MCP tool declares at least one scope', () => {
    // Guards the registerTool metadata extraction: if a tool's declarative
    // `scope` (or a branchy handler's requireScope) stops resolving, it scans
    // as scopeless and this fails rather than silently over-granting.
    const scopeless = tools.filter((t) => t.scopes.length === 0).map((t) => t.name)
    expect(scopeless, scopeless.join(', ')).toEqual([])
  })
})

describe('entry-point inventory', () => {
  it('enumerates both server functions and route handlers', () => {
    expect(entryPoints.length).toBeGreaterThan(400)
    expect(entryPoints.some((e) => e.kind === 'server-fn')).toBe(true)
    expect(entryPoints.some((e) => e.kind === 'route')).toBe(true)
  })

  it('the large majority of entry points carry a scanned gate', () => {
    const gated = entryPoints.filter((e) => e.gated).length
    expect(gated).toBeGreaterThan(entryPoints.length / 2)
    // Some are legitimately ungated (public reads, webhooks, pre-auth); the
    // MATRIX.md snapshot pins exactly which, so a new one is a reviewed diff.
    expect(entryPoints.some((e) => !e.gated)).toBe(true)
  })
})

describe('golden matrix document', () => {
  it('records that the custom domain permission decides where sessions can be carried', () => {
    const doc = renderMatrixDoc(surfaces, tools, entryPoints)
    const line = doc.split('\n').find((l) => l.startsWith('- **settings.custom_domain**'))
    expect(line).toMatch(/carried/)
    expect(line).toMatch(/portal-scope/)
  })

  it('matches the committed MATRIX.md snapshot', async () => {
    const doc = renderMatrixDoc(surfaces, tools, entryPoints)
    await expect(doc).toMatchFileSnapshot(join(__dirname, '../MATRIX.md'))
  })
})
