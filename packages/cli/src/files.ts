import { constants, type Stats } from 'node:fs'
import { open, lstat, unlink } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { Problem } from './result'

export const digest = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export const decode = (data: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(data)

// Profile saves replace the file atomically. Only a reader that supplied a
// checked snapshot may handle that specific interleaving and try a newer one.
export class FileReplaced extends Problem {
  constructor() {
    super('invalid_file', 'The file changed while being opened.')
  }
}

export async function readFileBytes(path: string, cap: number, snapshot?: Stats): Promise<Buffer> {
  const original = snapshot ?? (await lstat(path))
  if (!original.isFile() || original.size > cap)
    throw new Problem('invalid_file', 'Expected a regular file within the size limit.')
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const current = await file.stat()
    if (!current.isFile() || current.size > cap)
      throw new Problem('invalid_file', 'The file changed while being opened.')
    if (
      current.ino !== original.ino ||
      // Older Node versions report two different device numbers on Windows.
      (process.platform !== 'win32' && current.dev !== original.dev) ||
      (snapshot && (current.uid !== snapshot.uid || current.mode !== snapshot.mode))
    )
      throw new FileReplaced()
    const data = Buffer.alloc(current.size + 1)
    let n = 0
    while (n < data.length) {
      const { bytesRead } = await file.read(data, n, data.length - n, n)
      if (!bytesRead) break
      n += bytesRead
    }
    if (n !== current.size) throw new Problem('changed_file', 'The file changed while being read.')
    return data.subarray(0, n)
  } finally {
    await file.close()
  }
}

// Native parsing validates the JSON grammar, but silently keeps the last
// occurrence of a repeated key. One colon outside a string must survive as
// one object member, including when two spellings use different escapes.
export function parseFileJson(text: string): unknown {
  const value: unknown = JSON.parse(text)
  let members = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ':') members++
    if (text[i] === '"') {
      while (text[++i] !== '"') if (text[i] === '\\') i++
    }
  }
  const pending = [value]
  while (pending.length) {
    const item = pending.pop()
    if (item == null || typeof item !== 'object') continue
    const children = Array.isArray(item) ? item : Object.values(item)
    if (!Array.isArray(item)) members -= children.length
    for (const child of children) {
      if (child && typeof child === 'object') pending.push(child)
      if (typeof child === 'number' && !Number.isFinite(child))
        throw new Problem(
          'invalid_json',
          'A JSON number is out of range. Export large IDs as strings.'
        )
    }
  }
  if (members !== 0)
    throw new Problem(
      'invalid_json',
      'Duplicate JSON fields. Keep one value per field in each object.'
    )
  return value
}

export async function readJson(
  file: string,
  cap = 1024 * 1024,
  snapshot?: Stats
): Promise<unknown> {
  try {
    return parseFileJson(decode(await readFileBytes(file, cap, snapshot)))
  } catch (e) {
    if (snapshot && e instanceof FileReplaced) throw e
    throw new Problem(
      'invalid_file',
      e instanceof Problem && e.code === 'invalid_json'
        ? e.message
        : 'Cannot read the supplied JSON file. Check its format, permissions and size.',
      2
    )
  }
}

// A suggested map or a plan can be sensitive. Refuse existing output paths,
// including symlinks, and discard an incomplete file on I/O failure.
export async function writeNew(path: string, body: string | Uint8Array): Promise<void> {
  let created = false
  try {
    const file = await open(path, 'wx', 0o600)
    created = true
    try {
      await file.writeFile(body)
      await file.sync()
    } finally {
      await file.close()
    }
  } catch (e) {
    if (created) await unlink(path).catch(() => {})
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Problem('file_exists', 'Output already exists. Choose a new path.')
    throw new Problem('output_failed', 'Could not write the requested output file.')
  }
}
export function writeJson(path: string, data: unknown) {
  return writeNew(path, JSON.stringify(data, null, 2) + '\n')
}
