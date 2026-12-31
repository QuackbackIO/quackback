import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'
import { zip } from './zip.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const principalId = 'principal_' + suffix
const id = 'export_run_' + suffix
const workspaceId = 'workspace_' + suffix
const identity = {
  workspaceId,
  principalId,
  scopePrincipalId: principalId,
  keyKind: 'personal',
  scopes: ['write:exports'],
  capabilities: { exportRead: true, exportCreate: true },
}
const details = (body) => ({
  id,
  status: 'completed',
  sizeBytes: body.length,
  sha256: createHash('sha256').update(body).digest('hex'),
})
const route = '/api/v1/exports/' + id + '/download'
const args = ['exports', 'download', id, '--out', 'data.zip']
const start = ['exports', 'start', '--yes']

test('a pending export exits 11 and keeps the ID for the next download', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const { env, calls } = await mock(t, ({ method, url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    if (method === 'POST') return send({ data: { id, status: 'pending' } }, 201)
    assert.equal(url.pathname, '/api/v1/exports/' + id)
    return send({ data: { id, status: 'running' } })
  })
  const create = ['exports', 'workspace', '--out', 'data.zip', '--yes']
  for (const command of [create, args]) {
    const result = await cli([...command, '--wait', '0'], { env, code: 11 })
    assert.equal(result.error.code, 'export_pending')
    assert.ok(
      result.error.hint.endsWith(
        'quackback exports download ' + id + ' --out workspace.zip --wait 300'
      )
    )
    assert.equal(result.data.id, id)
    assert.equal(result.meta.complete, false)
    assert.ok(!(await readdir(cwd)).includes('data.zip'))
  }
  assert.equal(calls.filter((call) => call.method === 'POST').length, 1)
})

if (process.platform === 'linux') {
  test('export continuation commands use the selected profile and the same archive', async (t) => {
    const { cli, cwd } = await sandbox(t)
    const env = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
    const body = zip({ 'posts.csv': 'title\nExample\n' })
    let ready = false
    let damaged = true
    const selected = await mock(t, ({ method, url }, send, res) => {
      if (url.pathname === '/api/v1/me') return send({ data: identity })
      if (method === 'POST') return send({ data: { id, status: 'pending' } }, 201)
      if (url.pathname === route) {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-length': body.length })
        return res.end(damaged ? Buffer.alloc(body.length) : body)
      }
      assert.equal(url.pathname, '/api/v1/exports/' + id)
      send({ data: ready ? details(body) : { id, status: 'running' } })
    })
    const other = await mock(t, (_, send) =>
      send({ data: { ...identity, workspaceId: 'workspace_' + '0'.repeat(26) } })
    )
    for (const [profile, server] of [
      ['work.', other],
      ['work', selected],
    ])
      await cli(['auth', 'login', '--profile', profile, '--url', server.origin, '--with-token'], {
        input: 'qb_SYNTHETIC_LOGIN\n',
        env,
      })

    const flag = ['--profile', 'work']
    const { stdout } = await cli([...start, ...flag, '--human'], { env })
    const pending = await cli([...args, '--wait', '0'], {
      env: { ...env, QUACKBACK_PROFILE: 'work' },
      code: 11,
    })
    const command =
      'quackback exports download ' + id + ' --out workspace.zip --wait 300 --profile work'
    assert.ok(stdout.trimEnd().endsWith(command))
    assert.ok(pending.error.hint.endsWith(command))
    ready = true
    const failed = await cli([...args, ...flag], { env, code: 1 })
    assert.equal(failed.error.code, 'invalid_archive')
    assert.ok(failed.error.hint.includes('quackback exports get ' + id + ' --profile work '))
    damaged = false
    await cli(pending.error.hint.split('quackback ')[1].split(' '), { env })
    assert.deepEqual(await readFile(join(cwd, 'workspace.zip')), body)
    assert.equal(other.calls.length, 1)
    assert.equal(selected.calls.filter((c) => c.method !== 'GET').length, 1)
  })
}

test('streams archives larger than a JSON page and verifies the exact workspace bytes', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const body = zip({ 'users.csv': randomBytes(17 * 1024 * 1024) })
  const run = details(body)
  let starts = 0
  const { env } = await mock(t, ({ url, headers, body: payload, method }, send, res) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    if (url.pathname === '/api/v1/exports') {
      assert.equal(method, 'POST')
      assert.deepEqual(payload, { workspaceId })
      starts++
      return send({ data: { id, status: 'pending' } }, 201)
    }
    if (url.pathname.endsWith(id)) return send({ data: run })
    assert.equal(url.pathname, route)
    assert.match(headers.accept, /application\/zip/)
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': body.length })
    res.end(body)
  })
  const result = await cli(['exports', 'workspace', '--out', 'data.zip', '--wait', '10', '--yes'], {
    env,
  })
  assert.equal(result.data.checksumVerified, true)
  assert.equal(result.data.sha256, run.sha256)
  const output = join(cwd, 'data.zip')
  assert.deepEqual(await readFile(output), body)
  if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o777, 0o600)
  assert.equal(
    (await cli(['exports', 'workspace', '--out', 'data.zip', '--yes'], { env, code: 1 })).error
      .code,
    'file_exists'
  )
  assert.equal(starts, 1)
})

test('rejects invalid and redirected downloads, keeps preexisting paths and never leaves a partial file', async (t) => {
  const { cli, cwd, file } = await sandbox(t)
  const body = zip({ 'manifest.json': '{}' })
  const run = details(body)
  let mode = 'redirect'
  const { env } = await mock(t, async ({ url }, send, res) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    if (url.pathname.endsWith(id))
      return send({ data: { ...run, ...(mode === 'legacy' ? { sha256: null } : {}) } })
    assert.equal(url.pathname, route)
    if (mode === 'redirect') return send({}, 302, { location: 'https://storage.example.test/' })
    if (mode === 'html') return send({ data: 'not a ZIP' })
    if (mode === 'race') await writeFile(join(cwd, 'data.zip'), 'preserved', { flag: 'wx' })
    const bytes = Buffer.from(body)
    if (mode === 'corrupt') bytes[50] ^= 1
    if (mode === 'truncated')
      return res.writeHead(200, { 'content-type': 'application/zip' }).end(bytes.subarray(0, -10))
    res.writeHead(200, { 'content-type': 'application/zip' }).end(bytes)
  })
  for (const [behavior, expected] of [
    ['redirect', 'redirect_refused'],
    ['html', 'invalid_response'],
    ['truncated', 'invalid_archive'],
    ['corrupt', 'invalid_archive'],
  ]) {
    mode = behavior
    const denied = await cli(args, { env, code: 1 })
    assert.equal(denied.error.code, expected)
    assert.equal(denied.data.id, id)
    assert.deepEqual(await readdir(cwd), [])
  }
  mode = 'legacy'
  const old = await cli([...args.slice(0, -1), 'old.zip'], { env })
  assert.equal(old.data.checksumVerified, false)
  assert.equal(old.data.sha256, run.sha256)
  mode = 'race'
  assert.equal((await cli(args, { env, code: 1 })).error.code, 'file_exists')
  assert.equal(await readFile(join(cwd, 'data.zip'), 'utf8'), 'preserved')
  if (process.platform !== 'win32') {
    await symlink(await file('keep', 'value'), join(cwd, 'link.zip'))
    assert.equal(
      (await cli([...args.slice(0, -1), 'link.zip'], { env, code: 1 })).error.code,
      'file_exists'
    )
  }
  assert.ok(!(await readdir(cwd)).some((name) => name.endsWith('.part')))
})

test('a lost POST is never repeated and generic API commands cannot bypass workspace review', async (t) => {
  const { cli } = await sandbox(t)
  let writes = 0,
    enabled = false
  const { env, calls } = await mock(t, ({ url }, send, res) => {
    if (url.pathname === '/api/v1/me')
      return send({ data: enabled ? identity : { ...identity, capabilities: {} } })
    writes++
    res.destroy()
  })
  await cli(['api', 'post', '/exports', '--data', JSON.stringify({ workspaceId }), '--yes'], {
    env,
    code: 2,
  })
  await cli(['api', 'get', '/exports/' + id + '/download'], { env, code: 2 })
  await cli(['exports', 'workspace', '--out', '-', '--yes'], { env, code: 2 })
  assert.equal(calls.length, 0)
  assert.equal((await cli(start, { env, code: 1 })).error.code, 'export_access_required')
  enabled = true
  const refused = await cli(start.slice(0, -1), { env, code: 3 })
  assert.equal(refused.error.code, 'confirmation_required')
  assert.equal(refused.error.action, 'Start a workspace export')
  assert.match(refused.error.warnings[0], /private notes, messages and personal data/)
  assert.match(refused.error.warnings[1], /seven days/)
  assert.equal(writes, 0)
  assert.match((await cli(start, { env, code: 12 })).error.hint, /exports list/)
  assert.equal(writes, 1)
})
