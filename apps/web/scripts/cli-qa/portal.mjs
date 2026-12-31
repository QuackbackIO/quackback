import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'

// Fill an ancillary PNG chunk to exercise the exact byte limit.
function pngAtLimit(pic, length) {
  const chunk = Buffer.alloc(length - pic.length)
  chunk.writeUInt32BE(chunk.length - 12)
  chunk.write('qaQA', 4)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return Buffer.concat([pic.subarray(0, -12), chunk, pic.subarray(-12)])
}

export async function opportal({ check, cli, api }) {
  const key = 'portal'
  const current = async () => (await cli(['portal', 'access'], { key: 'portalObserver' })).data
  const edit = async (...args) =>
    (await cli(['portal', 'set-access', ...args, '--yes'], { key })).data
  const path = 'portal/access'
  await check(
    'Opening or restricting the portal requires a personal credential with both settings and access',
    async () => {
      const { revision } = await current()
      const request = { method: 'PATCH', body: { revision, visibility: 'private' } }
      for (const key of ['automation', 'admin', 'admission', 'design', 'settings']) {
        await api(path, { key, status: 403 })
        await api(path, { ...request, key, status: 403 })
      }
      await api(path, { ...request, key: 'portalObserver', status: 403 })
      const changed = await edit(
        '--visibility',
        'private',
        '--revision',
        revision,
        '--allowed-domains',
        '@EXAMPLE.ORG',
        '--open-signup',
        'false',
        '--allow-anonymous',
        'false'
      )
      assert.equal(changed.visibility, 'private')
      assert.deepEqual(changed.allowedDomains, ['example.org'])
      assert.equal(changed.openSignup, false)
      assert.equal(changed.allowAnonymous, false)
      assert.deepEqual(await current(), changed)
      await api(path, { ...request, body: { revision, visibility: 'public' }, key, status: 409 })
      assert.equal((await current()).visibility, 'private')
      for (const data of [
        { allowedSegmentIds: ['segment_01h455vb4pex5vsknk084sn02q'] },
        { allowedDomains: ['https://example.org/'] },
        { allowedDomains: ['guest@example.org'] },
        { support: { enabled: true } },
        { unknown: true },
      ]) {
        await api(path, {
          key,
          method: 'PATCH',
          body: { revision: changed.revision, visibility: 'public', ...data },
          status: 400,
        })
      }
      assert.equal((await current()).revision, changed.revision)
      assert.deepEqual(
        (await edit('--revision', changed.revision, '--widget-sign-in', 'true')).allowedDomains,
        ['example.org']
      )
    }
  )
  const look = async (key) => (await cli(['portal', 'appearance'], { key })).data
  await check(
    'A multi-part publish is atomic across branding and Help Center permissions',
    async () => {
      assert.equal((await look(key)).value.helpCenter, undefined)
      const { revision } = await look('design')
      const patch = {
        revision,
        headerName: 'Knowledge',
        helpCenter: { homepageTitle: 'Help pages' },
      }
      await api('portal/appearance', { key: 'design', method: 'PATCH', body: patch, status: 403 })
      assert.equal((await look('design')).revision, revision)
      const saved = (
        await cli(['portal', 'publish', '--data', '-', '--yes'], { input: JSON.stringify(patch) })
      ).data
      assert.ok(
        saved.parts.includes('headerName') && saved.parts.includes('helpCenter.homepageTitle')
      )
      assert.equal(saved.value.helpCenter.homepageTitle, patch.helpCenter.homepageTitle)
      assert.equal(saved.value.headerName, patch.headerName)
      await api('portal/appearance', { method: 'PATCH', body: patch, status: 409 })
      const current = await look('admin')
      await api('portal/appearance', {
        method: 'PATCH',
        body: {
          revision: current.revision,
          portal: { nav: { items: [{ id: 'redirect', type: 'link', url: 'javascript:void(0)' }] } },
        },
        status: 400,
      })
      assert.equal((await look('admin')).revision, current.revision)
      const nav = {
        items: [{ id: 'docs', type: 'link', url: 'https://example.org/help', label: 'Docs' }],
      }
      const next = await cli([
        'portal',
        'publish',
        '--revision',
        current.revision,
        '--portal',
        JSON.stringify({ nav }),
        '--yes',
      ])
      assert.deepEqual(next.data.value.portal.nav, nav)
    }
  )
  await check('Moderation settings are independent of portal visibility and branding', async () => {
    const before = await current()
    await api('moderation/default', { key, status: 403 })
    const result = await cli([
      'moderation',
      'set-default',
      '--require-approval',
      'all',
      '--hold-images',
      'true',
      '--email-decisions',
      'false',
      '--yes',
    ])
    assert.equal(result.data.moderationDefault.holdImages, true)
    assert.deepEqual((await cli(['moderation', 'default'])).data, result.data)
    assert.deepEqual(await current(), before)
  })
}

async function live(sql, email) {
  const [row] = await sql`select count(*)::int n from verification where identifier in
       (select 'magic-link:' || unnest(magic_link_tokens) from invitation where email=${email} and kind='portal')`
  return row.n
}
export async function opguests({ check, cli, api, mail, sql }) {
  const key = 'portal',
    base = 'portal/invitations'
  const invite = (emails, code = 0) =>
    cli(['portal-invitations', 'create', '--data', '-', '--yes'], {
      key,
      code,
      input: JSON.stringify({ emails }),
    })
  const read = async (...args) =>
    (await cli(['portal-invitations', 'list', ...args], { key: 'portalObserver' })).data
  const email = 'customer@example.test'
  await check(
    'Personal access is explicit. A mixed invitation batch reports partial success and emails customers only',
    async () => {
      for (const key of ['admin', 'automation', 'design', 'admission']) {
        await api(base, { key, status: 403 })
        await api(base, { key, status: 403, method: 'POST', body: { emails: [email] } })
      }
      assert.equal(mail.length, 0)
      const result = await invite(
        [email, 'opguests@example.test', 'Customer@example.test', 'new@example.test'],
        11
      )
      assert.equal(result.error.code, 'portal_invite_incomplete')
      assert.deepEqual(
        result.data.results.map((r) => r.code ?? r.emailSent),
        [true, 'ALREADY_MEMBER', 'INVITE_PENDING', true]
      )
      assert.equal(mail.length, 2)
      assert.deepEqual(
        mail.flatMap((m) => m.to),
        [email, 'new@example.test']
      )
      assert.doesNotMatch(JSON.stringify(result), /inviteLink|token|verify\\?/)
      const invites = await read('--all', '--limit', '1', '--status', 'pending')
      assert.equal(invites.length, 2)
      assert.doesNotMatch(JSON.stringify(invites), /inviteLink|token|verify\\?/i)
      assert.equal((await cli(['invitations', 'list'], { key })).data.length, 0)
    }
  )
  await check(
    'Concurrent senders reserve one pending invite and make one initial delivery',
    async () => {
      const guest = 'one-invite@example.test'
      const requests = await Promise.all(
        Array.from({ length: 5 }, () =>
          api(base, { method: 'POST', key, body: { emails: [guest] } })
        )
      )
      const results = requests.map((r) => r.data.results[0])
      assert.equal(results.filter((r) => r.emailSent).length, 1)
      assert.equal(results.filter((r) => r.code === 'INVITE_PENDING').length, 4)
      assert.equal(mail.flatMap((m) => m.to).filter((address) => address === guest).length, 1)
      assert.equal(await live(sql, guest), 1)
    }
  )
  await check(
    'Resend only emails the original recipient. Team and portal IDs cannot be interchanged. Cancellation revokes both links',
    async () => {
      const id = (await read()).find((i) => i.email === email).id
      await api('invitations/' + id + '/resend', { method: 'POST', key, status: 404 })
      const result = await cli(['portal-invitations', 'resend', id, '--yes'], { key })
      assert.equal(result.data.emailSent, true)
      assert.deepEqual(mail.at(-1).to, [email])
      assert.equal(result.data.inviteLink, undefined)
      assert.equal(await live(sql, email), 2)
      await cli(['portal-invitations', 'cancel', id, '--yes'], { key })
      assert.equal(await live(sql, email), 0)
      assert.equal((await read('--status', 'canceled'))[0].id, id)
      await api(base + '/' + id + '/resend', { method: 'POST', key, status: 404 })
    }
  )
  await check('A held invitation waits for automatic delivery and cannot be resent', async () => {
    const held = 'held-guest@example.test'
    await sql`insert into invitation (id, email, kind, status, expires_at, inviter_id)
      select gen_random_uuid(), ${held}, 'portal', 'held', now() + interval '1 day', user_id
      from principal where role='admin' and user_id is not null limit 1`
    const row = (await read()).find((i) => i.email === held)
    assert.equal(row?.status, 'held')
    const before = mail.length
    const refused = await api(base + '/' + row.id + '/resend', { method: 'POST', key, status: 409 })
    assert.equal(refused.error.code, 'INVITE_HELD')
    const result = await cli(['portal-invitations', 'resend', row.id, '--yes'], { key, code: 1 })
    assert.equal(result.error.serverCode, 'INVITE_HELD')
    assert.equal(await live(sql, held), 0)
    assert.equal(mail.length, before)
    assert.equal((await read()).find((i) => i.id === row.id)?.status, 'held')
    // If the daily allowance never opens up, the release job skips this row.
    await sql`update invitation set created_at=now()-interval '31 days', expires_at=now()-interval '1 day'
      where kind='portal' and email=${held}`
    const expired = await api(base + '/' + row.id + '/resend', { method: 'POST', key, status: 409 })
    assert.equal(expired.error.code, 'INVITE_EXPIRED')
    const afterExpiry = await cli(['portal-invitations', 'resend', row.id, '--yes'], {
      key,
      code: 1,
    })
    assert.equal(afterExpiry.error.serverCode, 'INVITE_EXPIRED')
    assert.equal(await live(sql, held), 0)
    await cli(['portal-invitations', 'cancel', row.id, '--yes'], { key })
    assert.equal(
      (await read('--status', 'canceled')).find((i) => i.id === row.id)?.status,
      'canceled'
    )
    assert.equal(mail.length, before)
  })
}
export async function opnomail({ check, cli }) {
  const key = 'portal'
  await check(
    'If email is disabled, report incomplete delivery. Never return a customer sign-in link',
    async () => {
      const result = await cli(['portal-invitations', 'create', '--data', '-', '--yes'], {
        key,
        code: 11,
        input: JSON.stringify({ emails: ['offline@example.test'] }),
      })
      const [row] = result.data.results
      assert.equal(row.emailSent, false)
      const next = await cli(['portal-invitations', 'resend', row.inviteId, '--yes'], {
        key,
        code: 11,
      })
      assert.equal(next.data.emailSent, false)
      assert.doesNotMatch(JSON.stringify([result, next]), /inviteLink|magic-link|token/i)
      await cli(['portal-invitations', 'cancel', row.inviteId, '--yes'], { key })
    }
  )
}

export async function opnoassets({ check, api, cli }) {
  await check(
    'Missing object storage is discoverable and never returns success for an upload',
    async () => {
      assert.equal((await cli(['assets', 'status'])).data.configured, false)
      await api('assets/icon?fileName=icon.png', {
        key: 'automation',
        method: 'POST',
        body: {},
        status: 503,
      })
    }
  )
}
export async function opassets({ check, cli, file, api, stored }) {
  const pic = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  )
  const filename = 'workspace-private-name.png'
  const setup = async (name) => file(name, pic)
  await setup(filename)
  const send = async (action, name = filename) =>
    (await cli(['assets', action, '--file', name, '--yes'], { key: 'automation' })).data
  await check(
    'Scope checks cover every media type and personal changes are isolated to the key owner',
    async () => {
      const limits = (await cli(['assets', 'status'], { key: 'settings' })).data
      assert.equal(limits.configured, true)
      assert.equal(limits.maxImageBytes, 4 * 1024 * 1024)
      assert.equal(limits.fonts.woff2.maxBytes, 400 * 1024)
      for (const kind of [
        'icon',
        'favicon',
        'header-logo',
        'font',
        'article-image',
        'post-image',
        'changelog-image',
        'agent-avatar',
      ])
        await api('assets/' + kind + '?fileName=icon.png', {
          key: 'settings',
          method: 'POST',
          status: 403,
        })
      for (const method of ['POST', 'DELETE']) {
        await api('profile/avatar', { method, key: 'automation', status: 403 })
        await api('widget/hero', { method, key: 'account', status: 403 })
      }
    }
  )
  await check(
    'Incorrect signatures, active SVG outside header logos and over-limit fonts never reach storage',
    async () => {
      await file('bad.png', 'not an image')
      await api('assets/header-logo?fileName=logo.svg', {
        key: 'automation',
        method: 'POST',
        body: {},
        status: 400,
      })
      await file('font.woff2', Buffer.alloc(400 * 1024 + 1))
      await file(
        'logo.svg',
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><rect x="1" width="90" height="40" fill="red"/></svg>'
      )
      await cli(['assets', 'post-image', '--file', 'bad.png', '--yes'], { code: 1 })
      await cli(['assets', 'icon', '--file', 'logo.svg', '--yes'], { code: 1 })
      await cli(['assets', 'font', '--file', 'font.woff2', '--yes'], { code: 1 })
      await api('assets/font?fileName=font.woff2&fileName=font.woff', {
        key: 'automation',
        method: 'POST',
        status: 400,
      })
      await api('assets/post-image?fileName=bad.png', {
        key: 'automation',
        method: 'POST',
        body: {},
        status: 400,
      })
    }
  )
  await check(
    'An icon, favicon, sanitized header and font are staged. Publish uses the reviewed keys',
    async () => {
      await file('font.woff2', 'wOF2' + '\0'.repeat(128))
      const icon = await send('icon')
      const favicon = await send('favicon')
      const header = await send('header-logo', 'logo.svg')
      const font = await send('font', 'font.woff2')
      for (const asset of [icon, favicon, header, font]) {
        assert.ok(asset.staged)
        assert.ok(!asset.key.includes('private-name'))
        assert.equal(stored(asset.key).length, asset.size)
      }
      assert.match(stored(header.key).toString(), /<svg/)
      const { revision } = (await cli(['portal', 'appearance'])).data
      const logo = { wideKey: header.key, icon: { key: icon.key, faviconKey: favicon.key } }
      const saved = (
        await cli([
          'portal',
          'publish',
          '--revision',
          revision,
          '--logo',
          JSON.stringify(logo),
          '--yes',
        ])
      ).data
      assert.equal(saved.value.logo.wideKey, header.key)
      assert.deepEqual(saved.value.logo.icon, logo.icon)
    }
  )
  await check('Content images use distinct folders and anonymous object names', async () => {
    for (const [kind, folder] of [
      ['agent-avatar', 'assistant-avatars'],
      ['article-image', 'help-center'],
      ['changelog-image', 'changelog-images'],
      ['post-image', 'post-images'],
    ]) {
      const asset = await send(kind)
      assert.equal(asset.key.split('/')[0], folder)
      assert.equal(asset.staged, false)
      assert.doesNotMatch(asset.url, /workspace-private/)
      assert.deepEqual(stored(asset.key), pic)
    }
  })
  await check('Article and profile keys can upload an image exactly at the API limit', async () => {
    const max = 4 * 1024 * 1024
    const image = pngAtLimit(pic, max)
    await file('limit.png', image)
    await file('over.png', pngAtLimit(pic, max + 1))
    for (const [key, group, action] of [
      ['article', 'assets', 'article-image'],
      ['account', 'profile', 'set-avatar'],
    ]) {
      const args = [group, action, '--yes', '--file']
      const item = await cli([...args, 'limit.png'], { key })
      assert.deepEqual(stored(item.data.key), image)
      const { error } = await cli([...args, 'over.png'], { key, code: 1 })
      assert.equal(error.code, 'too_large')
      assert.equal(error.max, max)
      assert.equal(error.current, max + 1)
    }
  })
  await check('An avatar and the messenger image can each be replaced and removed', async () => {
    for (const [group, asset, key] of [
      ['profile', 'avatar', 'account'],
      ['widget', 'hero', 'automation'],
    ]) {
      const add = async () =>
        (await cli([group, 'set-' + asset, '--file', filename, '--yes'], { key })).data
      const first = await add()
      assert.deepEqual(stored(first.key), pic)
      const second = await add()
      assert.notEqual(second.key, first.key)
      assert.equal(stored(first.key), undefined)
      const info = async () => (await cli([group, 'get'], { key })).data
      if (group === 'profile') assert.equal((await info()).hasCustomAvatar, true)
      await cli([group, 'remove-' + asset, '--yes'], { key })
      assert.equal(stored(second.key), undefined)
      if (group === 'profile') assert.equal((await info()).hasCustomAvatar, false)
    }
  })
}
