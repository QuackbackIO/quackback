import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, readdir, rename, rm, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Client, originOf, tokenOf, type Credentials, type Store } from './client'
import { isId } from './types'
import { digest, FileReplaced, readFileBytes, readJson, writeNew } from '../files'
import { hasEnvironmentKeyOrUrl, profileArgument, profileOf } from '../selection'
import { object, Problem, usage, type Options } from '../result'

import { isHosting, workspaceName, type Hosting } from './hosting'

export const fileWarning =
  'profiles.json stores your key as plain text. Anyone who can read it can use your key.'

type Display = { hosting?: Hosting; workspaceName?: string }
export type Profile = {
  name: string
  origin: string
  workspaceId: string
  handle: string
  store: Store
  issued?: 'browser'
} & Display
function displayOf(input: { hosting?: unknown; workspaceName?: unknown }) {
  const name = workspaceName(input.workspaceName)
  return {
    ...(isHosting(input.hosting) ? { hosting: input.hosting } : {}),
    ...(name ? { workspaceName: name } : {}),
  }
}
type Entry = Profile & { key?: unknown; binding?: unknown }
type State = { version: 1 | 2; active: string | null; profiles: Entry[] }
const profileLimit = 1024 * 1024

function metadata({ key: _key, binding: _binding, ...profile }: Entry): Profile {
  return profile
}
function binding({ origin, handle, workspaceId }: Profile, key: string) {
  return digest([origin, handle, workspaceId, key].join('\n'))
}
function requireFileStore() {
  if (process.platform === 'win32' || !process.getuid)
    throw new Problem(
      'file_store_unavailable',
      'On Windows the CLI cannot restrict profiles.json to the current user.',
      3,
      { hint: 'Set QUACKBACK_URL and QUACKBACK_API_KEY together instead.' }
    )
}

function saveFailed() {
  return new Problem(
    'profile_save_failed',
    'Could not save the profile. Check free space and write access in your configuration directory.'
  )
}
type Item = Pick<Profile, 'origin' | 'handle' | 'name'>
export interface SecretStore {
  get: (profile: Item) => Promise<string>
  set: (profile: Item, key: string) => Promise<void>
  delete: (profile: Item) => Promise<void>
}
const unavailable = () =>
  new Problem(
    'keychain_unavailable',
    'The OS credential store is locked or unavailable, or access was denied.',
    3,
    {
      hint:
        (process.platform === 'linux' ? 'Unlock Secret Service and install secret-tool. ' : '') +
        (process.platform === 'win32'
          ? ''
          : 'To save a key in a private file, use auth login --store file. ') +
        'To connect without a saved profile, set QUACKBACK_URL and QUACKBACK_API_KEY together.',
    }
  )

// Pass the key only over stdin. Bind each item to the origin and handle.
function secretTool(action: 'store' | 'lookup' | 'clear', profile: Item, input?: string) {
  if (process.platform !== 'linux') throw unavailable()
  const label =
    input && profile.name.includes(input) ? 'Quackback CLI' : 'Quackback CLI · ' + profile.name
  const args = [
    action,
    ...(action === 'store' ? ['--label=' + label] : []),
    'service',
    'quackback-cli',
    'account',
    profile.handle,
    'origin',
    digest(profile.origin),
  ]
  const env = Object.fromEntries(
    [
      'DBUS_SESSION_BUS_ADDRESS',
      'XDG_RUNTIME_DIR',
      'HOME',
      'DISPLAY',
      'LANG',
      'WAYLAND_DISPLAY',
    ].map((key) => [key, process.env[key]])
  )
  return runHelper('/usr/bin/secret-tool', args, env, input)
}

function runHelper(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string,
  accept?: number
) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(program, args, { env, timeout: 20000, maxBuffer: 8192 }, (err, out) => {
      if (err && (accept === undefined || err.code !== accept)) reject(unavailable())
      else resolve(out.replace(/\r?\n$/, ''))
    })
    child.stdin?.on('error', () => reject(unavailable()))
    child.stdin?.end(input)
  })
}
const linux: SecretStore = {
  get: async (profile) => tokenOf(await secretTool('lookup', profile)),
  set: async (profile, key) => {
    await secretTool('store', profile, tokenOf(key))
  },
  delete: async (profile) => {
    await secretTool('clear', profile)
  },
}

function security(args: string[], input?: string, accept?: number) {
  return runHelper('/usr/bin/security', args, {}, input, accept)
}

// The default Keychain is used. Its items trust the security program, so other
// processes running as this user can read them too.
function macItem(id: string) {
  const item = ['-s', 'quackback-cli', '-a', id]
  const read = () => security(['find-generic-password', ...item, '-w'])
  return {
    async get() {
      const data = await read()
      const key = Buffer.from(data, 'base64').toString()
      if (Buffer.from(key).toString('base64') !== data) throw unavailable()
      return tokenOf(key)
    },
    // Only base64 enters the command parser, whose line buffer holds 4096 bytes.
    async set(key: string) {
      const data = Buffer.from(tokenOf(key)).toString('base64')
      const line = `add-generic-password ${item.join(' ')} -w ${data}\n`
      if (Buffer.byteLength(line) >= 4096) throw unavailable()
      await security(['-i'], line)
      if ((await read()) !== data) throw unavailable()
    },
    async delete() {
      const missing = 44
      await security(['delete-generic-password', ...item], undefined, missing)
    },
  }
}

function dpapi(action: 'Protect' | 'Unprotect', id: string, input: string) {
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:\\Windows$/i.test(root)) throw unavailable()
  const protect = action === 'Protect'
  const script = `
    $ErrorActionPreference = 'Stop'
    [void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
    $inputText = [Console]::In.ReadToEnd()
    $data = ${protect ? '[Text.Encoding]::UTF8.GetBytes($inputText)' : '[Convert]::FromBase64String($inputText)'}
    $entropy = [Text.Encoding]::ASCII.GetBytes('${id}')
    $result = [System.Security.Cryptography.ProtectedData]::${action}($data, $entropy, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Write(${protect ? '[Convert]::ToBase64String($result)' : '[Text.Encoding]::UTF8.GetString($result)'})
  `
  // Call .NET only. A cmdlet makes PowerShell scan all modules, which can take 30 seconds.
  return runHelper(
    root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { SystemRoot: root },
    input
  )
}

async function windowsItem(id: string, dir: string) {
  await privateDirectory(dir)
  const path = join(dir, id + '.dpapi')
  return {
    async get() {
      const data = await readFileBytes(path, 8192)
      return tokenOf(await dpapi('Unprotect', id, data.toString('base64')))
    },
    async set(key: string) {
      const data = Buffer.from(await dpapi('Protect', id, tokenOf(key)), 'base64')
      if (data.length <= key.length) throw unavailable()
      await writeNew(path, data)
    },
    delete: () => rm(path, { force: true }),
  }
}

function keychain(dir: string): SecretStore {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return linux
  async function item({ origin, handle }: Item) {
    const id = digest(['quackback-cli', origin, handle].join('\n'))
    return process.platform === 'darwin' ? macItem(id) : windowsItem(id, dir)
  }
  function failed(): never {
    throw unavailable()
  }
  return {
    get: (p) =>
      item(p)
        .then((entry) => entry.get())
        .catch(failed),
    set: (p, key) =>
      item(p)
        .then((entry) => entry.set(key))
        .catch(failed),
    delete: (p) =>
      item(p)
        .then((entry) => entry.delete())
        .catch(failed),
  }
}

const validName = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(v)
const validId = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-zA-Z0-9_-]{1,150}$/.test(v)
export function nameOf(value?: string) {
  if (!validName(value))
    usage(
      'Select a profile name of 1–63 letters, digits, hyphens, underscores or dots, starting with a letter or digit.'
    )
  return value
}

export function configDir() {
  const config = process.env.XDG_CONFIG_HOME
  const home = homedir()
  if ((config && !isAbsolute(config)) || !isAbsolute(home))
    throw new Problem('unsafe_config', 'The user configuration path must be absolute.')
  return join(config || join(home, '.config'), 'quackback')
}

export async function privateDirectory(dir: string) {
  await mkdir(dir, { mode: 0o700, recursive: true })
  const stat = await lstat(dir)
  if (
    !stat.isDirectory() ||
    (process.getuid && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))
  )
    throw new Problem(
      'unsafe_config',
      'Use a private configuration directory owned by the current user with mode 0700.'
    )
}

function invalidConfig(): never {
  throw new Problem(
    'invalid_config',
    'Check the format of profiles.json. It must be a regular file owned by you with no group or other access.'
  )
}

export class Profiles {
  constructor(
    readonly dir = configDir(),
    private readonly keyring: SecretStore = keychain(dir)
  ) {}
  async checkStore(kind: Store) {
    if (kind === 'file') {
      requireFileStore()
      return this.update(async () => {
        for (const path of [this.dir, this.file])
          await access(path, constants.W_OK).catch((e: NodeJS.ErrnoException) => {
            if (path !== this.file || e.code !== 'ENOENT') throw saveFailed()
          })
      })
    }
    const item = { name: 'store-check', handle: randomUUID(), origin: 'https://check.invalid' }
    const value = randomUUID()
    try {
      if (process.platform === 'linux') await access('/usr/bin/secret-tool', constants.X_OK)
      await this.keyring.set(item, value)
      try {
        if ((await this.keyring.get(item)) !== value) throw unavailable()
      } finally {
        await this.keyring.delete(item)
      }
    } catch {
      throw unavailable()
    }
  }
  private get file() {
    return join(this.dir, 'profiles.json')
  }
  private async snapshot(): Promise<unknown> {
    // Another command can switch the default between lstat and open. Read
    // a complete replacement, including its own type and permission checks.
    // This loop runs before looking up the profile or making any request.
    for (let attempt = 0; attempt < 4; attempt++) {
      let info
      try {
        info = await lstat(this.file)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT')
          return { version: 1, active: null, profiles: [] }
        return invalidConfig()
      }
      if (
        !info.isFile() ||
        (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
      )
        invalidConfig()
      await privateDirectory(this.dir)
      try {
        return await readJson(this.file, profileLimit, info)
      } catch (e) {
        if (!(e instanceof FileReplaced)) throw e
      }
    }
    throw new Problem('config_busy', 'Profiles are changing. Wait a moment and try again.')
  }
  async read() {
    const state = await this.load()
    return { ...state, profiles: state.profiles.map(metadata) }
  }
  private async load(): Promise<State> {
    const state = await this.snapshot()
    if (
      !object(state) ||
      (state.version !== 1 && state.version !== 2) ||
      !Array.isArray(state.profiles) ||
      (state.active !== null && !validName(state.active))
    )
      invalidConfig()
    const names = new Set<string>()
    const profiles = state.profiles.map((p: unknown): Entry => {
      if (
        !object(p) ||
        !validName(p.name) ||
        names.has(p.name) ||
        typeof p.origin !== 'string' ||
        p.origin !== originOf(p.origin) ||
        !validId(p.handle) ||
        (p.store !== undefined && p.store !== 'file' && p.store !== 'keyring') ||
        !isId(p.workspaceId, 'workspace')
      )
        return invalidConfig()
      names.add(p.name)
      const profile: Profile = {
        name: p.name,
        origin: p.origin,
        handle: p.handle,
        store: p.store ?? 'keyring',
        issued: p.issued === 'browser' ? 'browser' : undefined,
        workspaceId: p.workspaceId,
        ...displayOf(p),
      }
      if (profile.store === 'keyring') return profile
      requireFileStore()
      return { ...profile, key: p.key, binding: p.binding }
    })
    if (state.active !== null && !names.has(state.active)) invalidConfig()
    return { version: state.version, active: state.active, profiles }
  }
  private async update<T>(change: (state: State, save: () => Promise<void>) => Promise<T>) {
    await privateDirectory(this.dir)
    const lock = this.file + '.lock'
    try {
      await writeNew(lock, String(process.pid))
    } catch (e) {
      if (!(e instanceof Problem && e.code === 'file_exists')) throw saveFailed()
      const info = await lstat(lock).catch(() => null)
      throw new Problem('config_busy', 'Another profile update may be in progress.', 1, {
        hint:
          info && Date.now() - info.mtimeMs > 120000
            ? 'An interrupted command probably left this lock. If no update is running, delete ' +
              lock
            : 'Wait a moment and try again.',
      })
    }
    const temp = this.file + '.' + randomUUID()
    try {
      for (const name of await readdir(this.dir))
        if (/^profiles\.json\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(name))
          await unlink(join(this.dir, name))
      const state = await this.load()
      return await change(state, async () => {
        try {
          state.version = state.profiles.some((p) => p.store === 'file' || p.issued) ? 2 : 1
          const body = JSON.stringify(state, null, 2) + '\n'
          if (Buffer.byteLength(body) > profileLimit) throw saveFailed()
          await writeNew(temp, body)
          await rename(temp, this.file)
        } catch {
          throw saveFailed()
        }
      })
    } finally {
      await unlink(temp).catch(() => {})
      await unlink(lock).catch(() => {})
    }
  }
  async forReplacement(name: string, origin: string) {
    const previous = (await this.read()).profiles.find((item) => item.name === name)
    if (!previous)
      throw new Problem(
        'credentials_required',
        'This profile is not saved. Run quackback auth list or omit --replace to add a profile.',
        3
      )
    if (previous.origin !== origin)
      throw new Problem(
        'wrong_workspace',
        'The URL differs from the saved origin. Check quackback auth list or choose a new profile name.'
      )
    return previous
  }
  async saveLogin(
    name: string,
    creds: Credentials & { workspaceId: string; issued?: 'browser' } & Display,
    previous?: Profile,
    makeDefault = false
  ) {
    if (!isId(creds.workspaceId, 'workspace')) invalidConfig()
    return this.update(async (state, save) => {
      nameOf(name)
      const origin = originOf(creds.origin)
      const index = state.profiles.findIndex((p) => p.name === name)
      const current = state.profiles[index]
      if (previous) {
        // A browser approval or a key prompt can outlive another login.
        // Recheck the exact saved entry while holding the update lock.
        if (!current || current.handle !== previous.handle || previous.name !== name)
          throw new Problem(
            'config_busy',
            'The profile changed during login. Run quackback auth list and check the target again.'
          )
        if (
          current.origin !== origin ||
          previous.origin !== origin ||
          current.workspaceId !== creds.workspaceId ||
          previous.workspaceId !== creds.workspaceId
        )
          throw new Problem(
            'wrong_workspace',
            'The key belongs to a different workspace. Use a new profile name.'
          )
      } else if (current)
        throw new Problem(
          'profile_exists',
          'Choose a new profile name or log out of the existing profile first.'
        )
      const profile: Entry = {
        name,
        origin,
        workspaceId: creds.workspaceId,
        handle: randomUUID(),
        store: creds.store ?? current?.store ?? 'keyring',
        issued: creds.issued,
        ...(current && displayOf(current)),
        ...displayOf(creds),
      }
      if (current) state.profiles[index] = profile
      else {
        state.profiles.push(profile)
        if (!state.active || makeDefault) state.active = name
      }
      const key = tokenOf(creds.key)
      try {
        if (profile.store === 'file') {
          requireFileStore()
          profile.key = key
          profile.binding = binding(profile, key)
        } else await this.keyring.set(profile, key)
        await save()
      } catch (e) {
        if (profile.store === 'keyring') await this.keyring.delete(profile).catch(() => {})
        throw e
      }
      // A cleanup error after the rename must not suggest another login.
      let cleanupFailed = false
      if (current?.store === 'keyring')
        await this.keyring.delete(current).catch(() => {
          cleanupFailed = true
        })
      return {
        names: state.profiles.map((p) => p.name),
        active: state.active,
        display: displayOf(profile),
        cleanupFailed,
      }
    })
  }
  private find(state: State, selected?: string, expected?: Profile) {
    const name = selected === undefined ? state.active : nameOf(selected)
    const profile = state.profiles.find((p) => p.name === name)
    if (
      expected &&
      (profile?.handle !== expected.handle ||
        profile.origin !== expected.origin ||
        profile.workspaceId !== expected.workspaceId ||
        profile.store !== expected.store)
    )
      throw new Problem('config_busy', 'The profile changed. Check quackback auth list.')
    if (!profile)
      throw new Problem(
        'credentials_required',
        state.profiles.length
          ? 'Run quackback auth list to find a saved workspace. Select it with --profile <name>.'
          : 'No workspace selected. Run quackback auth login to sign in. For a script, set QUACKBACK_URL and QUACKBACK_API_KEY together.',
        3
      )
    return profile
  }
  async select(name: string) {
    return this.update(async (state, save) => {
      const profile = this.find(state, name)
      state.active = profile.name
      await save()
      return { profile: metadata(profile), names: state.profiles.map((p) => p.name) }
    })
  }
  async selected(name?: string) {
    return metadata(this.find(await this.load(), name))
  }
  async forget(name?: string, expected?: Profile, localOnly = false) {
    return this.update(async (state, save) => {
      const profile = this.find(state, name, expected)
      let cleanupFailed = false
      if (profile.store === 'keyring')
        await this.keyring.delete(profile).catch((error) => {
          if (!localOnly) throw error
          cleanupFailed = true
        })
      state.profiles = state.profiles.filter((p) => p !== profile)
      if (state.active === profile.name) state.active = null
      await save()
      return { ...metadata(profile), cleanupFailed }
    })
  }
  async clientFor(profile: Profile) {
    return this.client(profile.name, profile)
  }
  async client(selected?: string, expected?: Profile) {
    const profile = this.find(await this.load(), selected, expected)
    const { name, store, origin, workspaceId } = profile
    let key: string
    if (store === 'file') {
      if (typeof profile.key !== 'string' || profile.binding !== binding(profile, profile.key))
        throw new Problem(
          'file_store_unavailable',
          'The saved key does not match profile ' + name + '.',
          3,
          {
            hint: `Run auth login --replace --profile ${name} --url ORIGIN or auth logout --local-only --profile ${name}.`,
          }
        )
      key = profile.key
    } else {
      try {
        key = await this.keyring.get(profile)
      } catch (e) {
        // A replacement can remove the old entry after we read the file.
        this.find(await this.load(), name, profile)
        throw e
      }
    }
    return new Client({ profile: name, store, origin, key, workspaceId })
  }
}

export function requireProfilesOnly(
  message = 'Unset the environment credential pair before using named profiles.'
) {
  if (hasEnvironmentKeyOrUrl()) usage(message)
}

export async function connect(opts: Options) {
  const { QUACKBACK_URL: origin, QUACKBACK_API_KEY: key } = process.env
  const profile = profileOf(opts)
  if (opts.yes && !profile && (!origin || !key)) {
    const { active } = await new Profiles().read()
    const pair = hasEnvironmentKeyOrUrl()
      ? 'Set QUACKBACK_URL and QUACKBACK_API_KEY together or unset both to use a profile. '
      : ''
    throw new Problem(
      'workspace_required',
      'Choose the workspace for this change. ' +
        pair +
        (active
          ? 'Add --profile ' + profileArgument(active, key) + ', or set QUACKBACK_PROFILE.'
          : 'Select a saved profile with --profile or QUACKBACK_PROFILE.' +
            (pair ? '' : ' Or set QUACKBACK_URL and QUACKBACK_API_KEY together.')),
      3
    )
  }
  if (hasEnvironmentKeyOrUrl()) {
    if (!origin || !key) usage('QUACKBACK_URL and QUACKBACK_API_KEY must be set together.')
    if (profile !== undefined)
      usage('Use the environment credential pair or a named profile. Do not combine them.')
    return new Client({ origin, key }, 'environment')
  }
  return new Profiles().client(profile)
}
