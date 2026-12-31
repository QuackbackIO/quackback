import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { rename } from 'node:fs/promises'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const maxImageBytes = 4 * 1024 * 1024
const limits = {
  maxImageBytes,
  maxHeaderSvgBytes: 512 * 1024,
  maxFontBytes: { woff2: 400 * 1024, woff: 600 * 1024, otf: 1024 * 1024, ttf: 1024 * 1024 },
}

async function setup(t, scope, options = {}) {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await mock(t, async ({ url, body }, send, res) => {
    if (url.pathname === '/api/v1/me') {
      await options.beforeReply?.()
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: 'principal_' + suffix,
          scopePrincipalId: null,
          keyKind: 'personal',
          scopes: [scope],
          capabilities: {},
          assetUploadLimits: options.limits,
        },
      })
    }
    if (options.dropped) return res.destroy()
    if (options.truncated || options.stalled) res.setHeader('x-request-id', 'req-413')
    if (options.unfinished) {
      res.writeHead(413, { 'content-type': 'application/json' })
      res.write(JSON.stringify({ error: 'private', code: 'REQUEST_TOO_LARGE' }))
      return
    }
    if (options.stalled) {
      // The proxy sent a refusal but left the connection open.
      res.writeHead(413, { 'content-type': 'application/json', 'content-length': 512 })
      res.flushHeaders()
      setTimeout(() => res.destroy(), 4000).unref()
      return
    }
    if (options.truncated)
      return res.writeHead(413, { 'content-length': 512, connection: 'close' }).end('partial')
    if (options.invalid) return send({ error: { code: 'ASSET_FILE_TYPE' } }, 400)
    if (options.proxy)
      return res
        .writeHead(413, { 'content-type': 'text/html' })
        .end('<html>internal proxy name</html>')
    if (options.other) return send({ code: 'PRIVATE_CODE', error: 'private server message' }, 413)
    if (options.rejected)
      return send({ code: 'REQUEST_TOO_LARGE', error: 'private server message' }, 413)
    send({ data: options.asset ?? { size: body.length } }, 201)
  })
  return { cli, file, calls, env }
}

for (const [kind, prefix, scope, command] of [
  ['article-image', 'help-center', 'write:article', ['articles', 'update', 'article_' + suffix]],
  [
    'changelog-image',
    'changelog-images',
    'write:changelog',
    ['changelog', 'create', '--title', 'Notes'],
  ],
]) {
  test('Markdown accepts the URL returned by assets ' + kind, async (t) => {
    const key = prefix + '/2026/01/41e07a8e-4415-40e4-8e9d-f81126cba432-asset.png'
    const asset = {
      key,
      url: '/api/storage/' + key,
      size: 8,
      contentType: 'image/png',
      staged: false,
    }
    const { file, cli, env } = await setup(t, scope, { asset })
    await file('dot.png', Buffer.alloc(8))
    const upload = await cli(['assets', kind, '--file', 'dot.png', '--yes'], { env })
    await file('draft.md', '![Dot][dot]\n\n[dot]: ' + upload.data.url)
    await cli([...command, '--file', 'draft.md', '--dry-run'], { env })
  })
}

for (const [command, path, scope] of [
  [['assets', 'article-image'], '/api/v1/assets/article-image', 'write:article'],
  [['profile', 'set-avatar'], '/api/v1/profile/avatar', 'write:account'],
]) {
  for (const piped of [false, true]) {
    test(
      command.join(' ') +
        ' checks the workspace limit before uploading ' +
        (piped ? 'stdin' : 'a file'),
      async (t) => {
        const { cli, file, calls, env } = await setup(t, scope, { limits })
        const run = async (size, code) => {
          const bytes = Buffer.alloc(size, 0xff)
          const args = piped
            ? ['--file', '-', '--file-name', 'photo.png']
            : ['--file', await file('photo.png', bytes)]
          return cli([...command, ...args, '--yes'], { env, input: piped ? bytes : '', code })
        }
        const sent = await run(maxImageBytes, 0)
        assert.equal(sent.data.size, maxImageBytes)
        const blocked = await run(maxImageBytes + 1, 1)
        assert.equal(blocked.error.code, 'too_large')
        assert.match(blocked.error.message, /4194305 bytes/)
        assert.match(blocked.error.message, /4194304 bytes/)
        assert.match(blocked.error.hint, /smaller file/i)
        assert.equal(blocked.error.max, maxImageBytes)
        assert.equal(blocked.error.retryable, false)
        assert.deepEqual(
          calls.map((c) => [c.method, c.url.pathname]),
          [
            ['GET', '/api/v1/me'],
            ['POST', path],
            ['GET', '/api/v1/me'],
          ]
        )
      }
    )
  }
}

test('an explicit file name selects the SVG or font limit on named and generic uploads', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:settings', { limits })
  for (const [kind, ext, cap] of [
    ['header-logo', 'SVG', limits.maxHeaderSvgBytes],
    ...Object.entries(limits.maxFontBytes).map(([k, v]) => ['font', k, v]),
  ]) {
    const name = 'upload.' + ext
    const args =
      kind === 'font'
        ? ['api', 'post', '/assets/font', '--query', JSON.stringify({ fileName: name })]
        : ['assets', 'header-logo', '--file-name', name]
    const run = async (n, code) =>
      cli([...args, '--file', await file('source.png', Buffer.alloc(n)), '--yes'], { env, code })
    assert.equal((await run(cap, 0)).data.size, cap)
    const blocked = await run(cap + 1, 1)
    assert.equal(blocked.error.max, cap)
    assert.equal(blocked.error.current, cap + 1)
  }
  assert.equal(calls.filter((c) => c.method === 'POST').length, 5)
})

test('the server can lower a limit and dry runs stay offline', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:settings', {
    limits: { maxImageBytes: 13 },
  })
  const path = await file('secret.png', Buffer.alloc(14))
  const args = ['assets', 'icon', '--file', path]
  const offline = await cli([...args, '--dry-run'], { env })
  assert.equal(offline.data.uploadBytes, 14)
  assert.equal(calls.length, 0)
  const { stderr } = await cli([...args, '--yes', '--human'], { env, code: 1 })
  assert.match(stderr, /14 bytes/)
  assert.match(stderr, /13 bytes/)
  assert.match(stderr, /smaller file/i)
  assert.doesNotMatch(stderr, /secret\.png/)
  assert.deepEqual(
    calls.map((c) => c.url.pathname),
    ['/api/v1/me']
  )
})

for (const [label, options] of [
  ['older server', { rejected: true }],
  ['proxy that sends JSON but never closes the body', { limits, unfinished: true }],
  ['proxy with an unknown code', { limits, other: true }],
  ['proxy with a smaller limit', { limits, proxy: true }],
  ['proxy with a truncated reply', { limits, truncated: true }],
  ['proxy that stops sending after the headers', { limits, stalled: true }],
]) {
  test(
    label + ' returns 413 without a usable size. The CLI never repeats the upload',
    async (t) => {
      const { cli, file, calls, env } = await setup(t, 'write:article', options)
      const path = await file('private.png', Buffer.alloc(1025))
      const result = await cli(['assets', 'article-image', '--file', path, '--yes'], {
        env,
        code: 1,
      })
      assert.equal(result.error.code, 'too_large')
      assert.equal(
        result.error.serverCode,
        options.rejected || options.unfinished ? 'REQUEST_TOO_LARGE' : undefined
      )
      if (options.truncated || options.stalled) assert.equal(result.error.requestId, 'req-413')
      assert.match(result.error.message, /1025 bytes/)
      assert.match(result.error.hint, /smaller file/i)
      assert.equal(result.error.retryable, false)
      assert.equal(result.error.max, undefined)
      assert.doesNotMatch(JSON.stringify(result.error), /4194304|5242880|private|internal proxy/)
      assert.deepEqual(
        calls.map((c) => c.method),
        ['GET', 'POST']
      )
    }
  )
}

test('a connection lost before the upload reply leaves the outcome unknown', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:article', { limits, dropped: true })
  const path = await file('private.png', Buffer.alloc(1025))
  const result = await cli(['assets', 'article-image', '--file', path, '--yes'], {
    env,
    code: 12,
  })
  assert.equal(result.error.code, 'outcome_unknown')
  assert.equal(result.error.retryable, false)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'POST']
  )
})

for (const fault of ['truncated', 'stalled']) {
  test('post creation keeps a 413 when the reply is ' + fault, async (t) => {
    const { cli, calls, env } = await setup(t, 'write:feedback', { [fault]: true })
    const { error } = await cli(
      ['posts', 'create', '--board', 'board_' + suffix, '--title', 'Example', '--yes'],
      { env, code: 1 }
    )
    assert.equal(error.code, 'too_large')
    assert.equal(error.requestId, 'req-413')
    assert.equal(error.retryable, false)
    assert.equal(error.current, undefined)
    assert.match(error.hint, /Shorten the text/)
    assert.deepEqual(
      calls.map((c) => [c.method, c.url.pathname]),
      [
        ['GET', '/api/v1/me'],
        ['POST', '/api/v1/posts'],
      ]
    )
  })
}

test('a size refusal on a write without a body points to the server and proxy limits', async (t) => {
  const { cli, calls, env } = await setup(t, 'write:feedback', { proxy: true })
  const { error } = await cli(['posts', 'delete', 'post_' + suffix, '--yes'], { env, code: 1 })
  assert.equal(error.code, 'too_large')
  assert.equal(error.retryable, false)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'DELETE']
  )
  assert.equal(calls[1].body, null)
  assert.match(error.hint, /server and any proxy/)
  assert.doesNotMatch(error.hint, /text|fewer items/)
})

test('an attachment rejected with 413 keeps the usual request size message', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:feedback', { limits, rejected: true })
  const path = await file('attachment.pdf', Buffer.alloc(1025))
  const result = await cli(['files', 'upload', '--file', path, '--yes'], { env, code: 1 })
  assert.equal(result.error.code, 'too_large')
  assert.match(result.error.hint, /Use a smaller file/)
  assert.equal(result.error.current, undefined)
  assert.deepEqual(
    calls.map((c) => c.url.pathname),
    ['/api/v1/me', '/api/v1/files']
  )
})

for (const [command, method] of [
  [['files', 'upload'], 'POST'],
  [['documents', 'create'], 'POST'],
  [['documents', 'replace', 'assistant_document_' + suffix], 'PUT'],
]) {
  test(command.join(' ') + ' keeps a 413 even if the reply stalls', async (t) => {
    const { cli, file, calls, env } = await setup(t, 'write:feedback', { stalled: true })
    const path = await file('private.pdf', Buffer.alloc(1025))
    const { error } = await cli([...command, '--file', path, '--yes'], { env, code: 1 })
    assert.equal(error.code, 'too_large')
    assert.equal(error.requestId, 'req-413')
    assert.match(error.hint, /Use a smaller file/)
    assert.deepEqual(
      calls.map((c) => c.method),
      ['GET', method]
    )
  })
}

test('the CLI names its own read cap when the workspace has no lower limit', async (t) => {
  for (const advertised of [undefined, 10 * 1024 * 1024]) {
    const { cli, file, calls, env } = await setup(t, 'write:settings', {
      limits: advertised ? { maxImageBytes: advertised } : undefined,
    })
    const name = await file('image.png', Buffer.alloc(5 * 1024 * 1024 + 1))
    const result = await cli(['widget', 'set-hero', '--file', name, '--yes'], { env, code: 2 })
    assert.equal(result.error.code, 'invalid_usage')
    assert.match(result.error.message, /CLI.*5242880 bytes/)
    assert.match(result.error.message, /5242881 bytes/)
    assert.match(result.error.hint, /smaller file/i)
    assert.deepEqual(
      calls.map((c) => c.method),
      ['GET']
    )
  }
})

test('unsupported values cannot move the local cap or block a permitted file', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:settings', { limits })
  const name = await file('icon.png', Buffer.alloc(64))
  for (const size of [0, -1, '4', 1.5, null]) {
    const {
      cli: run,
      env: auth,
      calls: requests,
    } = await setup(t, 'write:settings', { limits: { maxImageBytes: size } })
    await run(['assets', 'icon', '--file', name, '--yes'], { env: auth })
    assert.deepEqual(
      requests.map((c) => c.method),
      ['GET', 'POST']
    )
  }
  const logo = await file('header.PNG', Buffer.alloc(limits.maxHeaderSvgBytes + 1))
  await cli(['assets', 'header-logo', '--file', logo, '--yes'], { env })
  const big = await file('hero.png', Buffer.alloc(limits.maxImageBytes + 1))
  const failure = await cli(['widget', 'set-hero', '--file', big, '--yes'], { env, code: 1 })
  assert.equal(failure.error.max, limits.maxImageBytes)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'POST', 'GET']
  )
})

test('a file replaced during the workspace check is never uploaded', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:article', {
    limits,
    beforeReply: () => rename(next, first),
  })
  const first = await file('photo.png', 'first')
  const next = await file('new.png', 'other')
  const { error } = await cli(['assets', 'article-image', '--file', first, '--yes'], {
    env,
    code: 2,
  })
  assert.match(error.message, /file changed/i)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET']
  )
})

test('article keys get format guidance that does not need access to settings', async (t) => {
  const { cli, file, env } = await setup(t, 'write:article', { limits, invalid: true })
  const path = await file('drawing.svg', '<svg/>')
  const { error } = await cli(['assets', 'article-image', '--file', path, '--yes'], {
    env,
    code: 1,
  })
  assert.match(error.hint, /PNG/)
  assert.doesNotMatch(error.hint, /assets status/)
})

test('missing and empty files fail without a connection', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:account')
  const path = await file('empty.png', Buffer.alloc(0))
  const noFile = await cli(['profile', 'set-avatar', '--file', 'absent.png', '--yes'], { code: 2 })
  assert.equal(noFile.error.code, 'invalid_usage')
  const dry = await cli(['profile', 'set-avatar', '--file', path, '--dry-run'], { code: 2 })
  assert.match(dry.error.message, /non-empty/)
  const live = await cli(['profile', 'set-avatar', '--file', path, '--yes'], { env, code: 2 })
  assert.match(live.error.message, /non-empty/)
  assert.equal(calls.length, 0)
})

test('an older server without limits can still accept an upload', async (t) => {
  const { cli, file, calls, env } = await setup(t, 'write:account')
  const path = await file('image.png', Buffer.alloc(maxImageBytes + 1))
  const result = await cli(['profile', 'set-avatar', '--file', path, '--yes'], { env })
  assert.equal(result.data.size, maxImageBytes + 1)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'POST']
  )
})
