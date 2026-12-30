import { failure, object, Problem, table, usage, type Options, type Result } from '../result'
import { hasEnvironmentKeyOrUrl, profileArgument, profileOf } from '../selection'
import { interactive, question, readToken } from '../prompt'
import type { Spec } from '../registry'
import { Client, originOf, protocolError, tokenOf } from './client'
import { connect, fileWarning, nameOf, Profiles, requireProfilesOnly } from './profiles'
import type { Profile } from './profiles'
import pkg from '../../package.json'
import { apiInfo, checkVersion } from './compatibility'
import { isId } from './types'
import { readAssetLimits } from './asset-uploads'

import {
  deployment,
  destinationLabel,
  diagnostics,
  hostLabel,
  knownScope,
  readCapabilities,
  workspaceName,
  type Identity,
} from './hosting'
import { browserKey, destination, discover } from './login'

export async function identity(client: Client, deadline?: number): Promise<Identity> {
  const value = (await client.request('/me', { deadline })).data
  if (
    !object(value) ||
    !isId(value.workspaceId, 'workspace') ||
    !isId(value.principalId, 'principal') ||
    !(value.scopePrincipalId === null || isId(value.scopePrincipalId, 'principal')) ||
    (value.keyKind !== 'personal' && value.keyKind !== 'workspace')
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
    client.profileArgument
  )
  return {
    ...(details ? { deployment: details } : {}),
    ...(name ? { workspaceName: name } : {}),
    workspaceId: value.workspaceId,
    assetUploadLimits: readAssetLimits(value.assetUploadLimits),
    principalId: value.principalId,
    scopePrincipalId: value.scopePrincipalId,
    keyKind: value.keyKind,
    api: apiInfo(value.api),
    scopes:
      value.scopes === null
        ? null
        : Array.isArray(value.scopes)
          ? [...new Set(value.scopes.filter(knownScope))]
          : [],
    capabilities: readCapabilities(value.capabilities),
  }
}

export async function verified(client: Client, deadline?: number) {
  try {
    const me = await identity(client, deadline)
    checkVersion(me.api)
    return me
  } catch (e) {
    if (e instanceof Problem && (e.code === 'not_found' || e.code === 'unsupported_response'))
      throw new Problem(
        'identity_unavailable',
        'This server cannot verify its workspace ID. Profiles and changes need GET /me.',
        1,
        e.details
      )
    throw e
  }
}

// Stored profiles are pinned to a workspace. Check once per command before
// sending filters or reading any resource. Explicit environment credentials
// also support older instances that do not implement /me.
export async function connectForRead(opts: Options, { drafts = false } = {}) {
  const client = await connect(opts)
  // Restricted REST keys get the public slice even for status=draft. An
  // empty result therefore says nothing about how many drafts exist.
  const me = client.profile || drafts ? await verified(client) : null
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

async function check(
  client: Client,
  mode: 'status' | 'doctor' | 'version' = 'status'
): Promise<Result> {
  const diagnose = mode === 'doctor'
  const data = {
    ...client.destination,
    store: client.store ?? 'environment',
    ...(mode !== 'status' ? { version: pkg.version } : {}),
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
    data.status = 'verified'
    checkVersion(data.identity.api)
  } catch (e) {
    problem = failure(e)
    if (diagnose && problem.status) data.reachable = true
    if (problem.status === 401) data.status = 'rejected'
    else if (['wrong_workspace', 'cli_too_old', 'server_too_old'].includes(problem.code))
      data.status = 'mismatch'
  }
  const me = data.identity
  const features = diagnose ? diagnostics(me) : undefined
  const versionLines = [
    'CLI version  ' + pkg.version,
    'App version  ' + (me?.api?.appVersion ?? 'unknown'),
    'API revision  ' + (me?.api?.revision ?? 'unknown'),
    'Minimum CLI  ' + (me?.api?.minCliVersion ?? 'unknown'),
  ]
  const human = [
    ...(diagnose ? versionLines : []),
    'Workspace   ' +
      (data.status === 'rejected'
        ? data.origin
        : destinationLabel(data.origin, me?.workspaceName, undefined, me?.deployment?.hosting)),
    'Credential  ' + (data.profile ?? 'environment') + ' · ' + data.status,
    ...(client.store ? ['Store       ' + client.store] : []),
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
            (me?.deployment?.protocol
              ? 'Workspace protocol ' + me.deployment.protocol
              : me
                ? 'Key login with verified identity'
                : 'Identity check failed'),
          ...features.map((x) => x.feature + ' · ' + x.state + ' · ' + x.reason),
        ]
      : []),
  ].join('\n')
  const error = problem ?? specProblem
  return {
    data: features ? { ...data, features } : data,
    meta: { verified: !!me },
    human: mode === 'version' ? versionLines.join('\n') : human,
    error: error?.toJSON(),
    exit: error?.exit,
  }
}

async function login(opts: Options): Promise<Result> {
  requireProfilesOnly()
  if (opts.default && opts.replace)
    usage('Omit --default with --replace. Use auth switch to change the default.')
  if (opts.replace && (!opts.profile || !opts.url))
    usage(
      'Use --replace with --profile NAME and --url ORIGIN. Run quackback auth list to check both.'
    )
  const selected = profileOf(opts)
  let name = nameOf(selected ?? 'default')
  const profiles = new Profiles()
  // Validate explicit targets and script flags first. The interactive chooser
  // can open a browser, so defer that path until we know we can save a key.
  const prompt = interactive(opts) && !opts.withToken
  const direct = !prompt || opts.url !== undefined ? await destination(opts) : undefined
  const previous = opts.replace ? await profiles.forReplacement(name, direct!.origin) : undefined
  const store = opts.store ?? previous?.store ?? 'keyring'
  if (store !== 'file' && store !== 'keyring') usage('Choose --store keyring or --store file.')
  const canLogin = prompt || (opts.withToken && !process.stdin.isTTY)
  if (!previous && canLogin) {
    const state = await profiles.read()
    if (prompt && opts.url === undefined && state.profiles.length > 0) {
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
      if (!prompt || selected !== undefined)
        throw new Problem(
          'profile_exists',
          'This profile already exists. Use auth switch ' +
            name +
            ' or choose a different --profile. To change its key, use --replace with --profile and --url.'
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
  }
  if (previous || canLogin) await profiles.checkStore(store)
  const target = direct ?? (await destination(opts))
  const { origin } = target
  if (previous && interactive(opts) && !opts.withToken)
    process.stderr.write(
      'Replace the key for profile ' +
        name +
        ' on ' +
        destinationLabel(origin, previous.workspaceName, previous.workspaceId, previous.hosting) +
        '. The saved default will stay the same.\n'
    )
  if (target.method === 'key' && interactive(opts) && !opts.withToken)
    process.stderr.write(
      'Workspace  ' +
        origin +
        '\nFor browser approval run auth login --url ' +
        origin +
        (previous ? ' --replace --profile ' + name : '') +
        ' --browser\n'
    )
  const grant =
    target.method === 'browser'
      ? await browserKey({ ...target, expected: previous?.hosting ?? target.expected }, opts)
      : undefined
  const key = grant?.key ?? tokenOf(await readToken(opts))
  try {
    const me = await verified(
      new Client({ origin, key, workspaceId: grant?.workspaceId ?? previous?.workspaceId })
    )
    const hosting = me.deployment?.hosting
    const expected = grant?.hosting ?? previous?.hosting ?? target.expected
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
    const saved = await profiles.saveLogin(
      name,
      {
        origin,
        key,
        workspaceId,
        workspaceName,
        hosting,
        store,
        issued: grant ? 'browser' : undefined,
      },
      previous,
      opts.default
    )
    const selection = profileSelection(saved.names, saved.active)
    const warning =
      [
        store === 'file' && fileWarning,
        saved.cleanupFailed &&
          'The new key is saved. Could not remove the old local key. Check the new key before revoking the old one in Quackback.',
      ]
        .filter(Boolean)
        .join(' ') || undefined
    const savedHosting = !hosting && saved.display.hosting
    const hint =
      saved.active === name
        ? 'To change the default, run quackback auth switch <name>.'
        : 'To make this profile the default, run quackback auth switch ' +
          profileArgument(name, key)
    const meta = {
      ...selection,
      warning,
      ...(previous ? { replaced: true } : { hint }),
      ...(savedHosting && { hostingSource: 'saved' }),
    }
    return {
      data: {
        profile: name,
        store,
        origin,
        workspaceId,
        workspaceName: saved.display.workspaceName,
        hosting: saved.display.hosting ?? 'unknown',
        status: 'verified',
      },
      meta,
      human:
        (previous
          ? 'Replaced the key for profile '
          : saved.active === name
            ? 'Saved default profile '
            : 'Saved profile ') +
        name +
        ' for ' +
        destinationLabel(origin, saved.display.workspaceName, workspaceId, saved.display.hosting) +
        '.' +
        '\nStore  ' +
        store +
        (savedHosting ? '\nThe server omitted the hosting mode. Showing the saved value.' : '') +
        (saved.active && (previous || saved.active !== name)
          ? '\nSaved default  ' + saved.active
          : '') +
        (previous ? '' : '\n' + hint) +
        (previous ? '\nCheck access with quackback auth status --profile ' + name : '') +
        (warning ? '\n' + warning : '') +
        (grant ? '\nApproved scopes  ' + me.scopes!.join(', ') : '') +
        (meta.note ? '\n' + meta.note : ''),
    }
  } catch (e) {
    if (!grant) throw e
    const error = failure(e)
    throw new Problem(error.code, error.message, error.exit, {
      ...error.details,
      retryable: false,
      hint:
        (error.details.hint ? error.details.hint + ' ' : '') +
        'An approved key could not be saved or verified. Revoke it in this workspace’s personal API keys before starting again.',
    })
  }
}
async function doctor(opts: Options): Promise<Result> {
  if (opts.url === undefined) return check(await connect(opts), 'doctor')
  requireProfilesOnly(
    'Omit --url to check the environment credentials, or unset QUACKBACK_URL and QUACKBACK_API_KEY for a public check.'
  )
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
const firstLogin =
  process.platform === 'linux'
    ? 'Run quackback auth login --profile <name> to sign in.'
    : process.platform === 'win32'
      ? 'Set QUACKBACK_URL and QUACKBACK_API_KEY together to connect without a saved profile.'
      : 'Use quackback auth login --store file or set QUACKBACK_URL and QUACKBACK_API_KEY together.'

// Describe the same precedence as connect() without reading a key. Never
// interpolate an unknown flag or environment value in the output.
function profileSelection(names: string[], savedDefault: string | null, flag?: string) {
  const { QUACKBACK_URL: url, QUACKBACK_API_KEY: key } = process.env
  const selected = profileOf({ profile: flag })
  if (hasEnvironmentKeyOrUrl()) {
    const note =
      !url || !key
        ? 'Set both QUACKBACK_URL and QUACKBACK_API_KEY or unset both to use a profile.'
        : selected !== undefined
          ? 'Remove --profile and unset QUACKBACK_PROFILE to use the environment credentials.'
          : 'The CLI uses QUACKBACK_URL and QUACKBACK_API_KEY. Run quackback auth status to verify the connection.'
    return {
      savedDefault,
      effectiveProfile: null,
      selectionSource: url && key && selected === undefined ? 'environment' : 'conflict',
      note,
    }
  }
  if (selected === undefined)
    return {
      savedDefault,
      effectiveProfile: savedDefault,
      selectionSource: savedDefault ? 'default' : 'none',
      note:
        savedDefault || !names.length
          ? undefined
          : 'No default profile. Run quackback auth switch <name>.',
    }
  const selectionSource = flag !== undefined ? '--profile' : 'QUACKBACK_PROFILE'
  const effectiveProfile = names.includes(selected) ? selected : null
  const note = effectiveProfile
    ? selectionSource + ' selects ' + effectiveProfile + '.'
    : selectionSource +
      ' does not match a saved profile. ' +
      (names.length
        ? 'Use --profile with a saved name.'
        : (flag === undefined ? 'Unset QUACKBACK_PROFILE. ' : '') + firstLogin)
  return {
    savedDefault,
    effectiveProfile,
    selectionSource,
    note:
      note +
      (flag === undefined && savedDefault && effectiveProfile !== savedDefault
        ? ' Run unset QUACKBACK_PROFILE to use the saved default.'
        : ''),
  }
}

// secret-tool gives the same answer for a locked and a missing item.
function keyringHelp(error: unknown, name: string) {
  const { code, message, exit, details } = failure(error)
  if (code !== 'keychain_unavailable') return new Problem(code, message, exit, details)
  return new Problem(code, message, exit, {
    hint: `Unlock the keyring and try again. If the saved key is gone, run quackback auth logout --local-only --profile ${name} and remove the key in workspace settings.`,
  })
}

async function logoutProfile(profiles: Profiles, profile: Profile, opts: Options) {
  const { name, origin } = profile
  let revoked = false
  let message = 'The key still works until you remove it in workspace settings.'
  if (!opts.localOnly && (opts.revoke || profile.issued === 'browser')) {
    const client = await profiles.clientFor(profile).catch((error) => {
      throw keyringHelp(error, name)
    })
    try {
      await verified(client)
      const { data } = await client.request('/me/key', { method: 'DELETE' })
      if (!object(data) || data.revoked !== true) throw protocolError()
      revoked = true
      message = 'Revoked the server key.'
    } catch (error) {
      const { code, status } = failure(error)
      if (code === 'wrong_workspace') {
        throw new Problem(code, 'The workspace changed. Kept the local key.', 1, {
          hint: 'Use --local-only to remove the profile without revoking the key.',
        })
      } else if (status === 401) {
        message =
          'The server rejected this key, so revocation could not be confirmed. Check personal API keys in workspace settings.'
      } else if (status === 404 || status === 405 || status === 406) {
        message = 'This server does not support logout. ' + message
      } else {
        throw new Problem(
          'logout_unconfirmed',
          'Could not confirm revocation. Kept the local key.',
          1,
          {
            hint:
              'Retry quackback auth logout' +
              client.profileFlag +
              (opts.revoke ? ' --revoke' : '') +
              ' or use --local-only and remove the key in workspace settings.',
          }
        )
      }
    }
  } else if (!opts.localOnly) {
    message += ' To revoke a supplied key at logout, use --revoke.'
  }
  try {
    const { cleanupFailed } = await profiles.forget(name, profile, opts.localOnly)
    if (cleanupFailed) message += ' The key may still be in the keyring.'
  } catch (error) {
    const problem = keyringHelp(error, name)
    throw new Problem(
      problem.code,
      message + ' Local cleanup failed. ' + problem.message,
      problem.exit,
      problem.details
    )
  }
  return { profile: name, origin, revoked, removed: true, message }
}

async function logout(opts: Options): Promise<Result> {
  requireProfilesOnly(
    'Logout only affects saved profiles. Unset QUACKBACK_URL and QUACKBACK_API_KEY first.'
  )
  if (opts.revoke && opts.localOnly) usage('Choose either --revoke or --local-only.')
  const profiles = new Profiles()
  const name = profileOf(opts)
  if (opts.all && name !== undefined) usage('Use --all without --profile or QUACKBACK_PROFILE.')
  const saved = (await profiles.read()).profiles
  // The default is often not the profile that was just added.
  if (!opts.all && name === undefined && saved.length > 1)
    throw new Problem('workspace_required', 'Choose which profile to log out.', 3, {
      hint: 'Add --profile <name> or --all. Run quackback auth list to see the names.',
    })
  const selected = opts.all ? saved : [await profiles.selected(name)]
  const results = []
  const lines = []
  let failed = false
  for (const profile of selected) {
    try {
      const result = await logoutProfile(profiles, profile, opts)
      results.push(result)
      lines.push('Removed ' + profile.name + ' locally. ' + result.message)
    } catch (error) {
      if (!opts.all) throw error
      failed = true
      const detail = failure(error).toJSON()
      results.push({ profile: profile.name, origin: profile.origin, removed: false, error: detail })
      lines.push([profile.name, detail.message, detail.hint].filter(Boolean).join(' '))
    }
  }
  return {
    data: opts.all ? results : results[0],
    human: lines.join('\n') || 'No saved profiles.',
    error: failed
      ? { code: 'logout_incomplete', message: 'Some profiles could not be removed.' }
      : undefined,
  }
}

export function authCommands(): Spec[] {
  return [
    {
      path: 'auth login',
      keywords: 'signin sign-in',
      effect: 'local-write',
      description: 'Verify Cloud or self-hosted access and save a profile',
      options: [
        ['--url <origin>', 'HTTPS workspace origin'],
        ['--default', 'Make the new profile the default. Otherwise keep the current default'],
        ['--replace', 'Replace the key for --profile at the same --url and keep the saved default'],
        ['--store <store>', 'Use the OS keyring (default) or --store file. ' + fileWarning],
        ['--device <name>', 'Browser login device name (short hostname by default, empty to omit)'],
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
      description: 'List saved profiles without showing keys',
      example: 'quackback auth list',
      async run(_, opts) {
        const { profiles, active } = await new Profiles().read()
        const meta = profileSelection(
          profiles.map((p) => p.name),
          active,
          opts.profile
        )
        const data = profiles.map(
          ({ name, origin, workspaceId, workspaceName, hosting, store }) => ({
            name,
            store,
            hosting: hosting ?? 'unknown',
            workspaceName: workspaceName ?? null,
            origin,
            workspaceId,
            active: name === active,
          })
        )
        return {
          data,
          meta,
          human: data.length
            ? [
                table(
                  data.map(({ active, ...p }) => ({ ...p, default: active })),
                  ['name', 'store', 'hosting', 'workspaceName', 'origin', 'workspaceId', 'default']
                ),
                meta.note,
              ]
                .filter(Boolean)
                .join('\n')
            : 'No saved profiles. ' + (meta.note || firstLogin),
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
        const { profile: p, names } = await new Profiles().select(name!)
        const meta = profileSelection(names, p.name)
        return {
          data: { profile: p.name, origin: p.origin },
          meta,
          human: [
            `Saved default profile ${p.name} · ${destinationLabel(p.origin, p.workspaceName, p.workspaceId, p.hosting)}`,
            meta.note,
          ]
            .filter(Boolean)
            .join('\n'),
        }
      },
    },
    {
      path: 'auth logout',
      keywords: 'signout sign-out',
      effect: 'write',
      description:
        'Remove the profile and revoke keys created by browser sign-in. Supplied keys still work.',
      options: [
        ['--revoke', 'Also revoke supplied keys on the server, including copies used elsewhere'],
        ['--local-only', 'Remove local access without revoking the server key'],
        ['--all', 'Log out of every saved profile'],
      ],
      example: 'quackback auth logout --profile work',
      run: (_, opts) => logout(opts),
    },
    {
      path: 'version',
      effect: 'read',
      description: 'Show CLI and selected workspace versions',
      example: 'quackback version',
      async run(_, opts) {
        try {
          return await check(await connect(opts), 'version')
        } catch (e) {
          if (
            e instanceof Problem &&
            e.code === 'credentials_required' &&
            profileOf(opts) === undefined
          )
            return { data: { version: pkg.version }, human: pkg.version }
          throw e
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
