import assert from 'node:assert/strict'
import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function opthread({
  check,
  cli,
  dir,
  thread: { conversationId, ticketId, foreign, expected },
}) {
  for (const [resource, id, cursor] of [
    ['tickets', ticketId, '--before'],
    ['conversations', conversationId, '--cursor'],
  ]) {
    const args = [resource, 'messages', id]
    await check(
      resource + ' scrollback combines 337 messages with exact ties and microsecond boundaries',
      async () => {
        const all = await cli([...args, '--include-internal', 'true', '--all'])
        assert.equal(all.meta.complete, true)
        assert.equal(all.meta.pages, 12)
        assert.deepEqual(
          all.data.map((m) => m.content),
          expected
        )
        const visible = await cli([...args, '--all'])
        assert.deepEqual(
          visible.data.map((m) => m.content),
          expected.filter((v) => Number(v) % 5 !== 0)
        )
        const hidden = all.data.find((row) => row.isInternal)
        for (const anchor of [foreign, hidden.id]) {
          const denied = await cli([...args, cursor, anchor], { code: 1 })
          assert.equal(denied.error.code, 'invalid_cursor')
        }
      }
    )
    await check(
      resource + ' exports a complete private transcript and keeps agent notes opt-in',
      async () => {
        const path = resource + '.md'
        const options = [resource, 'transcript', id, '--out', path]
        const result = await cli(options)
        assert.equal(result.data.count, expected.filter((v) => Number(v) % 5 !== 0).length)
        assert.equal((await stat(join(dir, path))).mode & 0o777, 0o600)
        const md = await readFile(join(dir, path), 'utf8')
        assert.ok(md.includes('- Messages: ' + result.data.count))
        assert.ok(!md.includes('internal note'))
        assert.equal(result.data.content, undefined)
        const full = await cli([
          resource,
          'transcript',
          id,
          '--out',
          'full-' + path,
          '--include-internal',
          'true',
        ])
        assert.equal(full.data.count, 337)
        await cli([resource, 'transcript', id], { code: 2 })
      }
    )
    await check(resource + ' can resume a limited scrollback from its oldest message', async () => {
      const head = await cli([...args, '--all', '--max-pages', '2'], { code: 11 })
      assert.equal(head.data.length, 60)
      assert.equal(head.meta.pagination.cursor, head.data[0].id)
      const prior = await cli([...args, cursor, head.meta.pagination.cursor, '--all'])
      assert.deepEqual(
        [...prior.data, ...head.data].map((m) => m.content),
        expected.filter((v) => Number(v) % 5 !== 0)
      )
    })
  }
}

export async function opwatch({ check, cli, service, blocked, authorId }) {
  const ticket = (await cli(['tickets', 'list'])).data[0].id
  const conversation = (await cli(['conversations', 'list'])).data[0].id
  const action = async (group, verb, id, ...args) =>
    (await cli([group, verb, id, ...args, '--yes'])).data
  const personal = async (verb, ...args) =>
    (await cli(['tickets', verb, ticket, ...args, '--yes'], { key: 'self' })).data
  const state = async () =>
    (await cli(['tickets', 'watch-status', ticket], { key: 'selfRead' })).data
  await check(
    'Only personal keys with account scope can watch and mute for their owner',
    async () => {
      await cli(['tickets', 'watch-status', ticket], { code: 1 })
      await cli(['tickets', 'watch', ticket, '--yes'], { key: 'selfRead', code: 1 })
      assert.equal((await state()).watching, false)
      await cli(['tickets', 'mute', ticket, '--days', '7', '--yes'], { code: 1, key: 'self' })
      assert.equal((await personal('watch')).watching, true)
      assert.equal((await state()).reason, 'manual')
      const until = (await personal('mute', '--days', '7')).mutedUntil
      assert.ok(Date.parse(until) > Date.now() + 6 * 86400000)
      assert.equal((await state()).mutedUntil, until)
      assert.equal((await personal('unmute')).mutedUntil, null)
      assert.equal((await personal('unwatch')).watching, false)
    }
  )
  await check('Watcher management rejects blocked humans and service identities', async () => {
    for (const id of [blocked, service]) {
      const denied = await cli(['tickets', 'add-watcher', ticket, '--principal-id', id, '--yes'], {
        code: 1,
      })
      assert.equal(denied.error.serverCode, 'INVALID_WATCHER')
    }
    await action('tickets', 'add-watcher', ticket, '--principal-id', authorId)
    const list = (await cli(['tickets', 'watchers', ticket])).data
    assert.deepEqual(
      list.map((p) => p.principalId),
      [authorId]
    )
    await action('tickets', 'remove-watcher', ticket, '--principal-id', authorId)
    assert.equal((await state()).watching, false)
  })
  await check(
    'Routing availability updates the owner and preserves role and chat scope checks',
    async () => {
      await cli(['inbox', 'set-availability', '--availability', 'away', '--yes'], { code: 1 })
      for (const value of ['away', 'online']) {
        await cli(['inbox', 'set-availability', '--availability', value, '--yes'], { key: 'self' })
        assert.equal(
          (await cli(['inbox', 'availability'], { key: 'selfRead' })).data.availability,
          value
        )
      }
    }
  )
  await check(
    'Ticket activity and read and unread gestures respect message membership',
    async () => {
      const latest = []
      for (const [kind, id] of [
        ['tickets', ticket],
        ['conversations', conversation],
      ]) {
        await action(kind, 'note', id, '--content', 'A synthetic internal note')
        const rows = (await cli([kind, 'messages', id, '--include-internal', 'true'])).data
        const message = rows.find((row) => row.content.includes('synthetic')).id
        latest.push(message)
        await action(kind, 'unread', id, '--message-id', message)
        await action(kind, 'read', id)
      }
      await cli(['tickets', 'unread', ticket, '--message-id', latest[1], '--yes'], { code: 1 })
      await action('tickets', 'priority', ticket, '--priority', 'high')
      const events = (await cli(['tickets', 'activity', ticket])).data
      assert.ok(events.some((event) => event.type === 'priority.changed'))
      assert.ok(!events.some((event) => event.metadata))
      assert.deepEqual((await cli(['tickets', 'provenance', ticket])).data, [])
    }
  )
  await check(
    'Recipient changes require reply permission and list only the conversation participants',
    async () => {
      const email = 'recipient@example.test'
      await cli(['conversations', 'add-participant', conversation, '--email', email, '--yes'], {
        key: 'self',
        code: 1,
      })
      const { principalId } = await action(
        'conversations',
        'add-participant',
        conversation,
        '--email',
        email
      )
      const list = async () => (await cli(['conversations', 'participants', conversation])).data
      assert.equal((await list()).find((p) => p.principalId === principalId)?.email, email)
      assert.equal(
        (
          await action(
            'conversations',
            'remove-participant',
            conversation,
            '--principal-id',
            principalId
          )
        ).removed,
        true
      )
      assert.deepEqual(await list(), [])
    }
  )
}

export async function opmessages({ check, cli, chat, sql }) {
  const { id, own, colleague, foreign, visitor, internal } = chat
  const run = async (args, key = 'agent', code = 0) => cli(['messages', ...args], { key, code })
  const action = async (args, key = 'agent', code = 0) => await run([...args, '--yes'], key, code)
  const edit = async (message, key = 'agent', code = 0) =>
    action(['edit', message, '--content', 'Replacement'], key, code)
  const get = async (message, key = 'agent') =>
    (await run(['get', message, '--include-internal', 'true'], key)).data
  await check(
    'Own dashboard messages and this personal key are editable with both grants',
    async () => {
      await edit(own)
      assert.equal((await get(own)).content, 'Replacement')
      const added = (
        await cli(['conversations', 'note', id, '--content', 'A note', '--yes'], { key: 'agent' })
      ).data
      assert.equal((await run(['get', added.id], 'agent', 1)).error.code, 'not_found')
      assert.equal((await edit(added.id, 'alt', 1)).error.code, 'forbidden')
      await edit(added.id)
      assert.equal((await get(added.id)).content, 'Replacement')
      await action(['delete', added.id])
      await run(['get', added.id, '--include-internal', 'true'], 'agent', 1)
    }
  )
  await check(
    'Moderator cannot rewrite a colleague and the author cannot follow hidden rows',
    async () => {
      for (const target of [colleague, visitor])
        assert.equal((await edit(target, 'agent', 1)).error.code, 'forbidden')
      assert.equal((await edit(own, 'editor', 1)).error.code, 'forbidden')
      for (const key of ['admin', 'accountOnly', 'automation'])
        assert.equal((await edit(own, key, 1)).error.code, 'missing_scope')
      for (const args of [
        ['get', foreign],
        ['save', foreign, '--yes'],
        ['edit', foreign, '--content', 'Rejected', '--yes'],
        ['delete', foreign, '--yes'],
      ]) {
        assert.equal((await run(args, 'agent', 1)).error.code, 'not_found')
      }
      assert.equal((await get(foreign, 'editor')).content, 'Sample message')
      assert.equal((await action(['delete', colleague], 'agent', 1)).error.code, 'forbidden')
    }
  )
  await check(
    'Saved messages and reactions follow the owner across personal keys only',
    async () => {
      await action(['save', own])
      await action(['react', own, '--emoji', '👍'])
      const current = await get(own, 'alt')
      assert.equal(current.reactions[0].hasReacted, true)
      assert.ok(current.flaggedAt)
      const shared = await get(own, 'automation')
      assert.equal(shared.flaggedAt, null)
      assert.equal(shared.reactions[0].hasReacted, null)
      assert.equal((await run(['saved'], 'alt')).data[0].messageId, own)
      assert.deepEqual((await run(['saved'], 'editor')).data, [])
      await action(['unreact', own, '--emoji', '👍'], 'alt')
      await action(['unsave', own], 'alt')
      assert.deepEqual((await run(['saved'])).data, [])
      assert.deepEqual((await get(own)).reactions, [])
    }
  )
  await check(
    'Losing note permission immediately blocks editing and deleting an authored note',
    async () => {
      await sql`delete from role_permissions where role_id in (select id from roles where key='synthetic_agent') and permission_id in (select id from permissions where key='conversation.note')`
      assert.equal((await edit(internal, 'agent', 1)).error.code, 'forbidden')
      assert.equal((await action(['delete', internal], 'agent', 1)).error.code, 'forbidden')
      assert.equal((await get(internal)).content, 'Sample message')
      await action(['delete', internal], 'editor')
      assert.equal(
        (await run(['get', internal, '--include-internal', 'true'], 'agent', 1)).error.code,
        'not_found'
      )
    }
  )
}

export async function opbulk({ check, cli, chat, jobs, service }) {
  const conversations = [chat.id, chat.other]
  const payload = (kind, ids, action) => [
    kind,
    'bulk',
    '--ids',
    ids.join(','),
    '--action',
    JSON.stringify(action),
  ]
  const run = (kind, ids, action, key = 'admin', code = 0) =>
    cli([...payload(kind, ids, action), '--yes'], { key, code })
  const change = { type: 'priority', priority: 'high' }
  for (const [kind, ids] of [
    ['tickets', jobs],
    ['conversations', conversations],
  ]) {
    await check(
      kind + ' apply once per ID, retain partial results and refuse cross-team reassignment',
      async () => {
        const [first, other] = ids
        const get = async (id) => (await cli([kind, 'get', id])).data
        const before = await get(other)
        await cli([...payload(kind, [first, first], change), '--dry-run'], { key: null, code: 2 })
        const result = await run(kind, ids, change, 'agent', 11)
        assert.deepEqual(result.data.succeeded, [first])
        assert.deepEqual(result.data.failed, [{ id: other, code: 'CHECK_RECORD' }])
        assert.equal(result.meta.complete, false)
        assert.equal((await get(first)).priority, 'high')
        assert.equal((await get(other)).priority, before.priority)
        await run(kind, ids, { type: 'assign', assignTo: 'me' }, 'agent', 1)
        await run(kind, ids, { type: 'assign', assignTo: 'me' }, 'shared', 1)
        const ok = await run(kind, ids, { type: 'assign', assignTo: 'me' })
        assert.deepEqual(ok.data.succeeded, ids)
        assert.equal(ok.data.complete, true)
        const serviceAssignment = await run(
          kind,
          ids,
          { type: 'assign', assignTo: service },
          'admin',
          11
        )
        assert.equal(serviceAssignment.data.failed.length, 2)
        assert.equal(
          (await cli([kind, 'assign', first, '--to', service, '--yes'], { code: 1 })).error
            .serverCode,
          'INVALID_ASSIGNEE'
        )
      }
    )
  }
  await check(
    'Bulk macros reply once per permitted conversation, then run bundled changes',
    async () => {
      const actions = JSON.stringify([{ type: 'set_priority', priority: 'urgent' }])
      const macro = (
        await cli([
          'macros',
          'create',
          '--name',
          'Follow-up',
          '--body',
          'Bulk response example',
          '--actions',
          actions,
          '--yes',
        ])
      ).data
      const body = { type: 'macro', macroId: macro.id }
      const dry = await cli([...payload('conversations', conversations, body), '--dry-run'], {
        key: null,
      })
      assert.equal(dry.data.records, 2)
      assert.equal(dry.data.action, 'macro')
      assert.equal((await run('conversations', conversations, body)).data.complete, true)
      for (const id of conversations) {
        assert.equal((await cli(['conversations', 'get', id])).data.priority, 'urgent')
        assert.equal(
          (await cli(['conversations', 'messages', id])).data.filter(
            (m) => m.content === 'Bulk response example'
          ).length,
          1
        )
      }
    }
  )
  await check('Closing and reopening work, permanent delete is restricted to spam', async () => {
    await run('conversations', conversations, { type: 'close' })
    await run('conversations', conversations, { type: 'reopen' })
    const [first, other] = conversations
    await cli(['conversations', 'end', first, '--reason', 'spam', '--yes'])
    const receipt = await run(
      'conversations',
      conversations,
      { type: 'delete_forever' },
      'admin',
      11
    )
    assert.deepEqual(receipt.data.succeeded, [first])
    assert.equal(receipt.data.failed[0].id, other)
    await cli(['conversations', 'get', first], { code: 1 })
    await cli(['conversations', 'get', other])
  })
  await check('A soft-deleted ticket disappears from the list and detail view', async () => {
    await cli(['tickets', 'delete', jobs[0], '--yes'])
    await cli(['tickets', 'get', jobs[0]], { code: 1 })
    assert.deepEqual(
      (await cli(['tickets', 'list'])).data.map((t) => t.id),
      [jobs[1]]
    )
  })
}
