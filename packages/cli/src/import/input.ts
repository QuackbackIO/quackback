import { lstat, opendir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { decode, readFileBytes } from '../files'
import { Problem } from '../result'
import { safeImportLabel } from './report'

const MB = 1024 * 1024
const limits = { files: 10000, file: 16 * MB, total: 128 * MB, depth: 32 }
const skip = new Set([
  'node_modules',
  'dist',
  '.git',
  '.hg',
  '.svn',
  '.next',
  '.cache',
  '.docusaurus',
  'build',
  '.DS_Store',
  '__MACOSX',
])
const ignore = (name: string) =>
  skip.has(name) ||
  /^\.env(?:\.|$)|^\.npmrc$|^\.netrc$|^\.ssh$|^\.gitcredentials$|^\.git-credentials$|\.(?:key|pem|pfx|p12)$/i.test(
    name
  )

export interface Input {
  files: Map<string, Buffer>
  bytes: number
  fingerprint: string
  skipped: number
  skippedOutputs: string[]
  archived: boolean
}
function incomplete(message: string): never {
  throw new Problem('incomplete_scan', message, 11, {
    hint: 'Select a narrower directory or split the source and try again.',
  })
}
function invalidZip(): never {
  throw new Problem(
    'invalid_archive',
    'Expected a complete ZIP containing regular UTF-8 paths and stored or deflated files. Encrypted, multipart and ZIP64 archives are unsupported.'
  )
}

// Read the central directory first so streaming ZIPs (including Quackback's
// own exports) work. Never extract to the filesystem. Bound the inflated
// size independently of the untrusted length fields and check every CRC.
function readZip(data: Buffer, onEntry: (name: string, content: Buffer) => void, expanded = 0) {
  let end = data.length - 22
  for (; end >= Math.max(0, data.length - 65557); end--) {
    if (
      data.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + data.readUInt16LE(end + 20) === data.length
    )
      break
  }
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50 || data.readUInt32LE(end + 4) !== 0)
    invalidZip()
  const count = data.readUInt16LE(end + 10)
  let i = data.readUInt32LE(end + 16)
  const start = i
  if (count !== data.readUInt16LE(end + 8) || i + data.readUInt32LE(end + 12) !== end) invalidZip()
  if (count > limits.files) incomplete('The ZIP contains more than 10,000 entries.')
  let bytes = expanded
  const used = new Set<string>()
  for (let n = 0; n < count; n++) {
    if (data.readUInt32LE(i) !== 0x02014b50) invalidZip()
    const flags = data.readUInt16LE(i + 8),
      method = data.readUInt16LE(i + 10)
    const crc = data.readUInt32LE(i + 16),
      compressed = data.readUInt32LE(i + 20),
      size = data.readUInt32LE(i + 24)
    const nameLength = data.readUInt16LE(i + 28),
      extra = data.readUInt16LE(i + 30),
      comment = data.readUInt16LE(i + 32)
    const type = data.readUInt32LE(i + 38) >>> 28,
      offset = data.readUInt32LE(i + 42)
    if (
      flags & 1 ||
      ![0, 8].includes(method) ||
      ![0, 4, 8].includes(type) ||
      data.readUInt16LE(i + 34) !== 0 ||
      nameLength > 4096
    )
      invalidZip()
    const path = decode(data.subarray(i + 46, i + 46 + nameLength))
    const segments = path.replace(/\/$/, '').split('/')
    if (
      segments.length > limits.depth ||
      segments.some((s) => !s || s === '.' || s === '..' || /[\\:\x00-\x1f]/.test(s))
    )
      invalidZip()
    const key = segments.join('/').normalize('NFC').toLowerCase()
    if (used.has(key)) invalidZip()
    used.add(key)
    i += 46 + nameLength + extra + comment
    if (
      i > end ||
      data.readUInt32LE(offset) !== 0x04034b50 ||
      data.readUInt16LE(offset + 6) !== flags ||
      data.readUInt16LE(offset + 8) !== method
    )
      invalidZip()
    const length = data.readUInt16LE(offset + 26)
    if (length !== nameLength || decode(data.subarray(offset + 30, offset + 30 + length)) !== path)
      invalidZip()
    const body = offset + 30 + length + data.readUInt16LE(offset + 28)
    if (body + compressed > start) invalidZip()
    bytes += size
    if (size > limits.file || bytes > limits.total)
      incomplete('The expanded ZIP exceeds 16 MiB per file or 128 MiB total.')
    const input = data.subarray(body, body + compressed)
    const buffer =
      method === 0 ? input : inflateRawSync(input, { maxOutputLength: Math.max(size, 1) })
    if (buffer.length !== size || crc32(buffer) !== crc) invalidZip()
    if (path.endsWith('/') ? size !== 0 : type === 4) invalidZip()
    onEntry(path, buffer)
  }
  if (i !== end) invalidZip()
  return bytes
}

// Notion distributes an outer ZIP with Export-<uuid>-Part-1.zip inside.
// Permit this single wrapper only. Never merge parts or recurse further.
const notionPart = /^Export-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-Part-(\d+)\.zip$/i
function separateParts(): never {
  return incomplete(
    'This Notion export contains separate ZIP parts. Unpack every part into one directory, then inspect the combined files with --from notion.'
  )
}

export async function inventory(source: string): Promise<Input> {
  const raw = new Map<string, Buffer>()
  const outputs = new Set<string>()
  let bytes = 0,
    skipped = 0,
    walked = 0
  function skippedFolder(parts: string[], at: number) {
    if (parts[at] !== 'build' && parts[at] !== 'dist') return
    const folder = parts.slice(0, at + 1)
    if (!folder.some((part) => part.startsWith('.'))) outputs.add(folder.join('/'))
  }
  const add = (name: string, data: Buffer) => {
    const parts = name.split('/')
    const ignored = parts.findIndex(ignore)
    // A trailing slash denotes an explicit ZIP directory. It may be empty.
    if (ignored >= 0 && ignored < parts.length - 1) skippedFolder(parts, ignored)
    if (name.endsWith('/')) return
    if (ignored >= 0) {
      skipped++
      return
    }
    bytes += data.length
    if (raw.size >= limits.files || bytes > limits.total)
      incomplete('The source exceeds 10,000 files or 128 MiB.')
    raw.set(name, data)
  }
  const visit = async (path: string, name: string, depth: number): Promise<void> => {
    if (++walked > 20000 || depth > limits.depth)
      incomplete('The directory exceeds the entry or depth limit.')
    const info = await lstat(path)
    if (info.isSymbolicLink())
      incomplete('The selection contains a symbolic link. Links are never followed.')
    if (info.isDirectory()) {
      for await (const child of await opendir(path)) {
        if (ignore(child.name)) {
          skipped++
          if (child.isDirectory()) {
            const parts = name ? [...name.split('/'), child.name] : [child.name]
            skippedFolder(parts, parts.length - 1)
          }
          continue
        }
        await visit(join(path, child.name), name ? name + '/' + child.name : child.name, depth + 1)
      }
    } else if (info.isFile()) {
      if (info.size > limits.file) incomplete('A selected file exceeds 16 MiB.')
      add(name, await readFileBytes(path, limits.file))
    } else incomplete('The selection contains a special file. Select only regular files.')
  }
  let archived = false
  try {
    const info = await lstat(source)
    if (info.isFile() && /\.zip$/i.test(source)) {
      if (info.size > limits.total) incomplete('The ZIP exceeds 128 MiB.')
      const ownPart = notionPart.exec(basename(source))
      if (ownPart && ownPart[1] !== '1') separateParts()
      const data = await readFileBytes(source, limits.total)
      archived = true
      try {
        const expanded = readZip(data, add)
        const parts = [...raw.keys()].filter((name) => notionPart.test(name))
        if (parts.length) {
          const name = parts[0]!
          if (raw.size !== 1 || ownPart || notionPart.exec(name)![1] !== '1') separateParts()
          const inner = raw.get(name)!
          raw.delete(name)
          bytes = 0
          readZip(inner, add, expanded)
          if ([...raw.keys()].some((name) => notionPart.test(name))) separateParts()
        }
      } catch (e) {
        if (e instanceof Problem) throw e
        invalidZip()
      }
    } else await visit(source, info.isDirectory() ? '' : basename(source), 0)
  } catch (e) {
    if (e instanceof Problem) throw e
    if (!walked && !archived)
      throw new Problem(
        'missing_source',
        'The local source could not be opened. Check its path and permissions.',
        2
      )
    incomplete('One or more selected files could not be read.')
  }
  if (!archived && [...raw.keys()].some((name) => notionPart.test(name))) separateParts()
  const skippedOutputs = [...outputs].sort().map(safeImportLabel)
  if (!raw.size)
    throw new Problem('empty_source', 'No input files found.', 1, {
      hint: skippedOutputHint(skippedOutputs),
    })
  const files = new Map<string, Buffer>()
  const hash = createHash('sha256')
  for (const key of [...raw.keys()].sort()) {
    const body = raw.get(key)!
    hash.update(JSON.stringify([key, body.length])).update(body)
    files.set(key, body)
  }
  return { files, bytes, skipped, skippedOutputs, archived, fingerprint: hash.digest('hex') }
}

export function skippedOutputHint(paths: string[]) {
  if (!paths.length) return undefined
  return (
    'Skipped ' +
    paths.slice(0, 3).join(', ') +
    (paths.length > 3 ? ' and other output paths.' : '.') +
    ' If a skipped folder contains articles, unpack any ZIP and select that folder directly.'
  )
}
