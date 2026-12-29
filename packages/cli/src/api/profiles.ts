import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdir, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Client, originOf, tokenOf, type Credentials, type Store } from './client'
import { fileStore } from './file-store'
import { isId } from './types'
import { digest, FileReplaced, readJson, writeJson, writeNew } from '../files'
import { hasEnvironmentKeyOrUrl, profileOf } from '../selection'
import { object, Problem, usage, type Options } from '../result'

import { isHosting, workspaceName, type Hosting } from './hosting'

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
type State = { version: 1; active: string | null; profiles: Profile[] }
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
  new Problem('keychain_unavailable', 'The OS credential store is locked or unavailable.', 3, {
    hint:
      (process.platform === 'linux' ? 'Unlock Secret Service and install secret-tool. ' : '') +
      (process.platform === 'win32'
        ? ''
        : 'To save a key in a private file, use auth login --store file. ') +
      'To connect without a saved profile, set QUACKBACK_URL and QUACKBACK_API_KEY together.',
  })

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
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      '/usr/bin/secret-tool',
      args,
      { env, timeout: 20000, maxBuffer: 8192 },
      (err, out) => {
        if (err) reject(unavailable())
        else resolve(out.replace(/\r?\n$/, ''))
      }
    )
    child.stdin?.on('error', () => reject(unavailable()))
    child.stdin?.end(input)
  })
}
const keychain: SecretStore = {
  get: async (profile) => tokenOf(await secretTool('lookup', profile)),
  set: async (profile, key) => {
    await secretTool('store', profile, tokenOf(key))
  },
  delete: async (profile) => {
    await secretTool('clear', profile)
  },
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
    'The user profile configuration is unreadable or invalid. Check its format, owner and permissions.'
  )
}

export class Profiles {
  constructor(
    readonly dir = configDir(),
    private readonly keyring: SecretStore = keychain
  ) {}
  private store(kind: Store) {
    return kind === 'file' ? fileStore(this.dir) : this.keyring
  }
  async checkStore(kind: Store) {
    const store = this.store(kind)
    const item = { name: 'store-check', handle: randomUUID(), origin: 'https://check.invalid' }
    const value = randomUUID()
    const probe = async () => {
      await store.set(item, value)
      try {
        if ((await store.get(item)) !== value) throw unavailable()
      } finally {
        await store.delete(item)
      }
    }
    if (kind === 'file') return this.update(probe)
    if (process.platform !== 'linux') throw unavailable()
    try {
      await access('/usr/bin/secret-tool', constants.X_OK)
      await probe()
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
        return await readJson(this.file, undefined, info)
      } catch (e) {
        if (!(e instanceof FileReplaced)) throw e
      }
    }
    throw new Problem('config_busy', 'Profiles are changing. Wait a moment and try again.')
  }
  async read(): Promise<State> {
    const state = await this.snapshot()
    if (
      !object(state) ||
      state.version !== 1 ||
      !Array.isArray(state.profiles) ||
      (state.active !== null && !validName(state.active))
    )
      invalidConfig()
    const names = new Set<string>()
    const profiles = state.profiles.map((p: unknown): Profile => {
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
      return {
        name: p.name,
        origin: p.origin,
        handle: p.handle,
        store: p.store ?? 'keyring',
        issued: p.issued === 'browser' ? 'browser' : undefined,
        workspaceId: p.workspaceId,
        ...displayOf(p),
      }
    })
    if (state.active !== null && !names.has(state.active)) invalidConfig()
    return { version: 1, active: state.active, profiles }
  }
  private async update<T>(change: (state: State, save: () => Promise<void>) => Promise<T>) {
    await privateDirectory(this.dir)
    const lock = this.file + '.lock'
    try {
      await writeNew(lock, String(process.pid))
    } catch (e) {
      if (!(e instanceof Problem && e.code === 'file_exists')) throw saveFailed()
      throw new Problem(
        'config_busy',
        'Another profile update may be in progress. Check profiles.json.lock and try again.'
      )
    }
    const temp = this.file + '.' + randomUUID()
    try {
      const state = await this.read()
      return await change(state, async () => {
        try {
          await writeJson(temp, state)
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
    previous?: Profile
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
      const profile: Profile = {
        name,
        origin,
        workspaceId: creds.workspaceId,
        handle: randomUUID(),
        store: creds.store ?? current?.store ?? 'keyring',
        issued: creds.issued,
        ...(current && displayOf(current)),
        ...displayOf(creds),
      }
      // Stage a new item. The old key stays usable until the profile file
      // points to the verified replacement. Keep the existing default.
      if (current) state.profiles[index] = profile
      else {
        state.profiles.push(profile)
        state.active = name
      }
      const key = tokenOf(creds.key)
      try {
        await this.store(profile.store).set(profile, key)
        await save()
      } catch (e) {
        await this.store(profile.store)
          .delete(profile)
          .catch(() => {})
        throw e
      }
      // A cleanup error after the rename must not suggest another login.
      let cleanupFailed = false
      if (current) {
        try {
          await this.store(current.store).delete(current)
        } catch {
          cleanupFailed = true
        }
      }
      return {
        names: state.profiles.map((p) => p.name),
        active: state.active,
        display: displayOf(profile),
        cleanupFailed,
      }
    })
  }
  private find(state: State, selected?: string) {
    const name = selected === undefined ? state.active : nameOf(selected)
    const profile = state.profiles.find((p) => p.name === name)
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
      return { profile, names: state.profiles.map((p) => p.name) }
    })
  }
  async selected(name?: string) {
    return this.find(await this.read(), name)
  }
  async forget(name?: string, expected?: Profile) {
    return this.update(async (state, save) => {
      const profile = this.find(state, name)
      if (
        expected &&
        (profile.handle !== expected.handle ||
          profile.origin !== expected.origin ||
          profile.store !== expected.store)
      )
        throw new Problem('config_busy', 'The profile changed during logout. Check auth list.')
      await this.store(profile.store).delete(profile)
      state.profiles = state.profiles.filter((p) => p !== profile)
      if (state.active === profile.name) state.active = null
      await save()
      return profile
    })
  }
  async client(selected?: string) {
    return this.clientFor(await this.selected(selected))
  }
  async clientFor(profile: Profile) {
    let key: string
    try {
      key = await this.store(profile.store).get(profile)
    } catch (e) {
      // A replacement can remove the old entry after we read the file.
      // Ask before using a key that may have a different owner or scope.
      const current = (await this.read()).profiles.find((p) => p.name === profile.name)
      if (current?.handle !== profile.handle)
        throw new Problem(
          'config_busy',
          'The profile changed while loading its key. Check quackback auth list before trying again.'
        )
      throw e
    }
    return new Client({
      profile: profile.name,
      store: profile.store,
      origin: profile.origin,
      key,
      workspaceId: profile.workspaceId,
    })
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
  if (hasEnvironmentKeyOrUrl()) {
    if (!origin || !key) usage('QUACKBACK_URL and QUACKBACK_API_KEY must be set together.')
    if (profile !== undefined)
      usage('Use the environment credential pair or a named profile. Do not combine them.')
    return new Client({ origin, key }, 'environment')
  }
  return new Profiles().client(profile)
}
