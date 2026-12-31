// Private child of the generated opsupport database. Drive the actual
// visitor notification service and allow its asynchronous ledger to flush.
import { createId } from '@quackback/ids'
import { conversations, db, principal, sql, user } from '@/lib/server/db'
import { ensureEmailLogSink } from '@/lib/server/email/email-log.sink'
import { notifyVisitorMessage } from '@/lib/server/domains/conversation/conversation.notify'

export async function teamAlerts(size: number, messages: number, withRetry: boolean) {
  if (
    !Number.isInteger(size) ||
    size < 1 ||
    size > 64 ||
    !Number.isInteger(messages) ||
    messages < 1 ||
    messages > 10
  )
    throw Error('Invalid synthetic alert dimensions')
  const [conversation] = await db.select().from(conversations)
  if (!conversation || conversation.subject !== 'Synthetic support thread')
    throw Error('Expected the synthetic support conversation')
  // The seed already includes one administrator.
  const staff = Array.from({ length: size - 1 }, (_, index) => ({
    id: createId('user'),
    name: 'Support ' + index,
    email: 'team-' + index + '@example.test',
    emailVerified: true,
  }))
  if (staff.length) {
    await db.insert(user).values(staff)
    await db.insert(principal).values(
      staff.map((member) => ({
        id: createId('principal'),
        userId: member.id,
        displayName: member.name,
        role: 'admin' as const,
        type: 'user' as const,
        createdAt: new Date(),
      }))
    )
  }
  ensureEmailLogSink()
  await Promise.all(
    Array.from({ length: messages }, (_, i) =>
      notifyVisitorMessage({
        conversation,
        content: 'Synthetic visitor update ' + i,
        authorName: 'Test visitor',
        isFirstMessage: i === 0,
      })
    )
  )
  const deadline = performance.now() + 20000
  do {
    const [row] = await db.execute(sql`select count(*)::int as total from email_log`)
    if (Number(row?.total) >= size * messages + Number(withRetry)) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  } while (performance.now() < deadline)
}
