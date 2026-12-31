// Compare CLI replies with message storage, actual SMTP envelopes and the
// application delivery ledger. The loopback sink never relays or retains a body.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { uuid } from '../common.mjs'

export async function delivery({ seed, smtp, phase, cli, write, sql, signal }) {
  phase('identify synthetic visitor')
  assert.equal(smtp.env.EMAIL_SMTP_HOST, '127.0.0.1')
  const channel = seed % 2 === 1 ? 'email' : 'messenger'
  const id = (await cli(['conversations', 'list'])).data[0].id
  const key = uuid(id)
  const address = 'recipient-' + seed + '@example.test'
  const [row] = await sql`
    UPDATE conversations SET channel=${channel} WHERE id=${key} RETURNING visitor_principal_id
  `
  const visitor = await sql`
    UPDATE principal SET contact_email=${address}
    WHERE id=${row.visitor_principal_id} AND type='anonymous' RETURNING id
  `
  assert.equal(visitor.length, 1, 'one visitor')
  let sent = 0
  let refused = 0
  const bodies = []
  const ledger = () => sql`
    SELECT address,status,message_id,conversation_id,provider,email_type,purpose
    FROM email_log WHERE direction='outbound' AND email_type IN ('ConversationMessageEmail','ConversationReplyEmail')
  `
  const check = async () => {
    const deadline = performance.now() + 30000
    let rows = await ledger()
    while (rows.length < sent + refused && performance.now() < deadline) {
      await wait(100, undefined, { signal })
      rows = await ledger()
    }
    assert.equal(smtp.sent.length, sent, 'accepted envelope count')
    assert.equal(rows.length, sent + refused, 'one ledger record per attempt')
    assert.equal(rows.filter((m) => m.status === 'failed').length, refused, 'refused attempts')
    assert.equal(smtp.refused, refused, 'temporary SMTP refusals')
    assert.ok(
      smtp.sent.every((m) => m.to.length === 1 && m.to[0] === address && m.bytes > 0),
      'nonempty mail to intended visitor only'
    )
    const expected = channel === 'email' ? 'ConversationReplyEmail' : 'ConversationMessageEmail'
    const purpose = channel === 'email' ? 'support.team_reply' : 'support.offline_reply'
    assert.ok(
      rows.every((m) => m.email_type === expected && m.purpose === purpose),
      'correct delivery template and purpose'
    )
    const receipts = rows.filter((m) => m.status === 'sent')
    assert.equal(receipts.length, sent, 'successful sends')
    assert.ok(
      rows.every(
        (m) =>
          m.address === address &&
          m.provider === 'smtp' &&
          m.conversation_id?.replaceAll('-', '') === key
      ),
      'correct thread and visitor'
    )
    assert.ok(
      receipts.every((m) => m.message_id),
      'all successes have transport receipts'
    )
    assert.equal(new Set(receipts.map((m) => m.message_id)).size, sent, 'distinct receipts')
  }
  const post = async (verb) => {
    const body = 'Synthetic ' + verb + ' number ' + bodies.length + ' for run ' + seed
    await write('conversations', verb, id, '--content', body)
    bodies.push({ body, note: verb === 'note' })
  }
  phase('internal note and normal delivery')
  await post('note')
  await post('reply')
  sent++
  await check()
  for (const rejects of [1, 2, 3]) {
    phase('temporary refusals ' + rejects)
    smtp.refuseNext(rejects)
    await post('reply')
    refused += rejects
    if (rejects < 3) sent++
    await check()
  }
  phase('delivery after exhausted retries')
  await post('note')
  await post('reply')
  sent++
  await check()
  phase('persisted conversation and readback')
  const stored = await sql`
    SELECT content,is_internal FROM conversation_messages WHERE conversation_id=${key}
  `
  assert.equal(stored.length, bodies.length, 'no duplicate messages on retry')
  const visible = JSON.stringify((await cli(['conversations', 'messages', id])).data)
  for (const { body, note } of bodies) {
    const matches = stored.filter((m) => m.content.includes(body))
    assert.equal(matches.length, 1, 'one stored copy')
    assert.equal(matches[0].is_internal, note, 'internal flag')
    assert.equal(visible.includes(body), !note, 'public timeline')
  }
  await check()
  return { [channel]: 1, replies: 5, notes: 2, sent, refused, exhausted: 1 }
}

// A final SMTP response can vanish after the receiver has the message.
// Measure actual envelopes separately from logical IDs and ledger attempts.
export async function lostReceipt({ seed, smtp, phase, cli, write, sql, signal }) {
  phase('prepare local visitor')
  const id = (await cli(['conversations', 'list'])).data[0].id
  const channel = seed % 2 === 1 ? 'email' : 'messenger'
  const address = 'lost-receipt-' + seed + '@example.test'
  const [row] = await sql`
    UPDATE conversations SET channel=${channel} WHERE id=${uuid(id)} RETURNING visitor_principal_id
  `
  await sql`UPDATE principal SET contact_email=${address}
    WHERE id=${row.visitor_principal_id} AND type='anonymous'`
  const attempts = () => sql`
    SELECT status,message_id FROM email_log WHERE conversation_id=${uuid(id)}
    AND direction='outbound' AND provider='smtp' ORDER BY created_at,id
  `
  for (const wanted of [2, 3]) {
    phase(wanted === 2 ? 'lost SMTP acknowledgement' : 'fresh reply')
    if (wanted === 2) smtp.loseNextAck()
    await write('conversations', 'reply', id, '--content', 'Synthetic reply ' + wanted)
    const deadline = performance.now() + 45000
    let rows = await attempts()
    while (rows.length < wanted && performance.now() < deadline) {
      await wait(100, undefined, { signal })
      rows = await attempts()
    }
    assert.equal(rows.length, wanted, 'attempt count')
    assert.equal(rows.filter((m) => m.status === 'failed').length, 1, 'one unconfirmed attempt')
    assert.equal(rows.filter((m) => m.status === 'sent').length, wanted - 1, 'successful attempts')
    assert.equal(smtp.sent.length, wanted, 'wire transmissions including the unconfirmed one')
  }

  phase('message identity across a retry')
  assert.ok(
    smtp.sent.every((m) => m.to.length === 1 && m.to[0] === address),
    'visitor delivery'
  )
  assert.ok(
    smtp.receipts.every((receipt) => !!receipt),
    'every envelope has a message ID'
  )
  assert.ok(smtp.receipts[0] === smtp.receipts[1], 'retry reuses original message ID')
  assert.ok(smtp.receipts[1] !== smtp.receipts[2], 'new reply gets a fresh message ID')
  const history = (await cli(['conversations', 'messages', id])).data
  assert.equal(history.length, 2, 'one stored message per reply')
  const log = (await cli(['email', 'log'])).data
  assert.equal(log.length, 3, 'all attempts visible')
  assert.equal(log.filter((entry) => entry.status === 'failed').length, 1)
  return { [channel]: 1, replies: 2, envelopes: 3, logicalIds: 2, unconfirmed: 1 }
}
