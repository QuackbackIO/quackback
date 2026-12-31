import { createFileRoute } from '@tanstack/react-router'
import { serviceActorFromApiAuth } from '@/lib/server/domains/api/service-actor'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { badRequestResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { db, posts, boards } from '@/lib/server/db'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { postViewFilter } from '@/lib/server/policy/posts'
import { appJsonResponse, preflightResponse, withCors } from '@/lib/server/integrations/apps/cors'

export const Route = createFileRoute('/api/v1/apps/suggest')({
  server: {
    handlers: {
      OPTIONS: () => preflightResponse(),

      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })
          const url = new URL(request.url)
          const text = url.searchParams.get('text')?.trim()
          const limit = Math.min(Number(url.searchParams.get('limit')) || 5, 20)

          if (!text) {
            return withCors(badRequestResponse('text parameter is required'))
          }

          // Team-level actor so the suggest fallback uses
          // postViewFilter with team scope (otherwise the call
          // defaults to ANONYMOUS_ACTOR and team callers see only
          // public-board posts — wrong direction).
          const actor = serviceActorFromApiAuth(auth)

          const { generateEmbedding } =
            await import('@/lib/server/domains/embeddings/embedding.service')

          const embedding = await generateEmbedding(text)

          if (!embedding) {
            // AI not configured - fall back to text search
            const { listPublicPosts } = await import('@/lib/server/domains/posts/post.public')
            const result = await listPublicPosts({
              search: text.slice(0, 100),
              sort: 'top',
              limit,
              page: 1,
              actor,
            })
            const resultPosts = result.items.map((p) => ({
              id: p.id,
              title: p.title,
              voteCount: p.voteCount,
              similarity: null,
              board: { name: p.board?.name ?? '' },
            }))
            return appJsonResponse({ posts: resultPosts })
          }

          // Vector similarity search across all boards
          const vectorStr = `[${embedding.join(',')}]`
          const minSimilarity = 0.5

          const similar = await db
            .select({
              id: posts.id,
              title: posts.title,
              voteCount: posts.voteCount,
              similarity: sql<number>`1 - (${posts.embedding} <=> ${vectorStr}::vector)`.as(
                'similarity'
              ),
              boardName: boards.name,
            })
            .from(posts)
            .innerJoin(boards, eq(boards.id, posts.boardId))
            .where(
              and(
                // Like the text search above, leave out a post that was merged into
                // another, or whose board was deleted.
                postViewFilter(actor),
                isNull(boards.deletedAt),
                isNull(posts.canonicalPostId),
                isNull(posts.deletedAt),
                sql`${posts.embedding} IS NOT NULL`,
                sql`1 - (${posts.embedding} <=> ${vectorStr}::vector) >= ${minSimilarity}`
              )
            )
            // Order by the bare distance operator (ascending, nearest first) so
            // the HNSW index on posts.embedding can be used for the sort.
            // `ORDER BY 1 - distance DESC` cannot use the index.
            .orderBy(asc(sql`${posts.embedding} <=> ${vectorStr}::vector`))
            .limit(limit)

          const resultPosts = similar.map((p) => ({
            id: p.id,
            title: p.title,
            voteCount: p.voteCount,
            similarity: Math.round(Number(p.similarity) * 100) / 100,
            board: { name: p.boardName ?? '' },
          }))

          return appJsonResponse({ posts: resultPosts })
        } catch (error) {
          return withCors(handleDomainError(error))
        }
      },
    },
  },
})
