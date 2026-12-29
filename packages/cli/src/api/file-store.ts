import { randomUUID } from 'node:crypto'
import { lstat, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { digest, readJson, writeNew } from '../files'
import { object, Problem } from '../result'
import { tokenOf } from './client'
import type { SecretStore } from './profiles'

export const fileWarning =
  'credentials.json stores your key as plain text. Anyone who can read it can use your key.'

const limit = 16 * 1024 * 1024
const unavailable = () =>
  new Problem('file_store_unavailable', 'Could not access the private credential file.', 3, {
    hint: 'Check the saved origin and file permissions. credentials.json must be a regular file owned by you with mode 0600.',
  })

async function snapshot(path: string) {
  const info = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw unavailable()
  })
  if (info && (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600))
    throw unavailable()
  return info
}

// Writers hold the profile lock.
export function fileStore(dir: string): SecretStore {
  if (process.platform === 'win32' || !process.getuid)
    throw new Problem(
      'file_store_unavailable',
      'On Windows the CLI cannot restrict the credential file to the current user.',
      3,
      { hint: 'Set QUACKBACK_URL and QUACKBACK_API_KEY together instead.' }
    )
  const path = join(dir, 'credentials.json')
  async function load() {
    const info = await snapshot(path)
    const entries = info ? await readJson(path, limit, info) : {}
    if (!object(entries)) throw unavailable()
    for (const [id, value] of Object.entries(entries)) {
      if (!/^[a-f0-9]{64}$/.test(id) || typeof value !== 'string') throw unavailable()
      tokenOf(value)
    }
    return entries
  }
  async function save(entries: Record<string, unknown>) {
    const body = JSON.stringify(entries) + '\n'
    if (Buffer.byteLength(body) > limit) throw unavailable()
    const temp = path + '.' + randomUUID()
    await writeNew(temp, body)
    try {
      await snapshot(path)
      await rename(temp, path)
    } finally {
      await unlink(temp).catch(() => {})
    }
  }
  const item = ({ origin, handle }: { origin: string; handle: string }) =>
    digest(origin + '\n' + handle)
  return {
    async get(profile) {
      try {
        const entries = await load()
        const value = entries[item(profile)]
        if (typeof value !== 'string') throw unavailable()
        return value
      } catch {
        throw unavailable()
      }
    },
    async set(profile, token) {
      try {
        const entries = await load()
        entries[item(profile)] = tokenOf(token)
        await save(entries)
      } catch {
        throw unavailable()
      }
    },
    async delete(profile) {
      try {
        const entries = await load()
        const id = item(profile)
        if (!Object.hasOwn(entries, id)) throw unavailable()
        delete entries[id]
        await save(entries)
      } catch {
        throw unavailable()
      }
    },
  }
}
