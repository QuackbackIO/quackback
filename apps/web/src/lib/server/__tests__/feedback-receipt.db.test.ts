/**
 * The duplicate-post receipt, against a real server. The claim is one
 * statement in the row's transaction, so only real Postgres shows whether a
 * second copy waits for the first and rolls back.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createId, type PostId, type PrincipalId } from '@quackback/ids'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  testDb,
  withRealWorkspace,
  workspacePair,
} from '@/lib/server/kv/__tests__/harness'
import { withFeedbackReceipt, type FeedbackReceipt } from '../feedback-receipt'

const [T] = workspacePair()

beforeAll(ensureKvSchema)
afterAll(async () => {
  await cleanupWorkspaces(T)
  await closeHarness()
})

/**
 * Stands in for createPost: a retry reads the saved row, a fresh write
 * inserts a row and claims the receipt in the same transaction. `saved`
 * holds the rows whose transaction committed.
 */
function board(
  options: {
    waitFor?: number
    before?: () => Promise<void>
    afterClaim?: () => void
    afterCommit?: () => void
  } = {}
) {
  const saved: PostId[] = []
  let fresh = 0
  const all = Promise.withResolvers<void>()
  const create = async (receipt?: FeedbackReceipt<PostId>) => {
    if (receipt?.savedId) return receipt.savedId
    // Hold every copy until all of them have missed the first read.
    if (options.waitFor) {
      if (++fresh >= options.waitFor) all.resolve()
      await all.promise
    }
    await options.before?.()
    const id = createId('post')
    await testDb().transaction(async (tx) => {
      await receipt?.remember?.(tx, id)
      options.afterClaim?.()
    })
    saved.push(id)
    options.afterCommit?.()
    return id
  }
  const submit = (author: PrincipalId, input: { attemptId?: string; title: string }) =>
    withRealWorkspace(T, () => withFeedbackReceipt('post', author, input, create))
  return { saved, submit }
}

const author = () => createId('principal')
const draft = () => ({ attemptId: randomUUID(), title: 'Dark mode' })

it('returns the original post when a saved draft is sent again', async () => {
  const { saved, submit } = board()
  const [who, input] = [author(), draft()]
  const first = await submit(who, input)
  expect(await submit(who, { ...input })).toBe(first)
  expect(saved).toEqual([first])
})

it('creates one post from identical submissions that overlap', async () => {
  const { saved, submit } = board({ waitFor: 3 })
  const [who, input] = [author(), draft()]
  const ids = await Promise.all([submit(who, input), submit(who, input), submit(who, input)])
  expect(saved).toHaveLength(1)
  expect(ids).toEqual([saved[0], saved[0], saved[0]])
})

it('creates a new post when the draft is edited, or the attempt is new, or the author differs', async () => {
  const { saved, submit } = board()
  const [who, input] = [author(), draft()]
  const ids = [
    await submit(who, input),
    await submit(who, { ...input, title: 'Dark mode, please' }),
    await submit(who, { ...input, attemptId: randomUUID() }),
    await submit(author(), input),
  ]
  expect(new Set(ids).size).toBe(4)
  expect(saved).toEqual(ids)
})

it('creates a post per submission from a client that sends no attempt id', async () => {
  const { saved, submit } = board()
  const who = author()
  const ids = [await submit(who, { title: 'Dark mode' }), await submit(who, { title: 'Dark mode' })]
  expect(new Set(ids).size).toBe(2)
  expect(saved).toEqual(ids)
})

it('returns the winning post to a copy refused because the winner took its file', async () => {
  const [who, input] = [author(), draft()]
  const winner = board()
  let first: PostId | undefined
  const late = board({
    // The original commits after this copy missed the read, then the copy
    // is refused before it reaches the insert.
    before: async () => {
      first = await winner.submit(who, input)
      throw new Error('file already attached')
    },
  })
  expect(await late.submit(who, input)).toBe(first)
  expect(late.saved).toEqual([])
})

it('passes a refusal on when nothing was saved, and saves the next try', async () => {
  const [who, input] = [author(), draft()]
  const refusal = new Error('board is closed')
  const closed = board({
    before: async () => {
      throw refusal
    },
  })
  await expect(closed.submit(who, input)).rejects.toBe(refusal)
  const open = board()
  expect(open.saved).toEqual([])
  const id = await open.submit(who, input)
  expect(open.saved).toEqual([id])
})

it('keeps no receipt for a post whose transaction rolled back', async () => {
  const [who, input] = [author(), draft()]
  const refusal = new Error('attachment refused')
  const failing = board({
    afterClaim: () => {
      throw refusal
    },
  })
  await expect(failing.submit(who, input)).rejects.toBe(refusal)
  const next = board()
  const id = await next.submit(who, input)
  expect(next.saved).toEqual([id])
})

it('reports a failure after its own save, and a retry then reads that post', async () => {
  const [who, input] = [author(), draft()]
  const failure = new Error('could not subscribe the author')
  const failing = board({
    afterCommit: () => {
      throw failure
    },
  })
  await expect(failing.submit(who, input)).rejects.toBe(failure)
  expect(failing.saved).toHaveLength(1)
  expect(await board().submit(who, input)).toBe(failing.saved[0])
})
