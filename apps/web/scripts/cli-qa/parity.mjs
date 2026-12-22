// The checkout runs through Bun. Compare the *installed* npm package on
// each client with Bun on this host, without any workspace or API keys.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { packedFixture } from './packed-fixture.mjs'
import { installCli } from './runtime.mjs'
import { guides, inventories, posts } from './source-contracts.mjs'

const { values } = parseArgs({
  options: {
    client: { type: 'string' },
    report: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.help) {
  console.log(
    'Usage: node parity.mjs [--client <node-wrapper>] [--report <new-file>]\nRun bun run cli:pack first. This downloads nothing and needs no workspace.'
  )
  process.exit(0)
}

const qa = dirname(fileURLToPath(import.meta.url))
const src = resolve(qa, '../../../../packages/cli/src')
const catalog = JSON.parse(await readFile(join(src, 'import/catalog.json'), 'utf8'))
const fixtures = await readdir(join(qa, 'fixtures'))
const specs = { ...posts, ...guides, ...inventories }
assert.deepEqual(fixtures.sort(), Object.keys(specs).sort())
const client = values.client ? resolve(values.client) : process.execPath
const settings = { input: '', encoding: 'utf8', timeout: 30000, maxBuffer: 5 * 1024 * 1024 }
const run = (cmd, args, cwd, env) => {
  const child = spawnSync(cmd, args, { ...settings, cwd, env })
  if (child.error) throw child.error
  assert.equal(child.signal, null, 'Child stopped unexpectedly')
  return child
}
const fileDigest = async (name) =>
  createHash('sha256')
    .update(await readFile(name))
    .digest('hex')
const dir = await mkdtemp(join(tmpdir(), 'quackback-parity-'))
const home = join(dir, 'Demo export #7 – 数据 🦆')
const env = {
  PATH: process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  LANG: 'C.UTF-8',
  TZ: 'Europe/London',
  TMPDIR: dir,
  NO_COLOR: '1',
  CI: 'true',
  XDG_CONFIG_HOME: join(home, 'config'),
}

async function exercise() {
  await mkdir(home, { mode: 0o700 })
  const { exe, examples, sha256, version } = await installCli(dir, env, true)
  const [platform, arch, node] = JSON.parse(
    run(
      client,
      ['-p', 'JSON.stringify([process.platform,process.arch,process.version])'],
      home,
      env
    ).stdout
  )
  const bun = run('bun', ['--version'], home, env).stdout.trim()
  const report = {
    version,
    sha256,
    client: { platform, arch, node },
    bun,
    groups: {},
    results: [],
    checked: 0,
    failed: 0,
  }
  await cp(examples, join(home, 'examples'), { recursive: true })

  async function compare(group, label, args, exit = 0, extra = {}, written = []) {
    const cases = []
    const context = group + ' ' + label
    for (const [cmd, ...prefix] of [
      [client, exe],
      ['bun', '--no-env-file', join(src, 'index.ts')],
    ]) {
      const result = run(cmd, [...prefix, ...args], home, { ...env, ...extra })
      assert.equal(result.status, exit, context + ' exit code via ' + cmd)
      if (args.includes('--json')) assert.equal(JSON.parse(result.stdout).schemaVersion, 1, context)
      const files = {}
      for (const file of written) {
        const path = join(home, file)
        if (exit === 2) {
          await assert.rejects(stat(path), { code: 'ENOENT' })
          continue
        }
        const info = await stat(path)
        if (cmd === 'bun' || platform !== 'win32') assert.equal(info.mode & 0o777, 0o600)
        files[file] = await fileDigest(path)
        await rm(path)
      }
      cases.push({ stdout: result.stdout, stderr: result.stderr, files })
    }
    const [packed, checkout] = cases
    const changed = Object.keys(packed).filter(
      (field) => JSON.stringify(packed[field]) !== JSON.stringify(checkout[field])
    )
    if (changed.length) {
      console.error(context + ' differs in ' + changed.join(', '))
      report.failed++
    }
    report.results.push({ group, label, exit, ok: !changed.length })
    report.checked++
    report.groups[group] = (report.groups[group] || 0) + 1
    if (report.checked % 40 === 0)
      console.log('Compared', report.checked, 'cases,', report.failed, 'different')
  }
  for (const [key, args] of Object.entries({
    docs: ['import', 'inspect', 'examples/docs'],
    feedback: ['import', 'inspect', 'examples/feedback'],
    search: ['commands', '--search', 'top feature requests'],
    source: ['import', 'sources'],
    schema: ['commands', 'import', 'inspect'],
    guide: ['guide', 'import', 'mintlify'],
    help: ['--help'],
    bad: ['import', 'inspect', 'missing.csv'],
    typo: ['import', 'inspec'],
    confirm: ['settings', 'apply', 'does-not-exist.json'],
  })) {
    const exit = ['bad', 'typo', 'confirm'].includes(key) ? 2 : 0
    for (const format of ['--human', '--json'])
      await compare('onboarding', key + format, [...args, format], exit)
  }
  for (const item of catalog)
    await compare('guide', item.id, ['guide', 'import', item.id, '--json'])
  for (const id of fixtures) {
    const name = join(home, id + ' copy')
    const zip = name + '.zip'
    const exit = specs[id].unmapped ? 1 : 0
    await cp(join(qa, 'fixtures', id), name, { recursive: true })
    await packedFixture(name, zip)
    for (const [file, mode] of [
      [name, 'plain'],
      [zip, 'zip'],
    ]) {
      for (const format of ['--human', '--json']) {
        await compare(mode, id + format, ['import', 'inspect', file, '--from', id, format], exit)
      }
    }
    await compare(
      'map',
      id,
      [
        'import',
        'inspect',
        name,
        '--json',
        '--from',
        id,
        '--write-map',
        'map.json',
        '--report',
        'report.json',
      ],
      Object.hasOwn(inventories, id) ? 2 : exit,
      {},
      ['map.json', 'report.json']
    )
  }
  for (const zone of [
    'UTC',
    'Asia/Kathmandu',
    'America/St_Johns',
    'Pacific/Kiritimati',
    'Australia/Lord_Howe',
  ]) {
    for (const id of ['canny', 'uservoice', 'productboard', 'featurebase', 'csv']) {
      await compare(
        'timezone',
        id + '/' + zone,
        ['import', 'inspect', join(home, id + ' copy'), '--from', id, '--json'],
        specs[id].unmapped ? 1 : 0,
        { TZ: zone }
      )
    }
  }
  await assert.rejects(stat(env.XDG_CONFIG_HOME), { code: 'ENOENT' })
  if (values.report)
    await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
  console.log(
    'Compared',
    report.checked,
    'cases on',
    platform,
    arch,
    'with',
    report.failed,
    'differences'
  )
  if (report.failed) process.exitCode = 1
}
try {
  await exercise()
} finally {
  await rm(dir, { recursive: true, force: true })
}
