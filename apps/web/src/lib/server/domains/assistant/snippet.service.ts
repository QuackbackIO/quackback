/**
 * Snippets — short, private facts an admin curates for Quackback AI to ground
 * answers on, alongside the knowledge base and (when enabled) feedback
 * posts. Unlike a guidance rule (which steers HOW Quackback AI answers), a snippet
 * IS an answerable fact, retrieved the same way a KB article is
 * (`snippets-retrieval.ts`). Pure CRUD plus embed-on-write: creating a
 * snippet, or changing its title/content, (re)generates its embedding from
 * `title + '\n' + content` via the shared embedding service. Embedding is
 * synchronous (this is an admin-latency path, not a hot one) but never
 * blocks the write — a generation failure is caught and logged, leaving the
 * row saved with a null embedding rather than failing the CRUD call.
 *
 * Availability: a snippet is on the Agent, Copilot, both or neither. Writes
 * set both flags and keep the legacy `audience` a never-wider mirror of them
 * (`snippetAudienceFromAvailability`); a row from before the flags reads its
 * availability from `audience` (`snippetAvailability`).
 */
import { db, eq, desc, sql, assistantSnippets, type AssistantSnippet } from '@/lib/server/db'
import type { AssistantSnippetId, PrincipalId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import {
  snippetAudienceFromAvailability,
  snippetAvailability,
  type AssistantAvailability,
} from '@/lib/shared/assistant/availability'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'assistant-snippets' })

const TITLE_MAX_LENGTH = 120
const CONTENT_MAX_LENGTH = 2000

export interface SnippetInput {
  title: string
  content: string
  availability: AssistantAvailability
  enabled?: boolean
}

/** A stored snippet with the assistants it is available to resolved. */
export type AssistantSnippetWithAvailability = AssistantSnippet & {
  availability: AssistantAvailability
}

/** Checks the caller may change a snippet available to `current`; throws to refuse. */
export type SnippetAuthorizer = (current: AssistantAvailability) => void

function withAvailability(row: AssistantSnippet): AssistantSnippetWithAvailability {
  return { ...row, availability: snippetAvailability(row) }
}

function availabilityColumns(availability: AssistantAvailability) {
  return {
    availableToAgent: availability.agent,
    availableToCopilot: availability.copilot,
    audience: snippetAudienceFromAvailability(availability),
  }
}

function validateSnippetInput(input: Partial<SnippetInput>): void {
  if (input.title !== undefined) {
    const title = input.title.trim()
    if (!title) throw new ValidationError('VALIDATION_ERROR', 'Title is required')
    if (title.length > TITLE_MAX_LENGTH) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        `Title must be ${TITLE_MAX_LENGTH} characters or fewer`
      )
    }
  }
  if (input.content !== undefined) {
    const content = input.content.trim()
    if (!content) throw new ValidationError('VALIDATION_ERROR', 'Content is required')
    if (content.length > CONTENT_MAX_LENGTH) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        `Content must be ${CONTENT_MAX_LENGTH} characters or fewer`
      )
    }
  }
}

/**
 * (Re)generate a snippet's embedding from its title + content and persist it,
 * in a dedicated update call — mirrors `generateArticleEmbedding` (help
 * center) rather than folding the vector into the plain-field patch. Never
 * throws: a provider failure (or no configured embedding model) is logged
 * and the caller's row is left as-is (embedding stays whatever it was,
 * typically null on create).
 */
async function embedSnippet(
  id: AssistantSnippetId,
  title: string,
  content: string
): Promise<AssistantSnippet | null> {
  try {
    const vector = await generateEmbedding(`${title}\n${content}`, {
      pipelineStep: 'assistant_snippet_embedding',
    })
    if (!vector) return null
    const vectorStr = `[${vector.join(',')}]`
    const [row] = await db
      .update(assistantSnippets)
      .set({
        embedding: sql<number[]>`${vectorStr}::vector`,
        embeddingModel: getEmbeddingModel() ?? 'unknown',
        embeddingUpdatedAt: new Date(),
      })
      .where(eq(assistantSnippets.id, id))
      .returning()
    return row ?? null
  } catch (error) {
    log.error({ err: error, snippet_id: id }, 'snippet embedding generation failed')
    return null
  }
}

export async function createSnippet(
  input: SnippetInput & { createdById?: PrincipalId }
): Promise<AssistantSnippetWithAvailability> {
  validateSnippetInput(input)
  const [row] = await db
    .insert(assistantSnippets)
    .values({
      title: input.title.trim(),
      content: input.content.trim(),
      ...availabilityColumns(input.availability),
      enabled: input.enabled ?? true,
      createdById: input.createdById ?? null,
    })
    .returning()
  const embedded = await embedSnippet(row.id, row.title, row.content)
  return withAvailability(embedded ?? row)
}

/** All snippets, enabled or not — the admin list shows every snippet. */
export async function listSnippets(): Promise<AssistantSnippetWithAvailability[]> {
  const rows = await db
    .select()
    .from(assistantSnippets)
    .orderBy(desc(assistantSnippets.createdAt), desc(assistantSnippets.id))
  return rows.map(withAvailability)
}

/** One snippet, or null. */
export async function getSnippet(
  id: AssistantSnippetId
): Promise<AssistantSnippetWithAvailability | null> {
  const [row] = await db.select().from(assistantSnippets).where(eq(assistantSnippets.id, id))
  return row ? withAvailability(row) : null
}

/**
 * Update a snippet. `authorize` sees its current availability, read under a
 * row lock in the same transaction as the write.
 */
export async function updateSnippet(
  id: AssistantSnippetId,
  patch: Partial<SnippetInput>,
  authorize?: SnippetAuthorizer
): Promise<AssistantSnippetWithAvailability | null> {
  validateSnippetInput(patch)
  const values: Partial<typeof assistantSnippets.$inferInsert> = { updatedAt: new Date() }
  if (patch.title !== undefined) values.title = patch.title.trim()
  if (patch.content !== undefined) values.content = patch.content.trim()
  if (patch.availability !== undefined)
    Object.assign(values, availabilityColumns(patch.availability))
  if (patch.enabled !== undefined) values.enabled = patch.enabled

  const row = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(assistantSnippets)
      .where(eq(assistantSnippets.id, id))
      .for('update')
    if (!current) return null
    authorize?.(snippetAvailability(current))
    const [updated] = await tx
      .update(assistantSnippets)
      .set(values)
      .where(eq(assistantSnippets.id, id))
      .returning()
    return updated ? { updated, textChanged: textChanged(current, updated) } : null
  })
  if (!row) return null

  // Embedding waits on the model, so a save that only moves the switches
  // (the dialog always sends the words) skips it unless none is stored yet.
  const { updated } = row
  if (row.textChanged || updated.embedding === null) {
    const embedded = await embedSnippet(updated.id, updated.title, updated.content)
    return withAvailability(embedded ?? updated)
  }
  return withAvailability(updated)
}

function textChanged(
  before: Pick<AssistantSnippet, 'title' | 'content'>,
  after: Pick<AssistantSnippet, 'title' | 'content'>
): boolean {
  return before.title !== after.title || before.content !== after.content
}

/** Delete a snippet. `authorize` sees its current availability, under a row lock. */
export async function deleteSnippet(
  id: AssistantSnippetId,
  authorize?: SnippetAuthorizer
): Promise<void> {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(assistantSnippets)
      .where(eq(assistantSnippets.id, id))
      .for('update')
    if (!current) return
    authorize?.(snippetAvailability(current))
    await tx.delete(assistantSnippets).where(eq(assistantSnippets.id, id))
  })
}
