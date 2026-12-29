import { lstat, open, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { outOption, type Spec } from '../registry'
import { object, Problem, sanitize, usage, type Options, type Result } from '../result'
import { confirm, readToken } from '../prompt'
import { Client, originOf, uncertain } from './client'
import { isId } from './types'
import { previewNotice } from './preview'
import { checkOperatorHost } from './login'

function name(field: string, raw?: string) {
  const value = raw?.trim()
  if (!value || value.length < 2 || value.length > 100 || /[\x00-\x1f\x7f]/.test(value))
    usage('Supply ' + field + ' with 2 to 100 characters.')
  return value
}

function nextStep(origin: string, file: string) {
  if (process.platform !== 'linux')
    return (
      'Set QUACKBACK_URL to ' + origin + ' and supply the key from the file as QUACKBACK_API_KEY.'
    )
  if (sanitize(file) !== file || /[\u2028\u2029]/.test(file))
    return (
      'Use quackback auth login --url ' +
      origin +
      ' --profile owner --with-token with the key file on stdin.'
    )
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  return (
    'quackback auth login --url ' + quote(origin) + ' --profile owner --with-token < ' + quote(file)
  )
}

function refused(error: unknown): never {
  if (!(error instanceof Problem)) throw error
  const { serverMessage, untrusted } = error.details
  const details = { serverMessage, untrusted }
  switch (error.status) {
    case 401:
      throw new Problem(
        'invalid_setup_token',
        'The setup token was refused. Check the operator token for this installation.',
        4,
        details
      )
    case 404:
      throw new Problem(
        'setup_unavailable',
        'This installation is already set up, hosted, or has no active setup token.',
        3,
        details
      )
    case 409:
      throw new Problem(
        'setup_conflict',
        (error.details.reason ?? error.details.serverCode) === 'SETUP_ACCOUNT_UNVERIFIED'
          ? 'The proposed admin must verify this address in a browser first.'
          : 'Another administrator already completed setup.',
        3,
        details
      )
    case 400:
      throw new Problem(
        'invalid_setup',
        'Check the workspace name, admin name and email address.',
        2,
        details
      )
  }
  throw error
}

// A lost response can never be replayed to recover a key. Reserve an
// exclusive private file before consuming the operator token.
async function reserve(path: string) {
  try {
    return await open(path, 'wx', 0o600)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Problem('file_exists', 'The key file already exists. Choose a new path.')
    throw new Problem(
      'output_failed',
      'Cannot create the private key file. Check its directory and permissions.'
    )
  }
}
async function sameFile(handle: FileHandle, path: string) {
  const file = await handle.stat()
  const atPath = await lstat(path).catch(() => null)
  return atPath?.dev === file.dev && atPath.ino === file.ino && file.nlink === 1
}

async function setup(opts: Options): Promise<Result> {
  if (opts.profile !== undefined) usage('Setup uses a fresh operator token. Omit --profile.')
  if (!opts.url) usage('Choose the self-hosted installation with --url.')
  if (!opts.out || opts.out === '-')
    usage('Choose a new private file for the first workspace key with --out.')
  const origin = originOf(opts.url)
  const workspaceName = name('--workspace-name', opts.workspaceName)
  const adminName = name('--admin-name', opts.adminName)
  const adminEmail = opts.adminEmail?.trim().toLowerCase()
  if (!adminEmail || adminEmail.length > 320 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail))
    usage('Supply --admin-email with a valid email address.')
  const input = { workspaceName, adminName, adminEmail }
  const warnings = [
    'An existing verified account will be promoted and its sessions signed out.',
    'Keep the Owner workspace key in the output file private.',
  ]
  const summary = [
    'Self-hosted operator setup',
    'Create ' + workspaceName + ' on ' + origin,
    'First administrator  ' + adminName + ' <' + adminEmail + '>',
    'Save the Owner workspace key to ' + opts.out,
  ].join('\n')
  if (opts.dryRun) {
    if (opts.yes || opts.withToken) usage('Run --dry-run without --yes or --with-token.')
    return {
      data: { origin, ...input, keyFile: opts.out },
      meta: { sent: false, warnings, notice: previewNotice },
      human: [summary, ...warnings, previewNotice].join('\n'),
    }
  }
  await confirm(
    { action: 'Create workspace', resource: workspaceName, summary },
    opts,
    { origin },
    warnings
  )
  const token = await readToken(opts, 'setup')
  if (!/^[\x21-\x7e]{32,4096}$/.test(token) || /^qb_[0-9a-f]{48}$/.test(token))
    usage(
      'Use the operator setup token for this installation, at least 32 printable characters with no spaces.'
    )
  const handle = await reserve(opts.out)
  let saved = false
  try {
    await checkOperatorHost(origin)
    const result = await Client.provision(origin, token, input).catch(refused)
    // Never print the provider response, even in JSON or error output.
    const { workspace, admin, apiKey, reusedExistingAccount } = result
    if (
      !object(workspace) ||
      !object(admin) ||
      !object(apiKey) ||
      !isId(workspace.id, 'workspace') ||
      !isId(admin.principalId, 'principal') ||
      admin.email !== adminEmail ||
      !isId(apiKey.id, 'api_key') ||
      typeof apiKey.key !== 'string' ||
      !/^qb_[a-f0-9]{48}$/.test(apiKey.key) ||
      typeof reusedExistingAccount !== 'boolean'
    )
      throw uncertain()
    try {
      await handle.writeFile(apiKey.key + '\n')
      await handle.sync()
      saved = await sameFile(handle, opts.out)
      if (!saved) throw new Error()
    } catch {
      throw new Problem(
        'key_save_failed',
        'The workspace was created, but saving its key failed. Sign in as the administrator and revoke the setup key.',
        3,
        { retryable: false }
      )
    }
    const data = {
      origin,
      workspaceId: workspace.id,
      adminPrincipalId: admin.principalId,
      keyId: apiKey.id,
      keyFile: opts.out,
      next: nextStep(origin, opts.out),
      reusedExistingAccount,
    }
    const note =
      process.platform === 'linux'
        ? 'Login keeps the current default profile if there is one. Choose an unused profile name and unset QUACKBACK_URL and QUACKBACK_API_KEY first.'
        : undefined
    return {
      data,
      meta: note ? { note } : {},
      human: [
        'Workspace ready at ' + origin,
        'Workspace ID  ' + workspace.id,
        'Owner workspace key saved to ' + sanitize(opts.out),
        'Setup key ID  ' + data.keyId,
        ...(note ? [note] : []),
        data.next,
        'After provisioning, create a key with only the scopes you need and revoke the setup key.',
      ].join('\n'),
    }
  } finally {
    if (!saved && (await sameFile(handle, opts.out).catch(() => false)))
      await unlink(opts.out).catch(() => {})
    await handle.close().catch(() => {})
  }
}

export const setupCommand: Spec = {
  path: 'workspace setup',
  effect: 'write',
  description: 'Create the first administrator on an unclaimed self-hosted installation',
  keywords: 'bootstrap provision initialize headless owner onboarding set up self hosting',
  options: [
    ['--url <origin>', 'HTTPS origin of your new server'],
    ['--workspace-name <name>', 'Workspace display name'],
    ['--admin-name <name>', 'First administrator’s display name'],
    ['--admin-email <email>', 'First administrator’s sign-in email'],
    ['--with-token', 'Read the operator setup token from stdin instead of the masked prompt'],
    ['--dry-run', 'Validate the setup fields offline without reading a token'],
    outOption,
    ['--yes', 'Confirm setup on the server selected with --url'],
  ],
  stdin: 'Operator setup token with --with-token',
  permission: 'One-time operator setup token on a new self-hosted server',
  fields: [
    'origin',
    'workspaceId',
    'adminPrincipalId',
    'keyId',
    'keyFile',
    'next',
    'reusedExistingAccount',
  ],
  example:
    'quackback workspace setup --url https://feedback.example.org --workspace-name Acme --admin-name "Parker Lee" --admin-email parker@example.org --out owner.key --dry-run',
  run: (_, opts) => setup(opts),
}
