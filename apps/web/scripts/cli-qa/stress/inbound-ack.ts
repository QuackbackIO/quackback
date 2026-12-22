import { conversations, db, sql } from '@/lib/server/db'
import { ensureEmailLogSink } from '@/lib/server/email/email-log.sink'
import { maybeSendColdInboundAck } from '@/lib/server/domains/conversation/conversation.auto-ack'
import { updateEmailAutoAck } from '@/lib/server/domains/settings/settings.email-auto-ack'

// Called only after seed.ts checks the dedicated SMTP listener and workspace.
export async function inboundAcknowledgements(mode: string | undefined) {
  if (mode !== 'greeting' && mode !== 'receipt') throw Error('Unknown delivery case')
  const [conversation] = await db.select().from(conversations)
  if (conversation?.subject !== 'Synthetic support thread') throw Error('Missing synthetic thread')
  await updateEmailAutoAck({ enabled: true })
  ensureEmailLogSink()
  const [start] = await db.execute(sql`select count(*)::int as n from email_log`)
  async function send(index: number, who: string, automatic = false) {
    return maybeSendColdInboundAck({
      conversationId: conversation.id,
      conversationSubject: conversation.subject,
      parsed: {
        from: who + '@customer.test',
        toAddresses: ['workspace@example.test'],
        ccAddresses: [],
        replyToAddresses: [],
        subject: conversation.subject ?? 'New message',
        text: 'Synthetic inbound message',
        messageId: mode + '-' + index + '@customer.test',
        emailId: null,
        inReplyTo: null,
        references: [],
        autoSubmitted: automatic ? 'auto-replied' : null,
        autoResponseSuppress: null,
        precedence: null,
        hasListHeaders: false,
        authenticationResults: null,
      },
    })
  }
  const statuses =
    mode === 'greeting'
      ? [
          await send(1, 'first'),
          await send(2, 'first'),
          await send(3, 'first'),
          await send(4, 'machine', true),
        ]
      : [await send(5, 'uncertain'), await send(6, 'last')]
  const attempts = mode === 'receipt' ? 2 : statuses[0] === 'sent' ? 3 : 2
  const until = performance.now() + 10000
  while (performance.now() < until) {
    const [row] = await db.execute(sql`select count(*)::int as n from email_log`)
    if (Number(row?.n) >= Number(start?.n) + attempts) return statuses
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw Error('Missing delivery log entries')
}
