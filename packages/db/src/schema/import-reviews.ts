import { pgTable, text, jsonb, foreignKey } from 'drizzle-orm/pg-core'
import { typeIdColumn } from '@quackback/ids/drizzle'
import { importRuns } from './import-runs'

// Only completed reviews live here. The expiring, encrypted source payload
// belongs in the workspace KV store. Never retain customer text in a receipt.
export const importRunReviews = pgTable(
  'import_run_reviews',
  {
    runId: typeIdColumn('import_run')('run_id').primaryKey(),
    summary: jsonb('summary').notNull(),
    items: jsonb('items')
      .$type<
        Array<{
          key: string
          action: 'created' | 'unchanged' | 'updated'
          historicalVotes?: number
          targetDigest?: string
        }>
      >()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: 'import_run_reviews_run_fk',
      columns: [table.runId],
      foreignColumns: [importRuns.id],
    }).onDelete('cascade'),
  ]
)

// Hash the workspace, source account, kind and upstream ID together. Keep
// the mapping even after target deletion, so reruns can flag a missing target
// instead of silently recreating something that was deliberately removed.
export const importRecordLinks = pgTable('import_record_links', {
  sourceKey: text('source_key').primaryKey(),
  kind: text('kind', { enum: ['post', 'article'] }).notNull(),
  targetId: text('target_id').notNull(),
  inputDigest: text('input_digest').notNull(),
  // A single SHA-256 until the first reviewed update. From then on a pair
  // (first:latest) keeps old receipts verifiable without rewriting history.
  targetDigest: text('target_digest').notNull(),
})
