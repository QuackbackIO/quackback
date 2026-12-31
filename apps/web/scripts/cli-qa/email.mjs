import assert from 'node:assert/strict'

const base = 'settings/email/'
export async function opmail({ cli, api, check, mail }) {
  const read = async (...args) => (await cli(['email', ...args], { key: 'mailReader' })).data
  const write = async (...args) => (await cli(['email', ...args, '--yes'], { key: 'mail' })).data
  const support = async (...args) =>
    (await cli(['email', ...args, '--yes'], { key: 'mailSupport' })).data
  const before = await read('configuration')
  await check(
    'Sender and inbound configuration require separate authority from template switches',
    async () => {
      assert.equal(before.addressMode, 'any')
      assert.equal(before.sendingAddresses.length, 0)
      assert.deepEqual(await read('log'), [])
      for (const key of ['admin', 'automation', 'settings']) {
        await api(base + 'configuration', { key, status: 403 })
        await api(base + 'addresses', {
          key,
          method: 'POST',
          status: 403,
          body: { address: 'help@example.test' },
        })
        await api(base + 'forwarding', {
          key,
          method: 'PUT',
          status: 403,
          body: { forwardingTarget: 'inbox@example.test' },
        })
      }
      await api(base + 'addresses', {
        key: 'mailSupport',
        method: 'POST',
        status: 403,
        body: { address: 'help@example.test' },
      })
      await api(base + 'sender', {
        key: 'mailSupport',
        status: 403,
        method: 'PUT',
        body: { surface: 'feedback', mode: 'default' },
      })
    }
  )
  await check(
    'Editing trusted senders uses a reviewed revision and preserves independent changes',
    async () => {
      const current = await read('spam-filter')
      assert.deepEqual(current.trustedSenders, [])
      assert.equal(current.aiClassifier, true)
      const path = base + 'spam-filter'
      for (const key of ['settings', 'admin', 'chat']) {
        await api(path, { key, status: 403 })
      }
      const args = ['email', 'set-spam-filter', '--data', '-', '--yes']
      const body = {
        revision: current.revision,
        trustedSenders: [
          'Company.Example',
          'company.example',
          '@partner.example',
          'help@acme.example',
        ],
      }
      await api(path, { key: 'mailSupport', method: 'PUT', body, status: 403 })
      await api(path, {
        key: 'mail',
        method: 'PUT',
        body: { ...body, trustedSenders: ['bad address'] },
        status: 400,
      })
      const updated = (await cli(args, { key: 'mail', input: JSON.stringify(body) })).data
      assert.deepEqual(updated.trustedSenders, [
        'company.example',
        '@partner.example',
        'help@acme.example',
      ])
      await api(path, {
        key: 'mail',
        method: 'PUT',
        body: { revision: current.revision, aiClassifier: false },
        status: 409,
      })
      const next = (
        await cli(args, {
          key: 'mail',
          input: JSON.stringify({ revision: updated.revision, aiClassifier: false }),
        })
      ).data
      assert.deepEqual(next.trustedSenders, updated.trustedSenders)
      assert.deepEqual(await read('spam-filter'), { ...next, aiClassifier: false })
      const removed = (
        await cli(args, {
          key: 'mail',
          input: JSON.stringify({ revision: next.revision, trustedSenders: [] }),
        })
      ).data
      assert.equal(removed.aiClassifier, false)
      assert.deepEqual(removed.trustedSenders, [])
    }
  )
  const added = await write(
    'add-address',
    '--address',
    'help@example.test',
    '--sender-name',
    'Quackback Help'
  )
  await check(
    'New and renamed addresses, per-surface sender choices and the default are consistent',
    async () => {
      assert.equal(added.madeDefault, true)
      const second = await write('add-address', '--address', 'news@example.test')
      assert.equal(second.madeDefault, false)
      const renamed = await write('rename-address', second.id, '--sender-name', 'News')
      assert.equal(renamed.senderName, 'News')
      await write(
        'set-sender',
        '--surface',
        'changelog',
        '--mode',
        'address',
        '--address-id',
        second.id
      )
      assert.match((await read('sender', '--surface', 'changelog')).from, /news@example\.test/)
      assert.match((await read('sender', '--surface', 'feedback')).from, /help@example\.test/)
      const config = await read('configuration')
      assert.equal(config.senders.changelog.id, second.id)
      assert.equal(config.senders.default.id, added.id)
      assert.equal(config.sendingAddresses.length, 2)
      assert.ok(config.sendingAddresses.every((a) => a.sendable))
      await write('remove-address', second.id)
      assert.match((await read('sender', '--surface', 'changelog')).from, /help@example\.test/)
      await api(base + 'sender', {
        key: 'mail',
        method: 'PUT',
        body: { surface: 'status', mode: 'inbox' },
        status: 400,
      })
      await api(base + 'addresses/' + added.id, {
        key: 'mail',
        method: 'PATCH',
        body: { senderName: 'Name\r\nCc: fake@example.test' },
        status: 400,
      })
    }
  )
  await check(
    'Support may forward, select inbox replies and set trust. Deleting an address cannot remove the inbox',
    async () => {
      const inbound = await support('set-forwarding', '--target', 'Incoming@example.test')
      assert.equal(inbound.forwardingTarget, 'incoming@example.test')
      assert.equal(inbound.config, undefined)
      await support('set-support-sender', '--mode', 'inbox')
      assert.equal((await read('configuration')).senders.support.mode, 'inbox')
      await support('set-trust', '--trust', 'lenient')
      assert.equal((await read('configuration')).inboundRoute.inboundTrust, 'lenient')
      const strict = await support('set-trust', '--trust', 'strict')
      assert.equal(strict.inboundTrust, 'strict')
      await api(base + 'addresses/' + inbound.id, { key: 'mail', method: 'DELETE', status: 400 })
      const cleared = await support('clear-forwarding')
      assert.equal(cleared.route.forwardingTarget, null)
      assert.equal(cleared.route.id, inbound.id)
      await write('remove-address', added.id)
      assert.equal((await read('configuration')).sendingAddresses.length, 0)
      assert.equal(mail.length, 0)
    }
  )
  await check(
    'Adding, editing and removing one forwarding address keeps every other address intact',
    async () => {
      const path = base + 'forwarding',
        key = 'mailSupport'
      const first = 'one@example.test',
        second = 'two@example.test',
        third = 'three@example.test'
      const addresses = async () => (await read('configuration')).forwardingAddresses
      const route = await support('set-forwarding', '--target', first)
      if (process.env.CLI_QA_LEGACY_GATES === '1') {
        for (const args of [
          ['set-forwarding', '--target', second, '--add', 'true'],
          ['set-forwarding', '--target', second, '--previous', first],
          ['clear-forwarding', '--address', second],
        ]) {
          const result = await cli(['email', ...args, '--yes'], { key, code: 1 })
          assert.equal(result.error.code, 'inbound_addresses_unavailable')
        }
        assert.equal((await read('configuration')).inboundRoute.forwardingTarget, first)
        await support('clear-forwarding')
        return
      }
      const added = await support('set-forwarding', '--target', 'Two@example.test', '--add', 'true')
      assert.equal(added.id, route.id)
      assert.deepEqual(await addresses(), [first, second])
      await api(path, {
        key,
        method: 'PUT',
        status: 409,
        body: { forwardingTarget: first, add: true },
      })
      await api(path, {
        key,
        method: 'PUT',
        status: 400,
        body: { forwardingTarget: third, add: true, previous: second },
      })
      await api(path, {
        key,
        method: 'PUT',
        status: 404,
        body: { forwardingTarget: first, previous: 'old@example.test' },
      })
      await support('set-forwarding', '--target', third, '--previous', second)
      await api(path, { key, method: 'DELETE', status: 404, body: { address: second } })
      await api(path, { key, method: 'DELETE', status: 400, body: {} })
      assert.deepEqual(await addresses(), [first, third])
      const after = await support('clear-forwarding', '--address', first)
      assert.equal(after.route.forwardingTarget, third)
      assert.deepEqual(await addresses(), [third])
      await api(path, { key, method: 'DELETE', status: 404, body: { address: first } })
      await support('clear-forwarding', '--address', third)
      assert.deepEqual(await addresses(), [])
      assert.equal((await read('configuration')).inboundRoute.id, route.id)
      assert.equal(mail.length, 0)
    }
  )
}

export async function opmailtest({ cli, api, check, mail }) {
  const key = 'mail'
  const run = async (...args) => (await cli(['email', ...args], { key })).data
  const purposeId = 'feedback.new_comment'
  const sample = ['--purpose', purposeId]
  const address = await run('add-address', '--address', 'help@example.test', '--yes')
  const path = base + 'addresses/' + address.id + '/send-test'
  await check('Localized previews and offline dry runs deliver no mail', async () => {
    await cli(['access', 'explain', 'email', 'test'], { key: 'admin', code: 3 })
    assert.equal(
      (await cli(['access', 'explain', 'email', 'test'], { key })).data.status,
      'conditional'
    )
    const preview = await run('preview', ...sample, '--locale', 'fr')
    assert.ok(preview.html.length > 50 && preview.text.length > 10)
    const en = await run('preview', ...sample, '--locale', 'en')
    assert.notEqual(preview.subject, en.subject)
    assert.match(preview.from, /help@example\.test/)
    await cli(['email', 'test', ...sample, '--dry-run'], { key })
    assert.equal(mail.length, 0)
  })
  await check(
    'Only the approving account can receive samples. Both the API and CLI refuse a caller-supplied recipient',
    async () => {
      for (const k of ['automation', 'mailSupport', 'admin', 'mailReader']) {
        for (const route of [path, base + 'test'])
          await api(route, { key: k, status: 403, method: 'POST', body: { purposeId } })
      }
      await api(base + 'test', {
        key,
        status: 400,
        method: 'POST',
        body: { purposeId, to: 'other@example.test' },
      })
      await api(base + 'test', {
        key: 'mailProduct',
        status: 403,
        method: 'POST',
        body: { purposeId: 'security.magic_link' },
      })
      await cli(['email', 'test', ...sample, '--to', 'other@example.test', '--yes'], {
        key,
        code: 2,
      })
      assert.equal(mail.length, 0)
      const self = await run('test-address', address.id, '--yes')
      assert.equal(self.to, 'opmailtest@example.test')
      assert.equal(mail.length, 1)
      assert.equal(mail[0].from, 'help@example.test')
      assert.deepEqual(mail[0].to, [self.to])
    }
  )
  await check(
    'A product-only grant can send its sample. The hourly limit is shared by all of one person’s keys',
    async () => {
      for (let i = 0; i < 10; i++) {
        const result = await cli(['email', 'test', ...sample, '--yes'], {
          key: i % 2 ? 'mailProduct' : key,
        })
        assert.equal(result.data.to, 'opmailtest@example.test')
        assert.ok(result.data.subject)
      }
      await api(base + 'test', { key, status: 429, method: 'POST', body: { purposeId } })
      assert.equal(mail.length, 11)
      for (const sent of mail) {
        assert.deepEqual(sent.to, ['opmailtest@example.test'])
        assert.ok(sent.bytes > 100)
      }
      const log = await run('log')
      assert.ok(!JSON.stringify(log).includes('@example.test'))
    }
  )
}
