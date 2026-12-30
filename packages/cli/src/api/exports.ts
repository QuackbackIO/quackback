import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { confirm } from '../prompt'
import { yesOption, type Spec } from '../registry'
import {
  failure,
  object,
  positive,
  Problem,
  sanitize,
  usage,
  type Result,
  type Options,
} from '../result'
import { protocolError, uncertain, type Client } from './client'
import { target } from './plans'
import { isId, requireId } from './types'
import { catalog } from './catalog'

const createOp = 'POST /exports'
const fetchOp = 'GET /exports/{exportId}/download'
const grant = catalog.get(createOp)!.permission!
const fields = [
  'id',
  'status',
  'fileName',
  'sizeBytes',
  'createdAt',
  'finishedAt',
  'expiresAt',
  'sha256',
  'entityCounts',
]
const exists = () => new Problem('file_exists', 'Output already exists. Choose a new path.')
const invalid = () =>
  new Problem(
    'invalid_archive',
    'The archive was incomplete or damaged. Download it again to a new path.'
  )
const ioError = () =>
  new Problem(
    'output_failed',
    'Could not save a private archive. Check space and permissions on the destination.'
  )

async function unused(path: string) {
  if (!path.trim() || path === '-' || /[\u0000-\u001f]/.test(path))
    usage('Choose a new file with --out. Workspace exports cannot be printed to the terminal.')
  try {
    await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw ioError()
    try {
      if (!(await lstat(dirname(path))).isDirectory()) throw ioError()
    } catch {
      throw ioError()
    }
    return
  }
  throw exists()
}

function runDetails(value: unknown, id?: string) {
  if (
    !object(value) ||
    !isId(value.id, 'export_run') ||
    (id && id !== value.id) ||
    typeof value.status !== 'string' ||
    !['pending', 'running', 'completed', 'failed'].includes(value.status)
  )
    throw protocolError()
  const size = value.sizeBytes,
    hash = value.sha256
  if (
    value.status === 'completed' &&
    (!Number.isSafeInteger(size) ||
      Number(size) < 22 ||
      Number(size) > 2147483647 ||
      (hash !== null && (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))))
  )
    throw protocolError()
  const status = value.status
  return {
    id: value.id,
    status,
    size: size as number | null,
    hash: hash as string | null,
    data: Object.fromEntries(
      fields.filter((k) => Object.hasOwn(value, k)).map((k) => [k, value[k]])
    ),
  }
}

async function checkArchive(file: FileHandle, size: number) {
  // The workspace exporter writes a single-volume ZIP without a file comment.
  // Never unpack an archive in the context of the caller.
  const magic = Buffer.alloc(4),
    end = Buffer.alloc(22)
  if (
    (await file.read(magic, 0, 4, 0)).bytesRead !== 4 ||
    magic.readUInt32LE() !== 0x04034b50 ||
    (await file.read(end, 0, 22, size - 22)).bytesRead !== 22 ||
    end.readUInt32LE() !== 0x06054b50 ||
    end.readUInt32LE(4) !== 0 ||
    end.readUInt16LE(8) === 0 ||
    end.readUInt16LE(8) !== end.readUInt16LE(10) ||
    end.readUInt16LE(20) !== 0 ||
    end.readUInt32LE(12) + end.readUInt32LE(16) !== size - 22 ||
    (await file.read(magic, 0, 4, end.readUInt32LE(16))).bytesRead !== 4 ||
    magic.readUInt32LE() !== 0x02014b50
  )
    throw invalid()
}

async function receive(client: Client, path: string, run: ReturnType<typeof runDetails>) {
  const size = run.size!
  const temp = join(dirname(path), '.quackback-' + randomUUID() + '.part')
  let created = false
  try {
    const file = await open(temp, 'wx+', 0o600)
    created = true
    const hash = createHash('sha256')
    let actual = 0
    try {
      const response = await client.download('/exports/' + run.id + '/download')
      const reader = response.body!.getReader()
      try {
        const length = response.headers.get('content-length')
        if (length !== null && length !== String(size)) throw invalid()
        for (;;) {
          const { done, value } = await reader.read().catch(() => {
            throw invalid()
          })
          if (done) break
          actual += value.byteLength
          if (actual > size) throw invalid()
          hash.update(value)
          await file.writeFile(value)
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      if (actual !== size) throw invalid()
      await checkArchive(file, size)
      await file.sync()
    } finally {
      await file.close()
    }
    const sha256 = hash.digest('hex')
    if (run.hash !== null && sha256 !== run.hash) throw invalid()
    // A same-directory link publishes the completed file atomically, without
    // replacing a file or following a symlink created during the download.
    await link(temp, path)
    return { path, sha256, checksumVerified: run.hash !== null }
  } catch (error) {
    if (error instanceof Problem) throw error
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw exists()
    throw ioError()
  } finally {
    if (created) await unlink(temp).catch(() => {})
  }
}

async function runExport(
  action: 'start' | 'workspace' | 'download',
  args: string[],
  opts: Options
): Promise<Result> {
  const isNew = action !== 'download',
    save = action !== 'start'
  const id = isNew ? undefined : requireId(args[0]!, 'export_run', 'export ID')
  const wait =
    opts.wait === '0' ? 0 : positive(opts.wait, action === 'workspace' ? 300 : 0, 3600, 'wait')
  if (save) {
    if (!opts.out) usage('Choose a new archive with --out <file.zip>.')
    await unused(opts.out)
  }
  const { client, destination, me } = await target(opts)
  const scope = isNew ? 'write:exports' : 'read:exports'
  if (
    me.keyKind !== 'personal' ||
    !me.scopePrincipalId ||
    !me.capabilities[isNew ? 'exportCreate' : 'exportRead']
  )
    throw new Problem(
      'export_access_required',
      'Choose a personal key with ' +
        scope +
        ' and a teammate allowed to export every included data type.',
      1,
      {
        hint: `Run quackback access explain exports ${action}${client.profileFlag} to inspect this key.`,
      }
    )
  let run: ReturnType<typeof runDetails>
  if (isNew) {
    await confirm(
      {
        action: 'Start a workspace export',
        resource: destination.workspaceId,
        summary: [
          'Workspace  ' + destination.origin + ' · ' + destination.workspaceId,
          ...(save ? ['Save to    ' + sanitize(opts.out)] : []),
        ].join('\n'),
      },
      opts,
      client,
      [
        'The workspace archive includes private notes, messages and personal data.',
        'The archive will be available for seven days after it finishes.',
      ]
    )
    try {
      const { data } = await client.request('/exports', {
        method: 'POST',
        body: { workspaceId: destination.workspaceId },
      })
      try {
        run = runDetails(data)
      } catch {
        throw uncertain()
      }
    } catch (error) {
      const cause = failure(error)
      if (cause.exit !== 12) throw cause
      return {
        data: null,
        meta: destination,
        exit: 12,
        error: {
          ...cause.toJSON(),
          hint: `Run quackback exports list${client.profileFlag} before starting another run.`,
        },
      }
    }
  } else {
    run = runDetails((await client.request('/exports/' + id)).data, id)
  }
  const resume = () =>
    `Continue with quackback exports download ${run.id} --out workspace.zip --wait 300${client.profileFlag}`
  try {
    const deadline = Date.now() + wait * 1000
    while (save && ['pending', 'running'].includes(run.status)) {
      const remain = deadline - Date.now()
      if (remain <= 0)
        return {
          data: run.data,
          meta: { ...destination, complete: false },
          exit: 11,
          error: {
            code: 'export_pending',
            message: 'The archive is still being prepared.',
            retryable: true,
            hint: resume(),
          },
        }
      await delay(Math.min(2000, Math.max(100, Math.floor(remain / 2))))
      if (Date.now() >= deadline) continue
      run = runDetails((await client.request('/exports/' + run.id, { deadline })).data, run.id)
    }
    if (run.status === 'failed')
      throw new Problem(
        'export_failed',
        'The export worker could not finish this archive. Review the run in the workspace.'
      )
    if (!save)
      return {
        data: run.data,
        meta: destination,
        human: 'Export requested · ' + run.id + '\n' + resume(),
      }
    const file = await receive(client, opts.out!, run)
    return {
      data: { ...run.data, ...file },
      meta: { ...destination, complete: true },
      human:
        'Saved ' +
        sanitize(file.path) +
        ' · ' +
        run.size +
        ' bytes\nSHA-256  ' +
        file.sha256 +
        (file.checksumVerified ? ' (verified)' : ' (legacy archive, no server checksum)'),
    }
  } catch (error) {
    const cause = failure(error)
    return {
      data: run.data,
      exit: cause.exit,
      meta: { ...destination, complete: false },
      error: {
        ...cause.toJSON(),
        hint:
          cause.details.hint ??
          `Run quackback exports get ${run.id}${client.profileFlag} before starting another export.`,
      },
    }
  }
}
export function exportCommands(): Spec[] {
  const wait: ['--wait <seconds>', string] = [
    '--wait <seconds>',
    'Wait up to 3,600 seconds for the export worker',
  ]
  const out: ['--out <file.zip>', string] = [
    '--out <file.zip>',
    'New private path for the ZIP archive (required)',
  ]
  return [
    {
      path: 'exports workspace',
      effect: 'write',
      description:
        'Request and download a private workspace ZIP (waits up to 300 seconds by default)',
      scope: 'write:exports',
      permission: grant,
      keywords: 'backup migrate data full archive',
      options: [out, wait, yesOption],
      fields: [...fields, 'path', 'checksumVerified'],
      example: 'quackback exports workspace --out workspace.zip --profile work --yes',
      run: (args, opts) => runExport('workspace', args, opts),
    },
    {
      path: 'exports start',
      effect: 'write',
      operation: createOp,
      description: 'Queue a workspace export and return its ID',
      scope: 'write:exports',
      permission: grant,
      options: [yesOption],
      fields,
      example: 'quackback exports start --profile work --yes',
      run: (args, opts) => runExport('start', args, opts),
    },
    {
      path: 'exports download',
      args: '<export-id>',
      effect: 'read',
      operation: fetchOp,
      description: 'Download a workspace ZIP and verify its size and available checksum',
      scope: 'read:exports',
      permission: grant,
      options: [out, wait],
      fields: [...fields, 'path', 'checksumVerified'],
      example: 'quackback exports download "$EXPORT_ID" --out workspace.zip --wait 60',
      run: (args, opts) => runExport('download', args, opts),
    },
  ]
}
