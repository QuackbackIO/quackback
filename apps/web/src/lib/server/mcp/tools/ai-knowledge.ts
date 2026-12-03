/**
 * Quackback AI knowledge tools: the documents and snippets the Agent (which
 * answers customers) and Copilot (which helps teammates) ground answers on.
 *
 * The same rule as the settings page and the REST routes
 * (domains/api/ai-knowledge.ts): reading takes either AI permission; changing
 * an item takes the AI permission of every assistant it is on now and every
 * assistant it is put on, held within the credential's scopes. A credential
 * without ai.customer.manage can never put anything in front of customers, or
 * change anything that is. Changes to an existing item are checked again
 * under its row lock.
 */
import { z } from 'zod'
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'
import type { AssistantDocumentId, AssistantSnippetId } from '@quackback/ids'
import { isValidTypeId } from '@quackback/ids'
import type { McpAuthContext } from '../types'
import type { PermissionKey } from '@/lib/shared/permissions'
import { AI_ANY_PERMISSIONS, holdsAnyAiPermission } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { formatBytes } from '@/lib/shared/files/file-types'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { DOCX_MIME_TYPE, sniffDocumentType } from '@/lib/shared/assistant/knowledge-documents'
import {
  aiCredentialPermissions,
  asKnowledgeDomainError,
  assertCredentialCanChangeAiItem,
  availabilityForNewItem,
  knowledgeDocumentView,
  knowledgeSnippetView,
  pageOf,
} from '@/lib/server/domains/api/ai-knowledge'
import { MCP_UPLOAD_MAX_BYTES } from './files'
import { textToDocx } from './text-docx'
import {
  registerTool,
  jsonResult,
  compactJsonResult,
  heldPermissions,
  READ_ONLY,
  WRITE,
  DESTRUCTIVE,
} from './helpers'

const UPLOAD_LIMIT = formatBytes(MCP_UPLOAD_MAX_BYTES)

/** Longest text upload_knowledge_document takes, in characters. */
export const KNOWLEDGE_TEXT_MAX_CHARS = 1_000_000

const availabilitySchema = z
  .object({
    agent: z.boolean().describe('The Agent may use it to answer customers'),
    copilot: z.boolean().describe('Copilot may use it to help teammates'),
  })
  .describe('Which assistants may use it')

const listSchema = {
  cursor: z.string().max(200).optional().describe('nextCursor from the previous page'),
  limit: z.number().int().min(1).max(100).optional().describe('Items per page (default 20)'),
}

function documentId(id: string): AssistantDocumentId {
  if (!isValidTypeId(id, 'assistant_document')) {
    throw new NotFoundError('NOT_FOUND', 'Document not found')
  }
  return id as AssistantDocumentId
}

function snippetId(id: string): AssistantSnippetId {
  if (!isValidTypeId(id, 'assistant_snippet')) {
    throw new NotFoundError('NOT_FOUND', 'Snippet not found')
  }
  return id as AssistantSnippetId
}

async function findDocument(id: AssistantDocumentId) {
  const { listAssistantDocuments } = await import('@/lib/server/domains/assistant/document-list')
  const [document] = await listAssistantDocuments(new Date(), id)
  if (!document) throw new NotFoundError('NOT_FOUND', 'Document not found')
  return document
}

async function findSnippet(id: AssistantSnippetId) {
  const { getSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
  const snippet = await getSnippet(id)
  if (!snippet) throw new NotFoundError('NOT_FOUND', 'Snippet not found')
  return snippet
}

export function registerAiKnowledgeTools(server: McpServer, auth: McpAuthContext) {
  /** The caller's permissions within its scopes: what the item rule checks. */
  const held = () => aiCredentialPermissions(heldPermissions(auth), auth.scopes)
  const change = (
    current: AssistantAvailability | null,
    next: AssistantAvailability | null
  ): void => assertCredentialCanChangeAiItem(held(), current, next)

  /**
   * No fixed permission: either AI permission admits a call, which a fixed
   * list cannot say, so `guard` checks it and names both when it refuses.
   */
  const anyAi = (): readonly PermissionKey[] => []

  /**
   * Run a handler behind the either-AI-permission check (a read needs only
   * the permission, its scope is the tool's; a write needs it within the
   * write scope), with document service refusals classified as client errors.
   */
  const guard =
    <TArgs>(kind: 'read' | 'write', run: (args: TArgs) => Promise<CallToolResult>) =>
    async (args: TArgs): Promise<CallToolResult> => {
      if (kind === 'read' && !holdsAnyAiPermission(heldPermissions(auth))) {
        throw new ForbiddenError(
          'FORBIDDEN',
          `Requires the ${AI_ANY_PERMISSIONS.map((p) => `'${p}'`).join(' or ')} permission`
        )
      }
      if (kind === 'write') change(null, null)
      try {
        return await run(args)
      } catch (err) {
        throw asKnowledgeDomainError(err)
      }
    }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  registerTool<{ cursor?: string; limit?: number }>(server, auth, {
    name: 'list_knowledge_documents',
    title: 'List AI knowledge documents',
    permissions: anyAi,
    description: `List the PDF and Word documents Quackback AI answers from, newest first. Each has its status (processing, ready or failed), a failure reason when it failed, and its availability: agent (answers customers) and copilot (helps teammates). Needs ai.customer.manage or ai.teammate.manage.
Examples: {}; {"limit":50}`,
    schema: listSchema,
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: guard('read', async ({ cursor, limit }) => {
      const { listAssistantDocuments } =
        await import('@/lib/server/domains/assistant/document-list')
      const page = pageOf(await listAssistantDocuments(), cursor, limit ?? 20, 'assistant_document')
      return compactJsonResult({
        documents: page.items.map(knowledgeDocumentView),
        nextCursor: page.cursor,
        hasMore: page.hasMore,
      })
    }),
  })

  registerTool<{ id: string }>(server, auth, {
    name: 'get_knowledge_document',
    title: 'Get an AI knowledge document',
    permissions: anyAi,
    description: `Get one knowledge document: its status, failure reason, size, pages and availability.
Example: {"id":"assistant_document_01h455vb4pex5vsknk084sn02q"}`,
    schema: { id: z.string().min(1).max(64) },
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: guard('read', async ({ id }) =>
      jsonResult(knowledgeDocumentView(await findDocument(documentId(id))))
    ),
  })

  registerTool<{
    name: string
    contentBase64?: string
    text?: string
    title?: string
    availability?: AssistantAvailability
    replace_id?: string
  }>(server, auth, {
    name: 'upload_knowledge_document',
    title: 'Upload an AI knowledge document',
    permissions: anyAi,
    description: `Add a document for Quackback AI to answer from, or replace one's file. Send either contentBase64 (a PDF or Word file, max ${UPLOAD_LIMIT} decoded) or text (plain text, saved as a Word document). The document is read in the background: it starts as processing; check it with get_knowledge_document. availability defaults to every assistant you manage; putting it on the Agent needs ai.customer.manage. With replace_id only the file is replaced: the document keeps its id, title and availability (title and availability are refused there; use update_knowledge_document). A ready document keeps answering from its current file while the new one is read: it stays ready with replacementFileName set, then takes the new file, or keeps the current one and says why in replacementFailure. For a larger file use the REST API (POST /api/v1/ai/documents, up to 50 MB).
Examples:
{"name":"refund-policy.pdf","contentBase64":"JVBERi0xLjQK..."}
{"name":"Shipping FAQ","text":"We ship worldwide.\\nOrders leave within 2 days.","availability":{"agent":true,"copilot":true}}`,
    schema: {
      name: z.string().min(1).max(255).describe('File name; for text, the document name'),
      contentBase64: z
        .string()
        .min(1)
        .optional()
        .describe(`A PDF or .docx file, base64-encoded (max ${UPLOAD_LIMIT} decoded)`),
      text: z
        .string()
        .min(1)
        .max(KNOWLEDGE_TEXT_MAX_CHARS)
        .optional()
        .describe('Plain text to save as a Word document, one paragraph per line'),
      title: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe('Defaults to the name. Not with replace_id'),
      availability: availabilitySchema.optional().describe('Not with replace_id'),
      replace_id: z.string().min(1).max(64).optional().describe('Replace this document’s file'),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard(
      'write',
      async ({ name, contentBase64, text, title, availability, replace_id }) => {
        if ((contentBase64 === undefined) === (text === undefined)) {
          throw new ValidationError('VALIDATION_ERROR', 'Send either contentBase64 or text.')
        }
        if (replace_id && (title !== undefined || availability !== undefined)) {
          throw new ValidationError(
            'VALIDATION_ERROR',
            'replace_id replaces the file only. Rename it or set its availability with update_knowledge_document.'
          )
        }
        const replaceId = replace_id ? documentId(replace_id) : undefined
        let target: AssistantAvailability
        if (replaceId) {
          const { getAssistantDocumentAvailability } =
            await import('@/lib/server/domains/assistant/document-availability')
          const current = await getAssistantDocumentAvailability(replaceId)
          if (!current) throw new NotFoundError('NOT_FOUND', 'Document not found')
          change(current, null)
          target = current
        } else {
          target = availabilityForNewItem(held(), availability)
          change(null, target)
        }

        let bytes: Uint8Array
        let fileName = name.trim()
        if (text !== undefined) {
          bytes = textToDocx(text)
          if (bytes.byteLength > MCP_UPLOAD_MAX_BYTES) {
            throw new ValidationError(
              'VALIDATION_ERROR',
              `The text makes a document of ${formatBytes(bytes.byteLength)}, max ${UPLOAD_LIMIT}. Send less text, or upload a file with the REST API (POST /api/v1/ai/documents).`
            )
          }
          if (!/\.docx$/i.test(fileName)) fileName = `${fileName}.docx`
        } else {
          bytes = new Uint8Array(Buffer.from(contentBase64 as string, 'base64'))
          if (bytes.byteLength > MCP_UPLOAD_MAX_BYTES) {
            throw new ValidationError(
              'VALIDATION_ERROR',
              `File is too large: ${formatBytes(bytes.byteLength)} decoded, max ${UPLOAD_LIMIT}. Upload larger files with the REST API (POST /api/v1/ai/documents).`
            )
          }
        }
        const mimeType = text !== undefined ? DOCX_MIME_TYPE : sniffDocumentType(bytes)
        if (!mimeType) {
          throw new ValidationError('VALIDATION_ERROR', 'Upload a PDF or Word document.')
        }

        const { createAssistantDocumentFromBytes } =
          await import('@/lib/server/domains/assistant/document.service')
        const staged = await createAssistantDocumentFromBytes({
          title: replaceId
            ? undefined
            : (title ?? (text !== undefined ? name.trim().slice(0, 200) : undefined)),
          fileName: fileName.slice(0, 255),
          mimeType,
          bytes,
          createdById: auth.principalId,
          availability: target,
          replaceId,
          authorize: (current) => change(current, null),
        })
        return jsonResult(knowledgeDocumentView(await findDocument(staged.id)))
      }
    ),
  })

  registerTool<{ id: string; title?: string; availability?: AssistantAvailability }>(server, auth, {
    name: 'update_knowledge_document',
    title: 'Rename an AI knowledge document or set its availability',
    permissions: anyAi,
    description: `Rename a knowledge document, set which assistants may use it, or both. Changing a document the Agent uses, or putting it on the Agent, needs ai.customer.manage; Copilot needs ai.teammate.manage.
Examples: {"id":"assistant_document_01h455vb4pex5vsknk084sn02q","title":"Refund policy 2026"}; {"id":"assistant_document_01h455vb4pex5vsknk084sn02q","availability":{"agent":false,"copilot":true}}`,
    schema: {
      id: z.string().min(1).max(64),
      title: z.string().trim().min(1).max(200).optional(),
      availability: availabilitySchema.optional(),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard('write', async ({ id, title, availability }) => {
      if (title === undefined && availability === undefined) {
        throw new ValidationError('VALIDATION_ERROR', 'Give a title, an availability, or both.')
      }
      const docId = documentId(id)
      const next = availability ?? null
      change(null, next)
      const { updateAssistantDocument } =
        await import('@/lib/server/domains/assistant/document-availability')
      // Title and availability in one write, checked under the row lock.
      await updateAssistantDocument(docId, { title, availability }, (current) =>
        change(current, next)
      )
      return jsonResult(knowledgeDocumentView(await findDocument(docId)))
    }),
  })

  registerTool<{ id: string }>(server, auth, {
    name: 'delete_knowledge_document',
    title: 'Delete an AI knowledge document',
    permissions: anyAi,
    description: `Delete a knowledge document. It leaves every assistant at once and cannot be restored. Deleting one the Agent uses needs ai.customer.manage.
Example: {"id":"assistant_document_01h455vb4pex5vsknk084sn02q"}`,
    schema: { id: z.string().min(1).max(64) },
    annotations: DESTRUCTIVE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard('write', async ({ id }) => {
      const docId = documentId(id)
      const { getAssistantDocumentAvailability } =
        await import('@/lib/server/domains/assistant/document-availability')
      const current = await getAssistantDocumentAvailability(docId)
      if (!current) throw new NotFoundError('NOT_FOUND', 'Document not found')
      change(current, null)
      const { deleteAssistantDocument } =
        await import('@/lib/server/domains/assistant/document.service')
      await deleteAssistantDocument(docId, (locked) => change(locked, null))
      return jsonResult({ id: docId, deleted: true })
    }),
  })

  // -------------------------------------------------------------------------
  // Snippets
  // -------------------------------------------------------------------------

  registerTool<{ cursor?: string; limit?: number }>(server, auth, {
    name: 'list_knowledge_snippets',
    title: 'List AI knowledge snippets',
    permissions: anyAi,
    description: `List the snippets (short Q&A or facts) Quackback AI answers from, newest first, enabled or not, each with its availability. Needs ai.customer.manage or ai.teammate.manage.
Examples: {}; {"limit":50}`,
    schema: listSchema,
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: guard('read', async ({ cursor, limit }) => {
      const { listSnippets } = await import('@/lib/server/domains/assistant/snippet.service')
      const page = pageOf(await listSnippets(), cursor, limit ?? 20, 'assistant_snippet')
      return compactJsonResult({
        snippets: page.items.map(knowledgeSnippetView),
        nextCursor: page.cursor,
        hasMore: page.hasMore,
      })
    }),
  })

  registerTool<{ id: string }>(server, auth, {
    name: 'get_knowledge_snippet',
    title: 'Get an AI knowledge snippet',
    permissions: anyAi,
    description: `Get one snippet with its content and availability.
Example: {"id":"assistant_snippet_01h455vb4pex5vsknk084sn02q"}`,
    schema: { id: z.string().min(1).max(64) },
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: guard('read', async ({ id }) =>
      jsonResult(knowledgeSnippetView(await findSnippet(snippetId(id))))
    ),
  })

  registerTool<{
    title: string
    content: string
    availability?: AssistantAvailability
    enabled?: boolean
  }>(server, auth, {
    name: 'create_knowledge_snippet',
    title: 'Create an AI knowledge snippet',
    permissions: anyAi,
    description: `Add a snippet: a short fact or Q&A Quackback AI answers from (title up to 120 characters, content up to 2,000). availability defaults to every assistant you manage; putting it on the Agent needs ai.customer.manage.
Examples: {"title":"Refund window","content":"Refunds are accepted within 30 days of purchase."}; {"title":"Escalation contact","content":"Escalate billing disputes to finance@acme.test.","availability":{"agent":false,"copilot":true}}`,
    schema: {
      title: z.string().trim().min(1).max(120),
      content: z.string().trim().min(1).max(2000),
      availability: availabilitySchema.optional(),
      enabled: z.boolean().optional().describe('Defaults to true'),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard('write', async ({ title, content, availability, enabled }) => {
      const target = availabilityForNewItem(held(), availability)
      change(null, target)
      const { createSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
      const snippet = await createSnippet({
        title,
        content,
        availability: target,
        enabled,
        createdById: auth.principalId,
      })
      return jsonResult(knowledgeSnippetView(snippet))
    }),
  })

  registerTool<{
    id: string
    title?: string
    content?: string
    availability?: AssistantAvailability
    enabled?: boolean
  }>(server, auth, {
    name: 'update_knowledge_snippet',
    title: 'Update an AI knowledge snippet',
    permissions: anyAi,
    description: `Change a snippet's title, content, availability or whether it is on. Changing a snippet the Agent uses, or putting it on the Agent, needs ai.customer.manage.
Examples: {"id":"assistant_snippet_01h455vb4pex5vsknk084sn02q","content":"Refunds are accepted within 60 days."}; {"id":"assistant_snippet_01h455vb4pex5vsknk084sn02q","availability":{"agent":true,"copilot":true}}`,
    schema: {
      id: z.string().min(1).max(64),
      title: z.string().trim().min(1).max(120).optional(),
      content: z.string().trim().min(1).max(2000).optional(),
      availability: availabilitySchema.optional(),
      enabled: z.boolean().optional(),
    },
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard('write', async ({ id, title, content, availability, enabled }) => {
      if ([title, content, availability, enabled].every((value) => value === undefined)) {
        throw new ValidationError(
          'VALIDATION_ERROR',
          'Give at least one of title, content, availability or enabled.'
        )
      }
      const sid = snippetId(id)
      const next = availability ?? null
      change(null, next)
      const { updateSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
      const snippet = await updateSnippet(
        sid,
        { title, content, availability, enabled },
        (current) => change(current, next)
      )
      if (!snippet) throw new NotFoundError('NOT_FOUND', 'Snippet not found')
      return jsonResult(knowledgeSnippetView(snippet))
    }),
  })

  registerTool<{ id: string }>(server, auth, {
    name: 'delete_knowledge_snippet',
    title: 'Delete an AI knowledge snippet',
    permissions: anyAi,
    description: `Delete a snippet. It cannot be restored. Deleting one the Agent uses needs ai.customer.manage.
Example: {"id":"assistant_snippet_01h455vb4pex5vsknk084sn02q"}`,
    schema: { id: z.string().min(1).max(64) },
    annotations: DESTRUCTIVE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: guard('write', async ({ id }) => {
      const sid = snippetId(id)
      change(null, null)
      await findSnippet(sid)
      const { deleteSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
      await deleteSnippet(sid, (current) => change(current, null))
      return jsonResult({ id: sid, deleted: true })
    }),
  })
}
