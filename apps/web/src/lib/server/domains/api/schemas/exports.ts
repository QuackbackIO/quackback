import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema as id } from '../openapi'
import { resource } from './resource'
import { conflictErrors, errorResponses, PreconditionErrorSchema } from './errors'
import { NotFoundErrorSchema } from './common'
import { exportRequest } from '../export-contract'
import { WORKSPACE_EXPORT_PERMISSIONS } from '@/lib/shared/workspace-export-access'

const run = z.object({
  id,
  status: z.enum(['pending', 'running', 'completed', 'failed']),
  fileName: z.string(),
  sizeBytes: z.number().int().nullable(),
  sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  entityCounts: z.record(z.string(), z.number().int()).nullable(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
})
const needs =
  '. The personal key and its creator need all of these permissions. ' +
  WORKSPACE_EXPORT_PERMISSIONS.join(', ') +
  '.'
const read = 'Requires read:exports' + needs
resource('/exports', 'Exports', {
  get: { summary: 'List the last 20 workspace exports', data: z.array(run), description: read },
  post: {
    summary: 'Start a workspace ZIP export',
    description:
      'Requires write:exports' +
      needs +
      ' The archive includes personal data and private messages. A worker prepares the file asynchronously. A completed archive expires after seven days.',
    created: true,
    body: exportRequest,
    errors: {
      ...conflictErrors('EXPORT_ACTIVE'),
      412: {
        description: 'The workspace ID does not match the workspace for this key.',
        content: {
          'application/json': {
            schema: PreconditionErrorSchema.extend({
              error: PreconditionErrorSchema.shape.error.extend({
                code: z.literal('WRONG_WORKSPACE'),
              }),
            }),
          },
        },
      },
    },
    data: run,
  },
})
resource('/exports/{exportId}', 'Exports', {
  get: { summary: 'Check export progress, expiry and file size', description: read, data: run },
})
registerPath('/exports/{exportId}/download', {
  get: {
    tags: ['Exports'],
    summary: 'Download a completed workspace archive',
    description: read,
    requestParams: { path: z.object({ exportId: id }) },
    responses: {
      200: {
        description: 'Private ZIP archive',
        content: { 'application/zip': { schema: z.string().meta({ format: 'binary' }) } },
      },
      ...errorResponses(400, 403),
      404: {
        description: 'The export does not exist or its download has expired.',
        content: {
          'application/json': {
            schema: NotFoundErrorSchema.extend({
              error: NotFoundErrorSchema.shape.error.extend({
                code: z.enum(['NOT_FOUND', 'EXPORT_EXPIRED']),
              }),
            }),
          },
        },
      },
      ...conflictErrors('EXPORT_NOT_READY', 'EXPORT_INVALID'),
    },
  },
})
