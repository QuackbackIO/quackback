import assert from 'node:assert/strict'
import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withKeyring } from './terminal.mjs'
import { checkWriteRoute } from './common.mjs'

const settingPlan = (label) => [
  'settings',
  'plan',
  'messenger',
  '--file',
  label + '.patch.json',
  '--out',
  label + '.json',
]

const settingApply = (label) => ['settings', 'apply', label + '.json', '--yes']

export async function settings({ cli, check, file, read, dir }) {
  const get = async () => (await cli(['settings', 'get', 'messenger'], { key: 'settings' })).data
  const key = 'automation'
  const original = await get()
  const welcomeMessage = 'Can we help? 🦆\nSupport en français'
  await file('welcome.patch.json', { welcomeMessage })
  await check('Read-only key cannot stage a change', async () => {
    await cli(settingPlan('welcome'), { key: 'settings', code: 1 })
    assert.equal((await get()).revision, original.revision)
  })
  await check('Private dry run, machine exit and no writes before confirmation', async () => {
    const { data, meta } = await cli([...settingPlan('welcome'), '--exit-code'], { code: 10, key })
    assert.equal(meta.applied, false)
    assert.equal(data.revision, original.revision)
    assert.deepEqual(await read('welcome.json'), data)
    assert.equal((await stat(join(dir, 'welcome.json'))).mode & 0o077, 0)
    assert.equal(
      (await cli(['settings', 'apply', 'welcome.json'], { key, code: 3 })).error.code,
      'confirmation_required'
    )
    assert.equal((await get()).revision, original.revision)
  })
  await check('Apply once, refuse stale replay, skip a no-op and undo', async () => {
    const { data, meta } = await cli(settingApply('welcome'), { key })
    assert.equal(meta.receiptSaved, true)
    assert.equal((await get()).value.welcomeMessage, welcomeMessage)
    assert.equal((await cli(settingApply('welcome'), { key, code: 1 })).error.code, 'stale_plan')
    await file('noop.patch.json', { welcomeMessage })
    assert.deepEqual((await cli([...settingPlan('noop'), '--exit-code'], { key })).data.changes, [])
    assert.equal((await cli(['settings', 'apply', 'noop.json'], { key })).data.status, 'noop')
    const undo = ['settings', 'undo', data.receipt.id]
    await cli(undo, { key, code: 3 })
    assert.equal((await cli([...undo, '--yes'], { key })).data.undone, true)
    assert.equal((await get()).value.welcomeMessage, original.value.welcomeMessage)
  })
  await check('An intervening edit prevents undoing over another change', async () => {
    const ids = []
    for (const name of ['one', 'two']) {
      await file(name + '.patch.json', { welcomeMessage: 'New message ' + name })
      await cli(settingPlan(name), { key })
      ids.push((await cli(settingApply(name), { key })).data.receipt.id)
    }
    await cli(['settings', 'undo', ids[0], '--yes'], { key, code: 1 })
    assert.equal((await get()).value.welcomeMessage, 'New message two')
  })
}

export async function releases({ cli, check, file, sql }) {
  const key = 'automation'
  const release = [
    'changelog',
    'publish',
    '--key',
    'org/product@v1.2.3',
    '--title',
    'Product 1.2.3',
    '--file',
    'notes.md',
  ]
  const publish = [...release, '--yes']
  await file('notes.md', '## Faster inbox\n\nNew **shortcuts** for your team.\n')
  await check('Read-only and missing confirmation create nothing', async () => {
    await cli(publish, { key: 'feedback', code: 1 })
    await cli(release, { key, code: 3 })
    assert.equal((await sql`SELECT count(*)::int AS n FROM changelog_entries`)[0].n, 0)
  })
  let receipt
  await check('Three concurrent publishers share exactly one receipt', async () => {
    const receipts = await Promise.all(Array.from({ length: 3 }, () => cli(publish, { key })))
    receipt = receipts[0].data
    for (const { data } of receipts) assert.deepEqual(data, receipt)
    assert.deepEqual((await cli(publish, { key })).data, receipt)
    assert.equal((await sql`SELECT count(*)::int AS n FROM changelog_entries`)[0].n, 1)
    assert.equal((await sql`SELECT count(*)::int AS n FROM changelog_releases`)[0].n, 1)
  })
  await check('Release audit metadata identifies the route and omits release content', () =>
    checkWriteRoute(sql, '/api/v1/changelog/releases', 'Owner')
  )
  await check('Release is visible through the independent reader', async () => {
    const { data } = await cli(['changelog', 'list', '--published', 'true'], { key: 'feedback' })
    assert.equal(data.length, 1)
    assert.equal(data[0].title, 'Product 1.2.3')
    assert.equal(data[0].id, receipt?.id)
    const detail = await cli(['changelog', 'get', data[0].id], { key: 'feedback' })
    assert.match(detail.data.content, /shortcuts/)
  })
  await check('Same key and changed Markdown conflict without a second entry', async () => {
    await file('notes.md', 'Other notes')
    assert.equal((await cli(publish, { code: 1, key })).error.code, 'release_key_conflict')
    assert.equal((await sql`SELECT count(*)::int AS n FROM changelog_entries`)[0].n, 1)
  })
}

export async function profiles({
  lab,
  env,
  cli,
  check,
  dir,
  tty,
  origin,
  workspaceId,
  keys,
  file,
}) {
  await lab.workspace('second', async (other) => {
    await withKeyring(env, async (session) => {
      const saved = { key: null, env: session }
      const login = (url, name) => ['auth', 'login', '--url', url, '--profile', name]
      const secrets = [keys.admin, keys.feedback, other.keys.admin]
      await check(
        'An immediate paste and Ctrl+C hide the key and cancel before saving',
        async () => {
          const out = await tty(login(origin, 'cancelled'), session, {
            prompt: 'API key (hidden)',
            answer: keys.admin + '\x03',
            code: 3,
            secrets,
          })
          assert.match(out, /Login cancelled/)
          assert.deepEqual((await cli(['auth', 'list'], saved)).data, [])
        }
      )
      await check('Hidden terminal login and piped token use a private keyring', async () => {
        const out = await tty(login(origin, 'primary'), session, {
          prompt: 'API key (hidden)',
          answer: keys.admin,
          secrets,
        })
        assert.match(out, /Saved default profile primary for /)
        const result = await cli([...login(other.origin, 'secondary'), '--with-token'], {
          ...saved,
          input: other.keys.admin + '\n',
        })
        assert.equal(result.data.workspaceId, other.workspaceId)
        const metadata = join(dir, 'config/quackback/profiles.json')
        const raw = await readFile(metadata, 'utf8')
        assert.equal((await stat(metadata)).mode & 0o077, 0)
        assert.ok(
          !secrets.some((token) => raw.includes(token)),
          'Unexpected token in profile metadata'
        )
        assert.equal(result.meta.savedDefault, 'primary')
        assert.equal((await cli(['auth', 'status'], saved)).data.identity.workspaceId, workspaceId)
        await cli(['auth', 'switch', 'secondary'], saved)
        const list = await cli(['auth', 'list'], saved)
        assert.equal(list.data.filter((p) => p.active)[0].name, 'secondary')
        assert.equal(list.meta.savedDefault, 'secondary')
      })
      await check(
        'Replacing a key updates the saved access without switching workspaces',
        async () => {
          const args = [...login(origin, 'primary'), '--replace', '--with-token']
          const cancelled = await tty([...login(origin, 'primary'), '--replace'], session, {
            prompt: 'API key (hidden)',
            answer: keys.feedback + '\x03',
            code: 3,
            secrets,
          })
          assert.match(cancelled, /Login cancelled/)
          const current = ['auth', 'status', '--profile', 'primary']
          const before = (await cli(current, saved)).data.identity
          assert.equal(before.workspaceId, workspaceId)
          assert.notDeepEqual(before.scopes, ['read:feedback'])
          const result = await cli(args, { ...saved, input: keys.feedback + '\n' })
          assert.equal(result.meta.replaced, true)
          assert.equal(result.meta.warning, undefined)
          assert.equal(result.meta.savedDefault, 'secondary')
          assert.equal(result.meta.effectiveProfile, 'secondary')
          const status = ['auth', 'status']
          assert.equal((await cli(status, saved)).data.identity.workspaceId, other.workspaceId)
          assert.deepEqual((await cli(current, saved)).data.identity.scopes, ['read:feedback'])
          const refused = await cli(
            [...login(other.origin, 'primary'), '--replace', '--with-token'],
            {
              ...saved,
              input: other.keys.admin + '\n',
              code: 1,
            }
          )
          assert.equal(refused.error.code, 'wrong_workspace')
          assert.deepEqual((await cli(current, saved)).data.identity.scopes, ['read:feedback'])
          const restored = await cli(args, { ...saved, input: keys.admin + '\n' })
          assert.equal(restored.meta.warning, undefined)
          assert.equal(restored.meta.savedDefault, 'secondary')
          assert.deepEqual((await cli(current, saved)).data.identity.scopes, before.scopes)
        }
      )
      await check('Profile and environment precedence across two verified servers', async () => {
        const status = ['auth', 'status']
        assert.equal((await cli(status, saved)).data.identity.workspaceId, other.workspaceId)
        const byEnv = { key: null, env: { ...session, QUACKBACK_PROFILE: 'primary' } }
        assert.equal((await cli(status, byEnv)).data.identity.workspaceId, workspaceId)
        assert.equal(
          (await cli([...status, '--profile', 'secondary'], byEnv)).data.identity.workspaceId,
          other.workspaceId
        )
        await cli([...status, '--profile', 'secondary'], { env: session, code: 2 })
        assert.equal((await cli(['auth', 'switch', 'primary'], saved)).data.profile, 'primary')
        const list = ['posts', 'list']
        for (const post of (await cli(list, saved)).data)
          assert.match(post.title, /^profiles feedback/)
        for (const post of (await cli([...list, '--profile', 'secondary'], saved)).data)
          assert.match(post.title, /^second feedback/)
      })
      await check('Login cannot replace a profile with a different target', async () => {
        const attempt = await cli([...login(other.origin, 'primary'), '--with-token'], {
          ...saved,
          input: other.keys.admin + '\n',
          code: 1,
        })
        assert.equal(attempt.error.code, 'profile_exists')
        assert.equal(
          (await cli(['auth', 'status', '--profile', 'primary'], saved)).data.identity.workspaceId,
          workspaceId
        )
      })
      await check('Cross-workspace apply is refused before any write', async () => {
        await file('choose.patch.json', { welcomeMessage: 'Terminal greeting' })
        await cli(settingPlan('choose'), saved)
        const before = await cli(['settings', 'get', 'messenger', '--profile', 'secondary'], saved)
        const missing = await cli(settingApply('choose'), { ...saved, code: 3 })
        assert.equal(missing.error.code, 'workspace_required')
        assert.match(missing.error.message, /--profile primary/)
        const apply = await cli([...settingApply('choose'), '--profile', 'secondary'], {
          ...saved,
          code: 1,
        })
        assert.equal(apply.error.code, 'wrong_workspace')
        const after = await cli(['settings', 'get', 'messenger', '--profile', 'secondary'], saved)
        assert.equal(before.data.revision, after.data.revision)
      })
      await check(
        'A terminal cancellation does nothing and confirmation applies the reviewed change',
        async () => {
          const args = ['settings', 'apply', 'choose.json']
          const show = ['settings', 'get', 'messenger']
          const start = (await cli(show, saved)).data
          const prompt = 'Continue? [y/N]'
          for (const answer of ['', '\x03', '\x04']) {
            const out = await tty(args, session, { prompt, answer, code: 3, secrets })
            assert.match(out, /No changes made/)
            assert.equal((await cli(show, saved)).data.revision, start.revision)
          }
          await tty(args, session, { prompt, answer: 'yes', secrets })
          assert.equal((await cli(show, saved)).data.value.welcomeMessage, 'Terminal greeting')
        }
      )
      await check(
        'Logging out clears both local handles and leaves server keys valid',
        async () => {
          for (const name of ['primary', 'secondary']) {
            const logout = await cli(['auth', 'logout', '--profile', name], saved)
            assert.equal(logout.data.revoked, false)
            await cli(['posts', 'list', '--profile', name], { ...saved, code: 3 })
          }
          assert.deepEqual((await cli(['auth', 'list'], saved)).data, [])
          assert.equal((await cli(['auth', 'status'])).data.identity.workspaceId, workspaceId)
        }
      )
    })
  })
}
