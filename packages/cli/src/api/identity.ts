import { failure, object, Problem, table, usage, type Options, type Result } from '../result'
import { interactive, question, readToken } from '../prompt'
import type { Spec } from '../registry'
import { Client, originOf, protocolError, tokenOf } from './client'
import {
  connect,
  nameOf,
  profileOf,
  Profiles,
  requireKeychain,
  requireProfilesOnly,
} from './profiles'
import { isId } from './types'

import {
  deployment,
  destinationLabel,
  diagnostics,
  hostLabel,
  workspaceName,
  type Identity,
} from './hosting'
import { browserKey, destination, discover } from './login'

export async function identity(client: Client, deadline?: number): Promise<Identity | null> {
  let value
  try {
    value = (await client.request('/me', { deadline })).data
  } catch (e) {
    // Older servers route /me to the HTML fallback. With Accept:
    // application/json it can return 406 instead of a browser's 404.
    if (e instanceof Problem && (e.status === 404 || e.status === 406)) return null
    throw e
  }
  if (
    !object(value) ||
    !isId(value.workspaceId, 'workspace') ||
    !isId(value.principalId, 'principal') ||
    !(value.scopePrincipalId === null || isId(value.scopePrincipalId, 'principal')) ||
    (value.keyKind !== 'personal' && value.keyKind !== 'workspace') ||
    !(
      value.scopes === null ||
      (Array.isArray(value.scopes) &&
        value.scopes.every((s) => typeof s === 'string' && /^(read|write):[a-z_]+$/.test(s)))
    ) ||
    !object(value.capabilities) ||
    Object.values(value.capabilities).some((flag) => typeof flag !== 'boolean')
  )
    throw protocolError()
  if (client.workspaceId && client.workspaceId !== value.workspaceId)
    throw new Problem(
      'wrong_workspace',
      'This origin now serves a different workspace. Log in again under a fresh profile.'
    )
  const name = workspaceName(value.workspaceName)
  const details = deployment(value.deployment)
  client.confirmation = destinationLabel(
    client.origin,
    name,
    value.workspaceId,
    details?.hosting,
    client.profile
  )
  return {
    ...(details ? { deployment: details } : {}),
    ...(name ? { workspaceName: name } : {}),
    workspaceId: value.workspaceId,
    principalId: value.principalId,
    scopePrincipalId: value.scopePrincipalId,
    keyKind: value.keyKind as Identity['keyKind'],
    scopes: value.scopes,
    capabilities: value.capabilities as Record<string, boolean>,
  }
}

export async function verified(client: Client, deadline?: number) {
  const me = await identity(client, deadline)
  if (!me)
    throw new Problem(
      'identity_unavailable',
      'This server cannot verify its workspace ID. A server with GET /me is required for named profiles and changes.'
    )
  return me
}

// Stored profiles are pinned to a workspace. Check once per command before
// sending filters or reading any resource. Explicit environment credentials
// also support older instances that do not implement /me.
export async function connectForRead(opts: Options, { drafts = false } = {}) {
  const client = await connect(opts)
  // Restricted REST keys get the public slice even for status=draft. An
  // empty result therefore says nothing about how many drafts exist.
  const me = client.profile ? await verified(client) : drafts ? await identity(client) : null
  if (drafts && !me?.capabilities.articleManage)
    throw new Problem(
      'draft_access_required',
      'Draft queries need verified Help Center management access.',
      1,
      {
        hint: 'Use a server with GET /me and a key with write:article and help_center.manage, or select --status published.',
      }
    )
  return client
}

async function check(client: Client, diagnose = false): Promise<Result> {
  const data = {
    ...client.destination,
    status: 'configured',
    identity: null as Identity | null,
    ...(diagnose
      ? { reachable: false, api: null as object | null, apiError: null as string | null }
      : {}),
  }
  let specProblem: Problem | undefined
  if (diagnose) {
    try {
      data.api = await client.publicSpec()
      data.reachable = true
    } catch (e) {
      specProblem = failure(e)
      data.apiError = specProblem.code
      data.reachable = specProblem.status !== undefined
    }
  }
  let problem: Problem | undefined
  try {
    data.identity = await identity(client)
    if (diagnose) data.reachable = true
    if (data.identity) data.status = 'verified'
  } catch (e) {
    problem = failure(e)
    if (diagnose && problem.status) data.reachable = true
    if (problem.status === 401) data.status = 'rejected'
    else if (problem.code === 'wrong_workspace') data.status = 'mismatch'
  }
  const me = data.identity
  const features = diagnose ? diagnostics(me) : undefined
  const human = [
    'Workspace   ' +
      (data.status === 'rejected'
        ? data.origin
        : destinationLabel(data.origin, me?.workspaceName, undefined, me?.deployment?.hosting)),
    'Credential  ' + (data.profile ?? 'environment') + ' · ' + data.status,
    ...(diagnose ? ['Public API  ' + (data.api ? 'available' : data.apiError)] : []),
    ...(me
      ? [
          'Workspace ID  ' + me.workspaceId,
          'Key kind    ' + me.keyKind,
          'Principal   ' + me.principalId,
          'Scopes      ' + (me.scopes?.join(', ') ?? 'legacy key, subject to actor permissions'),
          'Available   ' +
            (Object.entries(me.capabilities)
              .filter(([, granted]) => granted)
              .map(([name]) => name)
              .join(', ') || 'none'),
        ]
      : data.status === 'configured'
        ? [
            'Identity unavailable. Access is unverified.',
            'Use process credentials for compatible reads. Profiles and changes need GET /me.',
          ]
        : []),
    ...(features
      ? [
          'Compatibility  ' +
            (me?.deployment
              ? 'Workspace protocol ' + me.deployment.protocol
              : me
                ? 'Key login with verified identity'
                : problem
                  ? 'Identity check failed'
                  : 'Limited legacy reads'),
          ...features.map((x) => x.feature + ' · ' + x.state + ' · ' + x.reason),
        ]
      : []),
  ].join('\n')
  const error = problem ?? specProblem
  return {
    data: features ? { ...data, features } : data,
    meta: { verified: !!me },
    human,
    error: error?.toJSON(),
    exit: error?.exit,
  }
}

async function login(opts: Options): Promise<Result> {
  requireProfilesOnly()
  const selected = profileOf(opts)
  let name = nameOf(selected ?? 'default')
  const profiles = new Profiles()
  if (interactive(opts) && !opts.withToken && (opts.url === undefined || opts.browser)) {
    const state = await profiles.read()
    if (opts.url === undefined && state.profiles.length > 0) {
      const rows = state.profiles.map(({ name, origin, workspaceName, workspaceId, hosting }) => ({
        name,
        hosting: hostLabel(hosting),
        workspace: workspaceName ?? workspaceId,
        origin,
      }))
      process.stderr.write(
        'Saved profiles\n' +
          table(rows, ['name', 'hosting', 'workspace', 'origin']) +
          '\nUse auth switch NAME to reuse one.\n'
      )
    }
    while (state.profiles.some((p) => p.name === name)) {
      if (selected !== undefined)
        throw new Problem(
          'profile_exists',
          'This profile already exists. Use auth switch ' +
            name +
            ' or choose a different --profile.'
        )
      const input = await question(
        'Profile ' +
          name +
          ' already exists. Use auth switch ' +
          name +
          ' to reuse it.\nNew profile name (empty to cancel) > ',
        opts
      )
      if (!input) throw new Problem('cancelled', 'No login was requested.', 3)
      name = nameOf(input)
    }
    await requireKeychain()
  }
  const target = await destination(opts)
  const { origin } = target
  if (target.method === 'key' && interactive(opts) && !opts.withToken)
    process.stderr.write(
      'Workspace  ' +
        origin +
        '\nFor browser approval run auth login --url ' +
        origin +
        ' --browser.\n'
    )
  const grant = target.method === 'browser' ? await browserKey(target, opts) : undefined
  const key = grant?.key ?? tokenOf(await readToken(opts))
  try {
    const me = await verified(new Client({ origin, key, workspaceId: grant?.workspaceId }))
    const hosting = me.deployment?.hosting
    const expected = grant?.hosting ?? target.expected
    if (expected && hosting && hosting !== expected)
      throw new Problem(
        'hosting_mismatch',
        'The server identified a different hosting mode. Check the workspace URL.'
      )
    if (grant && (!hosting || me.keyKind !== 'personal' || !me.scopes?.length))
      throw new Problem(
        'invalid_response',
        'The workspace could not verify scoped personal access.'
      )
    const { workspaceId, workspaceName } = me
    await profiles.add(name, { origin, key, workspaceId, workspaceName, hosting })
    return {
      data: {
        profile: name,
        origin,
        workspaceId,
        workspaceName,
        hosting: hosting ?? 'unknown',
        status: 'verified',
      },
      human:
        'Saved ' +
        name +
        ' for ' +
        destinationLabel(origin, workspaceName, workspaceId, hosting) +
        '.' +
        (grant ? '\nApproved scopes  ' + me.scopes!.join(', ') : ''),
    }
  } catch (e) {
    if (!grant) throw e
    const error = failure(e)
    throw new Problem(error.code, error.message, error.exit, {
      retryable: false,
      hint: 'An approved key could not be saved or verified. Revoke it in this workspace’s personal API keys before starting again.',
    })
  }
}
async function doctor(opts: Options): Promise<Result> {
  if (opts.url === undefined) return check(await connect(opts), true)
  requireProfilesOnly()
  if (profileOf(opts) !== undefined)
    usage('Choose --url for a public check or a profile for an authenticated check.')
  const origin = originOf(opts.url)
  const api = await Client.specAt(origin)
  let reason: string | null = null
  const info = await discover(origin).catch((error) => {
    reason = failure(error).code
    return null
  })
  const compatible = info?.protocol === 1
  const browser = compatible && !!info?.deviceLogin
  return {
    data: {
      origin,
      reachable: true,
      api,
      status: 'unconfigured',
      identity: null,
      deployment: info,
      discoveryError: reason,
      browserLogin: browser,
    },
    meta: { verified: false },
    human: [
      hostLabel(info?.hosting) +
        ' · ' +
        origin +
        ' · public API available. No credentials checked.',
      compatible
        ? 'Workspace protocol 1.'
        : info
          ? 'Update the CLI for workspace protocol ' + info.protocol + '.'
          : 'Workspace capabilities unavailable. Check compatibility with a scoped key.',
      browser
        ? 'Browser approval supported. The workspace policy controls new keys.'
        : 'Use a key with auth login --url ' + origin + '.',
      ...(info?.hosting === 'cloud'
        ? [
            'Billing requires an eligible plan, permission and personal billing scopes. Operator setup is unavailable.',
          ]
        : info?.hosting === 'self-hosted'
          ? [
              'Cloud billing is unavailable. Operator setup needs an unclaimed server and its setup token.',
            ]
          : []),
      'Run doctor with a selected profile to check effective access.',
    ].join('\n'),
  }
}
// auth list is offline. Explain selection without reading or verifying a key.
function environmentHint(opts: Options): string {
  const { QUACKBACK_URL: url, QUACKBACK_API_KEY: key } = process.env
  if (url === undefined && key === undefined) return ''
  if (!url || !key)
    return 'Set both QUACKBACK_URL and QUACKBACK_API_KEY or unset both to use a profile.'
  if (profileOf(opts) !== undefined)
    return 'Remove --profile and unset QUACKBACK_PROFILE to use the environment credentials.'
  return 'The CLI uses QUACKBACK_URL and QUACKBACK_API_KEY. Run quackback auth status to verify the connection.'
}

export function authCommands(): Spec[] {
  return [
    {
      path: 'auth login',
      keywords: 'signin sign-in',
      effect: 'local-write',
      description:
        'Choose Cloud or self-hosted, verify access and save a named profile in the OS keychain',
      options: [
        ['--url <origin>', 'HTTPS workspace origin'],
        ['--with-token', 'Read one key from stdin'],
        ['--cloud', 'Select a Cloud workspace in the browser'],
        ['--new-workspace', 'Open Cloud workspace creation with --cloud'],
        ['--browser', 'Approve a scoped personal key in the selected workspace'],
        ['--manual', 'Print browser links without opening them'],
      ],
      example: 'quackback auth login --url https://feedback.example.com --profile work',
      run: (_, opts) => login(opts),
    },
    {
      path: 'auth status',
      keywords: 'whoami who which account using logged where signed check',
      effect: 'read',
      description: 'Verify the selected credential and show current workspace authority',
      example: 'quackback auth status --json',
      run: async (_, opts) => check(await connect(opts)),
    },
    {
      path: 'auth list',
      effect: 'offline',
      description: 'List saved profiles without retrieving credentials',
      example: 'quackback auth list',
      async run(_, opts) {
        const { profiles, active } = await new Profiles().read()
        const hint = environmentHint(opts)
        const data = profiles.map(({ name, origin, workspaceId, workspaceName, hosting }) => ({
          name,
          hosting: hosting ?? 'unknown',
          workspaceName: workspaceName ?? null,
          origin,
          workspaceId,
          active: name === active,
        }))
        return {
          data,
          human: data.length
            ? [
                table(data, [
                  'name',
                  'hosting',
                  'workspaceName',
                  'origin',
                  'workspaceId',
                  'active',
                ]),
                hint,
              ]
                .filter(Boolean)
                .join('\n')
            : 'No saved profiles. ' + (hint || 'Run quackback auth login to sign in.'),
        }
      },
    },
    {
      path: 'auth switch',
      keywords: 'change workspace account profiles',
      effect: 'local-write',
      args: '<name>',
      description: 'Choose the default profile on this machine',
      example: 'quackback auth switch work',
      async run([name], opts) {
        requireProfilesOnly()
        if (opts.profile) usage('Choose a profile using the positional name only.')
        const p = await new Profiles().select(name!)
        return {
          data: { profile: p.name, origin: p.origin },
          human: `Active profile: ${p.name} · ${destinationLabel(p.origin, p.workspaceName, p.workspaceId, p.hosting)}`,
        }
      },
    },
    {
      path: 'auth logout',
      keywords: 'signout sign-out',
      effect: 'local-write',
      description: 'Remove a local credential and profile. The workspace key remains active',
      example: 'quackback auth logout --profile work',
      async run(_, opts) {
        requireProfilesOnly()
        const p = await new Profiles().forget(profileOf(opts))
        return {
          data: { profile: p.name, origin: p.origin, revoked: false },
          human: `Removed ${p.name} locally. The server key remains active.`,
        }
      },
    },
    {
      path: 'doctor',
      keywords: 'server health compatibility diagnose',
      effect: 'read',
      description: 'Check API connectivity and verify the selected credential separately',
      options: [['--url <origin>', 'Check only the public API at this origin']],
      example: 'quackback doctor --json',
      run: (_, opts) => doctor(opts),
    },
  ]
}
