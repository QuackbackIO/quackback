import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, importRuns, principal, sql } from '@/lib/server/db'
import { commitCsv } from '../commit-csv'
import * as queue from '../import-queue'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const fixture = await createDbTestFixture()
const fileName = randomUUID() + '.csv'
const input = {
  boardId: createId('board'),
  initiatedByPrincipalId: createId('principal'),
  totalRows: 1,
  csvContent: Buffer.from('title,content,author_name\nTest,A single post,Sam\n').toString('base64'),
}

async function runs() {
  return testDb.select().from(importRuns).where(eq(importRuns.fileName, fileName))
}

async function jobs() {
  const result = await testDb.execute(sql`
    SELECT payload->>'runId' AS id, max_attempts FROM job_queue
    WHERE queue = 'import' AND payload->'input'->>'initiatedByPrincipalId' = ${input.initiatedByPrincipalId}
  `)
  return Array.from(result as unknown as Iterable<{ id: string; max_attempts: number }>)
}

describe('CSV import on Postgres', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(principal).values({
      id: input.initiatedByPrincipalId,
      role: 'admin',
      type: 'service',
      createdAt: new Date(),
    })
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fixture.rollback()
  })
  afterAll(fixture.close)

  it('queues a review only once, but accepts a new review of the same file', async () => {
    const attempt = randomUUID()
    const first = await commitCsv(input, fileName, attempt)
    expect((await commitCsv(input, fileName, attempt)).id).toEqual(first.id)
    expect(await runs()).toHaveLength(1)
    expect(await jobs()).toEqual([{ id: first.id, max_attempts: 1 }])
    expect((await commitCsv(input, fileName, randomUUID())).id).not.toEqual(first.id)
    expect(await runs()).toHaveLength(2)
    expect(await jobs()).toHaveLength(2)
  })

  it('rolls back the queue entry, run and claim together after an error', async () => {
    const attempt = randomUUID()
    const enqueue = queue.enqueueImportCommitJob
    vi.spyOn(queue, 'enqueueImportCommitJob').mockImplementationOnce(async (...args) => {
      await enqueue(...args)
      throw new Error('Interrupted before commit')
    })
    await expect(commitCsv(input, fileName, attempt)).rejects.toThrow('Interrupted before commit')
    expect(await runs()).toHaveLength(0)
    expect(await jobs()).toHaveLength(0)
    const retry = await commitCsv(input, fileName, attempt)
    expect(await jobs()).toEqual([{ id: retry.id, max_attempts: 1 }])
  })

  it('distinguishes another board or file and accepts older clients without a review ID', async () => {
    const attempt = randomUUID()
    await commitCsv(input, fileName, attempt)
    await commitCsv({ ...input, boardId: createId('board') }, fileName, attempt)
    await commitCsv(
      { ...input, csvContent: Buffer.from('another file').toString('base64') },
      fileName,
      attempt
    )
    await commitCsv(input, fileName)
    await commitCsv(input, fileName)
    expect(await runs()).toHaveLength(5)
    expect(await jobs()).toHaveLength(5)
  })
})
