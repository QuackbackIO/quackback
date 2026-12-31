// Exercise the end-to-end onboarding and import examples, using the installed CLI and one
// disposable workspace. Commands are split into argv, never sent to a shell.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { runLab, safeDiagnostic } from './runtime.mjs'
import { supportsProfiles, terminal, withKeyring } from './terminal.mjs'

const { values } = parseArgs({
  options: { report: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
})
if (values.help) {
  console.log(
    'Usage: node command-examples.mjs [--report <new-file>]\nRun the installed examples against a local test database with Linux keyring support.'
  )
  process.exit(0)
}
const controller = new AbortController()
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => controller.abort())
let stage = 'setup'
const results = []
function argumentsOf({ path, example }, vars) {
  const parts = example.match(/"[^"]*"|[a-zA-Z0-9@_.,/:=-]+/g)
  assert.equal(parts.join(' '), example)
  assert.deepEqual(parts.slice(0, 1 + path.length), ['quackback', ...path])
  return parts.slice(1).map((word) => {
    if (!word.startsWith('"')) return word
    const quoted = word.slice(1, -1)
    if (!quoted.startsWith('$')) return quoted
    const value = vars[quoted.slice(1)]
    assert.ok(typeof value === 'string' && value)
    return value
  })
}

async function exercise(lab) {
  assert.ok(supportsProfiles, 'Need a disposable Linux Secret Service session')
  await lab.workspace('mixed', async ({ dir, origin, workspaceId, keys, boardId, sql }) => {
    const home = {
      ...lab.env,
      HOME: dir,
      USERPROFILE: dir,
      XDG_CONFIG_HOME: join(dir, 'config'),
      NO_COLOR: '1',
    }
    const secrets = Object.values(keys)
    async function read(name) {
      const path = join(dir, name)
      assert.equal((await stat(path)).mode & 0o777, 0o600)
      const raw = await readFile(path, 'utf8')
      assert.ok(!secrets.some((key) => raw.includes(key)))
      return JSON.parse(raw)
    }
    await cp(join(lab.examples, 'feedback'), join(dir, 'export'), { recursive: true })
    await cp(join(lab.examples, 'welcome.json'), join(dir, 'welcome.json'))
    await writeFile(join(dir, 'notes.md'), '## Release notes\n\nNew keyboard shortcuts.\n')
    await withKeyring(home, async (session) => {
      const env = { ...home, ...session }
      const vars = {}
      const run = (args) => {
        controller.signal.throwIfAborted()
        const p = spawnSync(process.execPath, [lab.exe, ...args], {
          cwd: dir,
          env,
          input: '',
          encoding: 'utf8',
          timeout: 30000,
        })
        if (p.error) throw p.error
        assert.ok(!secrets.some((key) => (p.stdout + p.stderr).includes(key)))
        const res = JSON.parse(p.stdout)
        assert.equal(res.schemaVersion, 1)
        if (p.status !== 0 || res.error) {
          const e = Error('Example failed')
          if (/^[a-z_]{1,60}$/.test(res.error?.code)) e.code = res.error.code
          throw e
        }
        return res.data
      }
      const index = run(['commands', '--json'])
      const groups = new Set(index.map((c) => c.path[0]))
      const commands = [...groups].flatMap((group) => run(['commands', group, '--json']))
      assert.equal(commands.length, index.length)
      const list = new Map(commands.map((c) => [c.path.join(' '), c]))
      assert.equal(list.size, commands.length)
      async function example(name, prompt, answer = 'yes') {
        stage = name
        const spec = list.get(name)
        assert.ok(spec, 'Missing or repeated example')
        list.delete(name)
        const args = argumentsOf(spec, vars)
        if (name === 'auth login') {
          assert.deepEqual(args, [
            'auth',
            'login',
            '--url',
            'https://feedback.example.com',
            '--profile',
            'work',
          ])
          args[3] = origin
        } else assert.ok(!args.includes('--url'))
        const result = prompt
          ? await terminal(lab.exe, args, env, { prompt, answer, secrets })
          : run(args)
        results.push({
          name,
          effect: spec.effect,
          example: spec.example,
          terminal: Boolean(prompt),
        })
        return result
      }

      assert.deepEqual((await example('commands'))[0].path, ['posts', 'list'])
      assert.match(
        await example('auth login', 'API key (hidden)', keys.admin),
        /Saved default profile work for /
      )
      await example('auth list')
      await example('auth switch')
      assert.equal((await example('auth status')).identity.workspaceId, workspaceId)
      await example('doctor')
      assert.ok((await example('boards list')).some((b) => b.id === boardId))
      for (const name of ['statuses', 'tags', 'members', 'categories'])
        assert.ok((await example(name + ' list')).length)
      for (const [group, key] of Object.entries({
        posts: 'POST_ID',
        tickets: 'TICKET_ID',
        articles: 'ARTICLE_ID',
        changelog: 'CHANGELOG_ID',
      })) {
        const data = await example(group + ' list')
        assert.ok(data.length)
        vars[key] = data[0].id
        assert.equal((await example(group + ' get')).id, vars[key])
      }
      await example('api get')
      const release = await example('changelog publish')
      assert.equal(release.key, 'org/app@v2')
      assert.ok(run(['changelog', 'list']).some((c) => c.id === release.id))

      await example('settings list')
      const original = await example('settings get')
      await example('settings plan')
      assert.equal((await read('change.json')).revision, original.revision)
      const confirm = 'Continue? [y/N]'
      const changed = await example('settings apply', confirm)
      vars.RECEIPT_ID = /Undo with quackback settings undo (audit_[a-z0-9]+)/.exec(changed)?.[1]
      const setting = () => run(['settings', 'get', 'messenger']).value
      const { welcomeMessage } = JSON.parse(await readFile(join(dir, 'welcome.json'), 'utf8'))
      assert.equal(setting().welcomeMessage, welcomeMessage)
      await example('settings undo', confirm)
      assert.deepEqual(setting(), original.value)

      assert.equal((await example('guide')).id, 'mintlify')
      assert.ok((await example('import sources')).some((s) => s.id === 'canny'))
      const preview = await example('import inspect')
      assert.equal(preview.inventory.posts, 2)
      const map = {
        ...(await read('mapping.json')),
        source: 'csv:examples',
        targetBoardId: boardId,
      }
      await writeFile(join(dir, 'mapping.json'), JSON.stringify(map))
      const plan = await example('import plan')
      assert.equal(plan.totals.create, 2)
      vars.RUN_ID = plan.planId
      assert.deepEqual((await read('plan.json')).review, plan)
      await example('import apply', confirm)
      assert.equal((await example('import status')).status, 'completed')
      const verify = await example('import verify')
      assert.deepEqual((await read('report.json')).data, verify)
      assert.equal(verify.matched, 2)
      assert.equal(verify.summary.historicalVotes, 34)
      assert.equal((await sql`select count(*)::int n from import_record_links`)[0].n, 2)
      await example('auth logout')
      assert.deepEqual(run(['auth', 'list']), [])
      assert.equal(results.length, 34) // The complete onboarding example sequence
      assert.equal(list.size + results.length, commands.length)
    })
  })
  stage = 'save report'
  if (values.report)
    await writeFile(
      values.report,
      JSON.stringify({ sha256: lab.sha256, version: lab.version, results }, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' }
    )
}
try {
  await runLab(exercise, controller.signal, true)
  console.log(
    results.length,
    'installed command examples passed, including',
    results.filter((c) => c.terminal).length,
    'interactive commands.'
  )
} catch (e) {
  // Avoid including raw output, arguments or credentials in test logs.
  const line = /command-examples\.mjs:(\d+)/.exec(e.stack)?.[1]
  console.error(
    'Failed during',
    stage,
    stage === 'setup' ? safeDiagnostic(e) : (e.code ?? e.name),
    line ?? ''
  )
  process.exitCode = 1
}
