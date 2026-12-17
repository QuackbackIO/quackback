import { createHash } from 'node:crypto'
import { createId, type ImportRunId } from '@quackback/ids'
import { db } from '@/lib/server/db'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { createImportRun, getImportRun } from './import-run.service'
import { enqueueImportCommitJob } from './import-queue'
import type { ImportInput } from './types'

/** The run, its queue entry and the receipt for this review either all
 * commit or all roll back. A fresh review of the same file has a new ID.
 * Only the digest and run ID go into the workspace's short-lived receipt. */
export async function commitCsv(input: ImportInput, fileName: string, attemptId?: string) {
  const { initiatedByPrincipalId, boardId, csvContent } = input
  const key =
    attemptId &&
    'import:csv:' +
      createHash('sha256')
        .update(JSON.stringify([initiatedByPrincipalId, boardId, attemptId]))
        .update(csvContent)
        .digest('hex')

  return db.transaction(async (tx) => {
    const id = createId('import_run')
    if (key && !(await kvSetNx(key, id, 24 * 60 * 60, { executor: tx }))) {
      const saved = await kvGet<ImportRunId>(key, { executor: tx })
      if (!saved) throw new Error('Missing CSV import receipt')
      return getImportRun(saved, tx)
    }
    const run = await createImportRun({ id, source: 'csv', fileName, initiatedByPrincipalId }, tx)
    await enqueueImportCommitJob({ runId: run.id, source: 'csv', input }, tx)
    return run
  })
}
