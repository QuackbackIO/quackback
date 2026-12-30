import { lstat } from 'node:fs/promises'
import { readJson } from '../files'
import { object, Problem, usage, type Options, type RecordData } from '../result'
import { connect } from './profiles'
import type { Client } from './client'
import { verified } from './identity'
import { isId } from './types'

export type Target = { origin: string; workspaceId: string }

export async function target(opts: Options, expected?: Target, deadline?: number) {
  return verifyTarget(await connect(opts), expected, deadline)
}

export async function verifyTarget(client: Client, expected?: Target, deadline?: number) {
  if (expected && client.origin !== expected.origin)
    throw new Problem(
      'wrong_workspace',
      'The selected origin differs from the reviewed destination.'
    )
  const me = await verified(client, deadline)
  if (expected && me.workspaceId !== expected.workspaceId)
    throw new Problem(
      'wrong_workspace',
      'The selected workspace differs from the reviewed destination.'
    )
  return { client, me, destination: { origin: client.origin, workspaceId: me.workspaceId } }
}

export function validTarget(value: unknown): value is Target {
  return object(value) && typeof value.origin === 'string' && isId(value.workspaceId, 'workspace')
}

export async function readArtifact(path: string, kind: string, cap?: number): Promise<RecordData> {
  const info = await lstat(path).catch(() => null)
  if (!info) usage('No readable file at that path. Check the file name and folder.')
  if (!info.isFile()) usage('Supply a regular file from a trusted, reviewed run.')
  if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0))
    throw new Problem(
      'unsafe_file',
      'Use a plan owned by the current user that nobody else can modify.'
    )
  const value = await readJson(path, cap)
  if (
    !object(value) ||
    value.kind !== kind ||
    value.version !== 1 ||
    !validTarget(value.destination)
  )
    usage('Invalid artifact type, destination or version. Create a new plan.')
  return value
}
