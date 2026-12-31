/**
 * Files API Schema Registrations
 *
 * One route, POST /files: upload a file (its raw bytes, not multipart) so it
 * can be attached by `fileId` to a conversation reply or note, a ticket, a
 * post or a comment. This is the first step of the documented attachment
 * flow (upload, then reference the returned `fileId` on the write request
 * body), which is why the write schemas point their own attachment examples
 * at the file this route returns rather than at an arbitrary URL the server
 * would refuse to trust.
 *
 * Also the shared Attachment component: a file as a post or a comment
 * returns it, and the `{ fileId }` reference they take on a write.
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, createItemResponseSchema } from '../openapi'
import { TimestampSchema, UnauthorizedErrorSchema, ValidationErrorSchema } from './common'
import { ForbiddenErrorSchema } from './errors'

/** A file on a post or a comment, as every read returns it. */
export const AttachmentSchema = z
  .object({
    fileId: TypeIdSchema.meta({ example: 'file_01h455vb4pex5vsknk084sn02q' }),
    name: z.string().meta({ example: 'diagnostics.txt' }),
    contentType: z.string().meta({ example: 'text/plain' }),
    size: z.number().meta({ description: 'Size in bytes', example: 48213 }),
    family: z
      .string()
      .meta({ description: 'File family (image, pdf, text, document, ...)', example: 'text' }),
    url: z.string().meta({
      description:
        'Stable link to the file, relative to the workspace address. It does not expire. ' +
        'Each request is checked against the post it belongs to and answered with a redirect ' +
        'to a short-lived download link: send the same Bearer key (it needs post.view_private ' +
        'for a post that is not public), and follow the redirect. Add `?download=1` to force a download.',
      example: '/api/files/post/post_01h455vb4pex5vsknk084sn02q/file_01h455vb4pex5vsknk084sn02q',
    }),
  })
  .meta({ id: 'Attachment', description: 'A file attached to a post or a comment' })

/** The files a post or a comment carries, on a write: uploaded files, by id. */
export const AttachmentRefsSchema = z
  .array(
    z.object({
      fileId: TypeIdSchema.meta({
        description: 'Id returned by POST /files',
        example: 'file_01h455vb4pex5vsknk084sn02q',
      }),
    })
  )
  .max(10)

export const FileSchema = z.object({
  fileId: TypeIdSchema.meta({ example: 'file_01h455vb4pex5vsknk084sn02q' }),
  url: z.string().meta({
    description:
      'A temporary preview link for checking the upload. Do not store or share it: it stops ' +
      'working once the file is attached to a post or a comment, and expires otherwise. ' +
      'Attach the file by its fileId, and read it back through the attachment url.',
    example: '/api/storage/files/01h455vb4pex5vsknk084sn02q?read=eyJhbGciOiJIUzI1NiJ9',
  }),
  name: z.string().meta({ example: 'invoice.pdf' }),
  contentType: z.string().meta({ example: 'application/pdf' }),
  size: z.number().meta({ description: 'Size in bytes', example: 48213 }),
  family: z
    .string()
    .meta({ description: 'File family (image, pdf, document, ...)', example: 'pdf' }),
  expiresAt: TimestampSchema.meta({
    description:
      'When the file is removed if nothing has attached it by then: 24 hours after the upload',
  }),
})

function uploadError(code: 'INTERNAL_ERROR' | 'SERVICE_UNAVAILABLE') {
  return z.object({
    error: z.object({
      code: z.literal(code),
      message: z.string(),
      requestId: z.string().optional(),
    }),
  })
}

registerPath('/files', {
  post: {
    tags: ['Files'],
    summary: 'Upload a file',
    description:
      'Upload a file so it can be attached to a conversation reply or note, a ticket, a post ' +
      'or a comment. Send the raw file bytes as the request body (not multipart/form-data) ' +
      'and the file name as the `name` query parameter. The key needs any one of ' +
      'conversation.reply, ticket.create, post.create, post.edit, comment.moderate or ' +
      'comment.edit.\n\n' +
      '**Attachments.** Attaching a file takes two steps. First upload it here: the response ' +
      'carries a `fileId`. Then set `attachments: [{ fileId }]` on the request that creates ' +
      'or updates the reply, note, ticket, post or comment. An uploaded file waits 24 hours ' +
      'to be attached (`expiresAt`); after that it is removed, and attaching it answers ' +
      '`FILE_EXPIRED`: upload it again. Once a post or a comment carries a file, the file is ' +
      'kept for as long as that post or comment is, and is returned in its `attachments` ' +
      'with a stable `url`. That url never expires, and every request for it is checked: it ' +
      'answers a reader who may see the post, with a redirect to a short-lived download ' +
      'link, and nobody else. Do not put the upload response `url` in post or comment text: ' +
      'it is a temporary preview.',
    parameters: [
      {
        name: 'name',
        in: 'query',
        required: true,
        schema: { type: 'string' },
        description: 'File name, including its extension',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/octet-stream': {
          schema: { type: 'string', format: 'binary' },
        },
      },
    },
    responses: {
      201: {
        description: 'File uploaded',
        content: {
          'application/json': { schema: createItemResponseSchema(FileSchema, 'Uploaded file') },
        },
      },
      400: {
        description: 'Missing file name, or an empty body',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
      403: {
        description: 'The key holds none of the permissions an upload needs',
        content: { 'application/json': { schema: ForbiddenErrorSchema } },
      },
      413: {
        description: 'File too large for its type',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      415: {
        description: 'File type not allowed',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      500: {
        description: 'The upload failed',
        content: { 'application/json': { schema: uploadError('INTERNAL_ERROR') } },
      },
      503: {
        description: 'File storage is unavailable',
        content: { 'application/json': { schema: uploadError('SERVICE_UNAVAILABLE') } },
      },
    },
  },
})
