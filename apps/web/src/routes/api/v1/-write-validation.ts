/**
 * Shared request-body pieces for the `/api/v1` write routes (tickets +
 * conversations). Route-local (`-` prefix keeps it out of the TanStack route
 * tree) and mirrors the server-fn wire shapes in `functions/tickets.ts` /
 * `functions/conversation.ts` so a client codes against one contract regardless
 * of transport. The per-domain `-validation.ts` files re-export from here and
 * add only what is unique to their surface (e.g. the conversation status enum).
 */
import { z } from 'zod'
import { CONVERSATION_PRIORITIES } from '@/lib/shared/db-types'
import { MAX_OWNER_ATTACHMENTS } from '@/lib/shared/files/file-types'
import { markdownToTiptapJson } from '@/lib/server/markdown-tiptap'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'

export const priorityEnum = z.enum(CONVERSATION_PRIORITIES)

/** A reply/note markdown body (1..4000 chars). */
export const messageContentSchema = z.string().min(1).max(4000)

/**
 * A single image/file attachment ref, either a stored file by id (the
 * documented flow: `POST /files` first, then attach the result here) or a
 * legacy trusted URL. The service re-validates both shapes — count, the
 * fileId's ownership, or the URL's trust and size — so this only shapes the
 * wire payload (matches `functions/tickets.ts`). `url`/`size` are required
 * only for the legacy shape: when `fileId` is given the service rebuilds
 * every field (url, name, contentType, size) from the stored row, so nothing
 * else on the wire is trusted.
 */
export const attachmentSchema = z
  .object({
    fileId: z
      .string()
      .regex(/^file_/, 'fileId must be a file ID (starts with "file_")')
      .optional(),
    url: z.string().optional(),
    name: z.string().optional(),
    contentType: z.string().optional(),
    size: z.number().optional(),
  })
  .refine((a) => !!a.fileId || !!a.url, {
    message: 'Provide either fileId (from POST /files) or url',
  })

export const attachmentsSchema = z.array(attachmentSchema).optional()

/**
 * The files a post or a comment carries: stored files by id, nothing else
 * (`POST /files` first). The whole set on an update: omitted leaves the files
 * alone, `[]` clears them. The service checks each file, and the count again.
 */
export const writeAttachmentsSchema = z
  .array(
    z.object({
      fileId: z.string().regex(/^file_/, 'fileId must be a file ID (starts with "file_")'),
    })
  )
  .max(MAX_OWNER_ATTACHMENTS, `Too many attachments (max ${MAX_OWNER_ATTACHMENTS})`)

/**
 * Cast a parsed wire attachment list to the domain shape. `name`/`contentType`
 * are optional on the wire but the service's `validateAttachments` fills/normalizes
 * them, so the cast mirrors `functions/tickets.ts`'s own handoff.
 */
export function toAttachments(
  parsed: z.infer<typeof attachmentsSchema>
): ConversationAttachment[] | undefined {
  return parsed as ConversationAttachment[] | undefined
}

/**
 * Parse caller markdown into a sanitized TipTap doc — the same derivation the
 * MCP write tools use (`sanitizeTiptapContent(markdownToTiptapJson(md))`). The
 * ticket/conversation domains sanitize a doc but never derive one from markdown
 * themselves, so every markdown-accepting entry point converts before calling
 * the service. Lets the admin inbox render richly while the stored doc matches
 * what the widget/admin produce (D3).
 */
export function markdownToSanitizedJson(markdown: string) {
  return sanitizeTiptapContent(markdownToTiptapJson(markdown))
}
