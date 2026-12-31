// Optional vendor checks. Use only the generated corpus, in an isolated
// environment with no network or credentials. No customer input belongs here.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readmeSample } from './readme-sample.mjs'

const [generated, proof, sdk, output] = process.argv.slice(2)
if (!generated || !proof || !sdk || generated === '--help') {
  console.log(
    'Usage: node validate-docs.mjs <generated> <provenance.json> <tools-prefix> [new-report.json]'
  )
  process.exit(generated === '--help' ? 0 : 2)
}
const reference = JSON.parse(await readFile(proof, 'utf8'))
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url))
const versions = { '@readme/cli': '0.6.1', 'fern-api': '5.252.0' }
const dependencies = resolve(sdk, 'node_modules')
for (const [name, version] of Object.entries(versions)) {
  const manifest = JSON.parse(await readFile(join(dependencies, name, 'package.json'), 'utf8'))
  assert.equal(manifest.name, name)
  assert.equal(manifest.version, version)
}
const temporary = await mkdtemp(join(tmpdir(), 'qb-synthetic-docs-'))
const report = { versions, projects: [], controls: [], skipped: ['Fern published redirects'] }

function execute(cwd, program, args, code = 0) {
  const child = spawnSync(program, args, {
    cwd,
    timeout: 120000,
    maxBuffer: 4 * 1024 * 1024,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: temporary,
      TMPDIR: temporary,
      LANG: 'C.UTF-8',
      CI: 'true',
      NO_COLOR: '1',
      DISABLE_TELEMETRY: 'true',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  })
  if (child.error) throw child.error
  assert.equal(child.status, code, (child.stderr + child.stdout).slice(0, 500))
  return { stdout: child.stdout, log: child.stdout + child.stderr }
}

async function copy(input, dest, expected) {
  // Copy regular static files only. Never use configuration or dependencies
  // supplied by an input project to install or launch a build.
  const hash = createHash('sha256')
  const files = []
  for (const item of await readdir(input, { recursive: true, withFileTypes: true })) {
    if (item.isDirectory()) continue
    assert.ok(item.isFile())
    const name = join(item.parentPath, item.name)
      .slice(input.length + 1)
      .replaceAll('\\', '/')
    assert.match(name, /^(?:(?:Synthetic|pages)\/)?(?:[a-z0-9-]+\.mdx?|_order\.yaml|docs\.yml)$/)
    files.push(name)
  }
  for (const name of files.sort()) {
    const raw = await readFile(join(input, name))
    hash.update(JSON.stringify([name, raw.length])).update(raw)
    await mkdir(dirname(join(dest, name)), { recursive: true })
    await writeFile(join(dest, name), raw, { flag: 'wx' })
  }
  assert.equal(hash.digest('hex'), expected)
  return files.filter((f) => /\.mdx?$/.test(f))
}

function lint(dir, code = 0) {
  const { stdout } = execute(
    dir,
    process.execPath,
    [join(dependencies, '@readme/cli/bin/readme.js'), 'lint', '--json'],
    code
  )
  return JSON.parse(stdout)
}

function fern(dir, code = 0) {
  const { log } = execute(
    dir,
    process.execPath,
    [join(dependencies, 'fern-api/cli.cjs'), 'check', '--warnings'],
    code
  )
  // These are offline projects with no deployment instances.
  if (code === 0) assert.match(log, /All checks passed/)
  return log
}

async function checkReadme(name, count, digest) {
  const dir = join(temporary, name),
    docs = join(dir, 'docs')
  if (name === 'tree') digest = await readmeSample(docs)
  else if (name === 'small') {
    const pages = await copy(join(fixtures, 'readme'), join(docs, 'Synthetic'), digest)
    assert.equal(pages.length, count)
    await writeFile(join(docs, '_order.yaml'), '- Synthetic\n')
  } else assert.equal((await copy(join(generated, name), docs, digest)).length, count)
  // A disposable version branch satisfies ReadMe's repository checks.
  // Provide no parent checkout, user Git settings, account or remote.
  execute(dir, 'git', ['init', '-q', '--initial-branch=v1.0', '.'])
  execute(dir, 'git', ['add', 'docs'])
  execute(dir, 'git', [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'Synthetic docs',
  ])
  assert.deepEqual(lint(dir), { ok: true, total: count, errors: [], warnings: [] })
  report.projects.push({ vendor: 'readme', name, pages: count, sha256: digest })
  if (name === 'readme-204') {
    const page = join(docs, 'Synthetic/topic-002000.md')
    const raw = await readFile(page, 'utf8')
    await writeFile(page, raw.replace(/^---\n[\s\S]*?\n---\n/, ''))
    const invalid = lint(dir, 1)
    assert.equal(invalid.total, count)
    assert.deepEqual(
      invalid.errors.map((e) => e.rule),
      ['frontmatter']
    )
    report.controls.push('ReadMe missing title')
  }
}

async function checkFern(name, count, digest) {
  const dir = join(temporary, name),
    content = join(dir, 'fern')
  const pages = await copy(
    name === 'fern-small' ? join(fixtures, 'fern') : join(generated, name),
    content,
    digest
  )
  assert.equal(pages.length, count)
  const config = join(content, 'docs.yml')
  await writeFile(
    config,
    (await readFile(config, 'utf8')) + '\ncheck:\n  rules:\n    broken-links: error\n'
  )
  await writeFile(
    join(content, 'fern.config.json'),
    JSON.stringify({ organization: 'qb-synthetic', version: versions['fern-api'] })
  )
  fern(dir)
  report.projects.push({ vendor: 'fern', name, pages: count, sha256: digest })
  if (name === 'fern-206') {
    const last = join(content, pages.at(-1))
    const raw = await readFile(last, 'utf8')
    await writeFile(last, raw.replace('topic-003000.mdx', 'no-such-target.mdx'))
    assert.match(fern(dir, 1), /broken link to no-such-target\.mdx/)
    report.controls.push('Fern broken link on final page')
  }
}

try {
  await checkReadme('small', 2, reference.fixtureDigests.readme)
  await checkReadme('tree', 6)
  for (const i of [204, 213]) await checkReadme('readme-' + i, 500, reference.expanded.digests[i])
  await checkFern('fern-small', 2, reference.fixtureDigests.fern)
  for (const i of [206, 215]) await checkFern('fern-' + i, 500, reference.expanded.digests[i])
  if (output)
    await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(
    'ReadMe validated 1,008 pages. Fern checked 1,002 pages, skipping published redirects. Both negative controls failed as expected.'
  )
} finally {
  await rm(temporary, { recursive: true, force: true })
}
