// The CLI reads the delivery log for a burst of visitor notifications from
// the real domain service. Count each envelope independently on loopback.
import assert from 'node:assert/strict'
import { uuid } from '../common.mjs'

const dimensions = [
  [1, 1],
  [4, 5],
  [16, 3],
  [25, 2],
  [17, 3],
  [32, 4],
  [64, 4],
  [64, 10],
]

export async function teamDelivery({ seed, runAlerts, smtp, cli, sql, phase }) {
  const [size, messages] = dimensions[(seed - 1) % dimensions.length]
  const expected = size * messages
  phase('initial delivery log')
  assert.equal((await cli(['email', 'log'])).data.length, 0, 'initially empty')
  phase('notify team ' + size + ' times ' + messages)
  await runAlerts(size, messages)

  phase('team delivery outcomes')
  const records = await sql`
    SELECT id,address,status,purpose,email_type,provider,created_at,message_id
    FROM email_log ORDER BY created_at DESC
  `
  assert.equal(records.length, expected, 'one result per visitor message and teammate')
  assert.ok(
    records.every(
      (m) =>
        m.purpose === 'support.new_message' &&
        m.email_type === 'ConversationMessageEmail' &&
        m.provider === 'smtp'
    ),
    'team delivery metadata'
  )
  assert.equal(records.filter((m) => m.status !== 'sent').length, 0, 'failed team sends')
  assert.ok(
    records.every((m) => m.message_id),
    'each send has a receipt'
  )
  assert.equal(new Set(records.map((m) => m.message_id)).size, expected, 'distinct receipts')
  assert.equal(smtp.sent.length, expected, 'all envelopes captured')
  assert.ok(
    smtp.sent.every((m) => m.bytes > 0 && m.to.length === 1),
    'one recipient per message'
  )
  const ledger = records.map((m) => m.address)
  const envelopes = smtp.sent.map((m) => m.to[0])
  const recipients = [
    'opsupport@example.test',
    ...Array.from({ length: size - 1 }, (_, i) => 'team-' + i + '@example.test'),
  ]
  for (const to of recipients) {
    assert.equal(ledger.filter((t) => t === to).length, messages, 'recipient ledger count')
    assert.equal(envelopes.filter((t) => t === to).length, messages, 'recipient SMTP count')
  }

  phase('read latest 50 outcomes through CLI')
  const recent = (await cli(['email', 'log'])).data
  const visible = Math.min(50, expected)
  assert.equal(recent.length, visible, 'recent activity window')
  assert.equal(new Set(recent.map((m) => m.id)).size, visible, 'distinct outcomes')
  const cutoff = records[visible - 1].created_at.valueOf()
  let last = Infinity
  for (const item of recent) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['createdAt', 'direction', 'emailType', 'id', 'status'],
      'summary columns only'
    )
    const match = records.find((m) => m.id.replaceAll('-', '') === uuid(item.id))
    assert.ok(match && match.created_at.valueOf() >= cutoff, 'one of the latest rows')
    assert.equal(item.status, 'sent')
    assert.equal(item.direction, 'outbound')
    assert.equal(item.emailType, match.email_type)
    const time = Date.parse(item.createdAt)
    assert.ok(Number.isFinite(time) && time <= last, 'newest first')
    last = time
  }
  assert.ok(
    smtp.transferPeak > 0 && smtp.transferPeak <= 16,
    'SMTP data transfers bounded across messages'
  )
  return {
    size,
    messages,
    envelopes: expected,
    visible,
    peak: smtp.peak,
    transferPeak: smtp.transferPeak,
  }
}

// Lose one connection before accepting anything and one response after DATA.
// Only the former should cause another attempt. Check recipients independently.
export async function alertRecovery({ seed, runAlerts, smtp, cli, sql, phase }) {
  const size = [1, 4, 8, 15, 16, 24][(seed - 1) % 6]
  const messages = 2
  const envelopes = size * messages
  phase('greeting timeout and lost final acknowledgement')
  smtp.holdNextGreeting()
  smtp.loseNextAck()
  await runAlerts(size, messages, true)
  phase('reconciled delivery outcomes')
  const rows = await sql`
    SELECT address,status,error,purpose FROM email_log
    WHERE direction='outbound' AND provider='smtp'
  `
  assert.equal(rows.length, envelopes + 1, 'only one additional attempt')
  const failed = rows.filter((m) => m.status === 'failed')
  assert.equal(failed.length, 2, 'two reported failures')
  assert.equal(failed.filter((m) => /greeting/i.test(m.error)).length, 1, 'one missing greeting')
  assert.ok(
    rows.every((m) => m.purpose === 'support.new_message'),
    'only team notifications'
  )
  assert.equal(
    rows.filter((m) => m.status === 'sent').length,
    envelopes - 1,
    'confirmed deliveries'
  )
  assert.equal(smtp.sent.length, envelopes, 'accepted exactly the intended envelope count')
  assert.ok(smtp.receipts.every(Boolean), 'each accepted message has an ID')
  assert.equal(new Set(smtp.receipts).size, envelopes, 'one logical ID per envelope')
  const recipients = [
    'opsupport@example.test',
    ...Array.from({ length: size - 1 }, (_, i) => 'team-' + i + '@example.test'),
  ]
  for (const address of recipients)
    assert.equal(
      smtp.sent.filter((m) => m.to.length === 1 && m.to[0] === address).length,
      messages,
      'no missing or extra mail per teammate'
    )
  assert.ok(smtp.transferPeak > 0 && smtp.transferPeak <= 16, 'bounded SMTP transfers')
  phase('CLI lists both kinds of unconfirmed attempts')
  const recent = (await cli(['email', 'log'])).data
  assert.equal(recent.length, rows.length, 'all outcomes in latest 50')
  assert.equal(recent.filter((m) => m.status === 'failed').length, 2)
  return {
    size,
    messages,
    envelopes,
    confirmed: envelopes - 1,
    rejected: 1,
    unconfirmed: 1,
    retries: 1,
  }
}
