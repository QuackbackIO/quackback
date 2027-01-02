/**
 * Re-embedding of help center articles on request: after AI was set up, the
 * embedding model changed, or an embedding call failed while saving. One job
 * per article, so a failed call is retried on its own.
 */
import {
  db,
  helpCenterArticles,
  helpCenterCategories,
  and,
  eq,
  inArray,
  isNull,
  sql,
} from '@/lib/server/db'
import { getOpenAI } from '@/lib/server/domains/ai/config'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { enqueueJobs, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { ConflictError } from '@/lib/shared/errors'
import type { KbArticleId } from '@quackback/ids'
import { generateArticleEmbedding } from './help-center-embedding.service'

/** The logical queue name. Matches the definition in `jobs/definitions.ts`. */
export const HELP_CENTER_REEMBED_QUEUE = 'help-center-reembed'

const REEMBED_JOB_ATTEMPTS = 3

export interface ReembedOptions {
  /** `missing` leaves out articles that already have an embedding. */
  scope?: 'all' | 'missing'
  articleIds?: KbArticleId[]
}

/**
 * Queue a new embedding for the selected articles. Deleted articles are left
 * out, and so is an article that is already waiting in the queue.
 */
export async function queueArticleReembed(
  options: ReembedOptions = {}
): Promise<{ queued: number }> {
  if (!getOpenAI() || !getEmbeddingModel()) {
    throw new ConflictError(
      'AI_EMBEDDINGS_NOT_CONFIGURED',
      'No AI embedding model is configured, so articles cannot be embedded'
    )
  }

  const articles = await db
    .select({ id: helpCenterArticles.id })
    .from(helpCenterArticles)
    .where(
      and(
        isNull(helpCenterArticles.deletedAt),
        options.scope === 'missing' ? isNull(helpCenterArticles.embedding) : undefined,
        options.articleIds ? inArray(helpCenterArticles.id, options.articleIds) : undefined
      )
    )

  const waiting = await db.execute(sql`
    SELECT payload->>'articleId' AS id FROM job_queue
    WHERE queue = ${HELP_CENTER_REEMBED_QUEUE} AND status = 'pending'
  `)
  const alreadyQueued = new Set(getExecuteRows<{ id: string }>(waiting).map((row) => row.id))

  const { inserted } = await enqueueJobs(
    articles
      .filter((article) => !alreadyQueued.has(article.id))
      .map((article) => ({
        queue: HELP_CENTER_REEMBED_QUEUE,
        payload: { articleId: article.id },
        maxAttempts: REEMBED_JOB_ATTEMPTS,
      }))
  )
  return { queued: inserted }
}

/** Embed one article from its current text. */
export async function runHelpCenterReembed(job: ClaimedJob): Promise<void> {
  const { articleId } = job.payload as { articleId: KbArticleId }
  const [article] = await db
    .select({
      title: helpCenterArticles.title,
      content: helpCenterArticles.content,
      categoryName: helpCenterCategories.name,
    })
    .from(helpCenterArticles)
    .innerJoin(helpCenterCategories, eq(helpCenterCategories.id, helpCenterArticles.categoryId))
    .where(and(eq(helpCenterArticles.id, articleId), isNull(helpCenterArticles.deletedAt)))
  if (!article) return

  const saved = await generateArticleEmbedding(
    articleId,
    article.title,
    article.content,
    article.categoryName
  )
  if (!saved) throw new Error(`No embedding was generated for article ${articleId}`)
}
