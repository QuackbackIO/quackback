import assert from 'node:assert/strict'

export async function acknowledgementDelivery({ smtp, phase, sql, cli, runAcknowledgements }) {
  phase('retry only a missing greeting')
  smtp.holdNextGreeting()
  const first = await runAcknowledgements('greeting')
  assert.deepEqual(first, ['sent', 'sent', 'rate_capped', 'auto_submitted'])
  assert.equal(smtp.sent.length, 2)
  phase('no replay after acceptance')
  smtp.loseNextAck()
  const more = await runAcknowledgements('receipt')
  assert.deepEqual(more, ['skipped', 'sent'])
  assert.equal(smtp.sent.length, 4)
  assert.deepEqual(
    smtp.sent.map((x) => x.to),
    ['first', 'first', 'uncertain', 'last'].map((name) => [name + '@customer.test'])
  )
  assert.ok(smtp.receipts.every((id) => id && id.length === 64))
  assert.equal(new Set(smtp.receipts).size, 4)
  phase('email log agrees with sender and receiver')
  const rows =
    await sql`select status,address,provider,purpose,error,email_type from email_log where direction='outbound'`
  assert.equal(rows.length, 5)
  assert.ok(
    rows.every(
      (x) =>
        x.provider === 'smtp' &&
        x.purpose === 'support.automatic_reply' &&
        x.email_type === 'ConversationAutoAckEmail'
    )
  )
  assert.equal(rows.filter((x) => x.status === 'sent').length, 3)
  const failed = rows.filter((x) => x.status === 'failed')
  assert.equal(failed.length, 2)
  assert.ok(failed.some((x) => x.address === 'first@customer.test' && /greeting/i.test(x.error)))
  assert.ok(
    failed.some((x) => x.address === 'uncertain@customer.test' && !/greeting/i.test(x.error))
  )
  const recent = (await cli(['email', 'log'])).data
  assert.equal(recent.length, rows.length)
  assert.equal(recent.filter((row) => row.status === 'failed').length, failed.length)
  return {
    expected: 4,
    attempts: rows.length,
    confirmed: 3,
    accepted: smtp.sent.length,
    unconfirmed: 1,
    recovered: 1,
    limited: 1,
    automatic: 1,
  }
}
