import { project, select } from './read'
import { filters, searchOption, type Spec } from '../registry'
import { labelled, object, table, usage, type Options } from '../result'
import { deploymentRestriction } from './hosting'
import { protocolError } from './client'
import { target } from './plans'
import { catalog } from './catalog'
import sharedScopes from './shared-scopes.json'
import { isArea, settingsPermissions, settingsWriteScopes } from './settings-areas'

type Check = { requirement: string; held: boolean }
const simpleScope = /^(?:read|write):[a-z_]+$/
const simplePermission = /^[a-z_]+(?:\.[a-z_]+)+$/
const shared = new Set(sharedScopes)
const note =
  'These checks cover the role and key. Specific fields, records, plan limits and enabled features still matter.'

// Only evaluate the exact, declarative forms in the reviewed catalogue. Free
// text denotes a conditional policy. Never convert unknown requirements to a pass.
function evaluate(expression: string | undefined, kind: RegExp, has: (s: string) => boolean) {
  const checks: Check[] = []
  let conditional = false,
    missing = false
  if (expression)
    for (const term of expression.split(' + ')) {
      const choices = term.split(' | ')
      if (choices.some((choice) => !kind.test(choice))) {
        conditional = true
        continue
      }
      const held = choices.some(has)
      if (!held) missing = true
      checks.push({ requirement: term, held })
    }
  return { checks, conditional, missing }
}

function requirements(spec: Spec, context?: string) {
  const ep = spec.operation
    ? catalog.get(spec.operation as Parameters<typeof catalog.get>[0])
    : undefined
  const command = spec.path
  if (['settings get', 'settings plan', 'settings apply', 'settings undo'].includes(command)) {
    const read = command === 'settings get'
    if (context === undefined)
      return {
        scope: read ? 'read:settings' : 'write:settings + area-specific scopes',
        permission: 'Varies by settings area. Add an area name to access explain.',
      }
    if (!isArea(context))
      usage('Choose a settings area from ' + Object.keys(settingsPermissions).join(', ') + '.')
    return {
      scope: read ? 'read:settings' : settingsWriteScopes(context).join(' + '),
      permission: settingsPermissions[context],
    }
  }
  if (context !== undefined) {
    if (!['import plan', 'import apply', 'import status', 'import verify'].includes(command))
      usage('Only settings and import commands take a context.')
    if (context === 'posts')
      return {
        scope: 'write:settings + write:feedback',
        permission:
          'settings.manage + post.view_private + post.create + post.set_author plus post.approve for public posts, post.set_status for statuses, post.set_tags for tags and post.vote_on_behalf for votes',
      }
    if (context === 'articles' || context === 'website')
      return {
        scope: 'write:settings + write:article',
        permission: 'settings.manage + help_center.manage',
      }
    usage('Choose posts, articles or website as the import context.')
  }
  return {
    scope: spec.scope ?? ep?.scope ?? undefined,
    permission: spec.permission ?? ep?.permission ?? undefined,
  }
}

async function grantsFor(opts: Options) {
  const { client, me } = await target(opts)
  const { data: grants } = await client.request('/me/permissions')
  if (!Array.isArray(grants) || !grants.length) throw protocolError()
  const held = new Set<string>(),
    allowed = new Set<string>(),
    known = new Set<string>()
  for (const r of grants) {
    if (
      !object(r) ||
      typeof r.permission !== 'string' ||
      typeof r.permissionHeld !== 'boolean' ||
      typeof r.scopeHeld !== 'boolean' ||
      r.allowed !== (r.permissionHeld && r.scopeHeld) ||
      known.has(r.permission)
    )
      throw protocolError()
    known.add(r.permission)
    if (r.permissionHeld) held.add(r.permission)
    if (r.allowed) allowed.add(r.permission)
  }
  const isPersonal = me.keyKind === 'personal' && !!me.scopePrincipalId
  function has(scope: string) {
    if (!shared.has(scope) && (!isPersonal || me.scopes === null)) return false
    return (
      me.scopes === null ||
      me.scopes.includes(scope) ||
      me.scopes.includes(scope.replace(/^read:/, 'write:'))
    )
  }
  function assess(command: string, { scope, permission: raw }: ReturnType<typeof requirements>) {
    const permission = raw?.replace(' (personal key only)', '')
    const scopes = evaluate(scope, simpleScope, has)
    const [baseline, extra] = permission?.split(' plus ') ?? []
    const permissions = evaluate(baseline, simplePermission, (p) => held.has(p))
    if (extra) permissions.conditional = true
    // File uploads require a matching pair of scope AND permission.
    const crossGrantMissing =
      command === 'files upload' && !permission?.split(' | ').some((p) => allowed.has(p))
    const unavailable = deploymentRestriction(
      command,
      me.deployment,
      me.capabilities.billingManage === true
    )
    const denied = unavailable || scopes.missing || permissions.missing || crossGrantMissing
    const conditional =
      scopes.conditional ||
      permissions.conditional ||
      (!raw && !scope && !/^(auth|access) /.test(command))
    const status = denied ? 'denied' : conditional ? 'conditional' : 'eligible'
    const report = {
      command,
      status,
      keyKind: me.keyKind,
      workspaceId: me.workspaceId,
      scope: scope ?? null,
      permission: raw ?? null,
      scopes: scopes.checks,
      permissions: permissions.checks,
      matchingGrantRequired: crossGrantMissing,
      ...(unavailable ? { restriction: unavailable } : {}),
      note: unavailable ?? note,
    }
    return { report, scopes, permissions }
  }
  return {
    assess,
    profileFlag: client.profileFlag,
    meta: { ...client.destination, keyKind: me.keyKind },
  }
}

const supportsCheck = (spec: Spec) =>
  spec.effect !== 'offline' &&
  spec.effect !== 'local-write' &&
  // Connection checks have no group and action to explain.
  spec.path !== 'doctor' &&
  spec.path !== 'version' &&
  !spec.path.startsWith('api ') &&
  spec.path !== 'workspace setup'

export function explainAccess(specs: Spec[]): Spec {
  return {
    path: 'access explain',
    args: '<group> <action> [context]',
    effect: 'read',
    description:
      'Check a command without executing it. Add a settings area or an import type (posts, articles or website) for a more precise check.',
    example: 'quackback access explain billing upgrade',
    keywords: 'rbac permissions capabilities grant diagnose denied',
    async run([group, action, context], opts) {
      const command = group + ' ' + action
      const spec = specs.find((s) => s.path === command)
      if (!spec) usage('Unknown command. Use quackback help to find a command.')
      if (group === 'api') usage('Specify the resource command shown by quackback api list.')
      if (command === 'workspace setup') usage('First-run setup needs the installation token.')
      if (!supportsCheck(spec)) usage('This command does not require workspace authorization.')
      const needed = requirements(spec, context)
      const { assess, meta } = await grantsFor(opts)
      const { report, scopes, permissions } = assess(command, needed)
      const checks = [...scopes.checks, ...permissions.checks].map(
        (c) => (c.held ? '  Yes  ' : '  No   ') + c.requirement
      )
      const human = [
        command + (context ? ' ' + context : '') + ' · ' + report.status,
        ...checks,
        ...(scopes.conditional ? [report.scope] : []),
        ...(permissions.conditional ? [report.permission] : []),
        report.note,
      ].join('\n')
      const hint = [
        report.restriction,
        scopes.missing ? 'Select a key with the listed scope grants.' : '',
        permissions.missing
          ? 'Check the current role and the permissions granted when the key was issued. If an upgrade introduced a new permission, review it before issuing a new key.'
          : '',
        report.matchingGrantRequired
          ? 'A single permission must be paired with its own scope.'
          : '',
      ]
        .filter(Boolean)
        .join(' ')
      return {
        data: { ...report, ...(context ? { context } : {}) },
        human,
        meta,
        ...(report.status === 'denied'
          ? {
              exit: 3,
              error: {
                code: 'access_denied',
                message: report.restriction
                  ? 'This workspace does not offer ' + command + '.'
                  : 'The role and key do not grant ' + command + '.',
                hint,
              },
            }
          : {}),
      }
    },
  }
}

/** One identity read plus one permission read, independent of catalog size. */
export function accessibleCommands(specs: Spec[]): Spec {
  const fields = ['command', 'status', 'effect', 'scope', 'permission', 'missing', 'restriction']
  return {
    path: 'access commands',
    effect: 'read',
    description: 'List workspace commands by your current key and role, without running them',
    keywords: 'rbac permissions capabilities grants eligible denied available what key',
    options: [
      ...filters,
      searchOption,
      ['--status <status>', 'Filter by eligible, conditional or denied'],
    ],
    example: 'quackback access commands --status eligible --search tickets',
    fields,
    async run(_, opts) {
      if (opts.status !== undefined && !['eligible', 'conditional', 'denied'].includes(opts.status))
        usage('Choose eligible, conditional or denied.')
      const terms = opts.search?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? []
      const selected = opts.fields === undefined ? undefined : select(fields, opts.fields)
      const { assess, meta, profileFlag } = await grantsFor(opts)
      const data = specs
        .filter(supportsCheck)
        .flatMap((spec) => {
          const { report } = assess(spec.path, requirements(spec))
          const { command, status, scope, permission } = report
          if (opts.status && opts.status !== status) return []
          const words = [command, spec.description, scope, permission].join(' ').toLowerCase()
          if (!terms.every((t) => words.includes(t))) return []
          const missing = [...report.scopes, ...report.permissions]
            .filter((c) => !c.held)
            .map((c) => c.requirement)
          if (report.matchingGrantRequired) missing.push('A matching scope and permission pair')
          // A plan or hosting restriction cannot be fixed by changing a key.
          // Keep it separate from the existing permission and scope requirements.
          return [
            {
              command,
              status,
              effect: spec.effect,
              scope,
              permission,
              missing,
              restriction: report.restriction ?? null,
            },
          ]
        })
        .sort((a, b) => a.command.localeCompare(b.command, 'en'))
      // A table can cut off the exact grant or the end of a plan restriction.
      // Keep explicit column choices and the full JSON rows unchanged.
      const showReasons = opts.status === 'denied' && !selected && data.length > 0
      const summary = showReasons
        ? data
            .map(({ command, effect, restriction, missing }) =>
              [
                command + ' · ' + effect + ' · denied',
                ...(restriction ? [labelled('', restriction, 2)] : []),
                ...(missing.length ? [labelled('  Missing', missing.join(', '), 11)] : []),
              ].join('\n')
            )
            .join('\n\n')
        : table(data, selected ?? ['command', 'effect', 'status'])
      return {
        data: selected ? data.map((row) => project(row, selected)) : data,
        meta: { ...meta, note },
        human: [
          ...(showReasons && data.length >= 10
            ? [labelled('', data.length + ' denied commands. Use --search to narrow the list.'), '']
            : []),
          summary,
          labelled('', note),
          `Set GROUP and ACTION to a command from the list. Run quackback access explain "$GROUP" "$ACTION"${profileFlag} for details.`,
        ].join('\n'),
      }
    },
  }
}
