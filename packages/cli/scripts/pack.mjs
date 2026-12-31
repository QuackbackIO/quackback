// Pack without lifecycle hooks and run the installed artifact in an empty directory.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, copyFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const out = join(root, 'out')
const tmp = await mkdtemp(join(tmpdir(), 'quackback-pack-'))
const client = join(tmp, 'trial')
const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, XDG_CONFIG_HOME: join(tmp, 'config') }
for (const key of Object.keys(env)) if (/^(?:QUACKBACK_|npm_config_)/i.test(key)) delete env[key]
const cache = join(tmp, 'cache')
async function npm(cwd, ...args) {
  args.push('--offline', '--ignore-scripts', '--cache', cache, '--no-fund', '--no-audit')
  // Use the Node distribution's npm script on Windows. Keep paths out of a shell.
  const windows = process.platform === 'win32'
  const cmd = windows ? process.execPath : 'npm'
  if (windows)
    args.unshift(join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  return (await execute(cmd, args, { cwd, env })).stdout
}
const files = ['package.json', ...pkg.files].sort()
const archiveMode = (file) => (file === pkg.bin.quackback ? 0o755 : 0o644)
async function sha256(path) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}
async function packFrom(directory, ...args) {
  const results = JSON.parse(await npm(directory, 'pack', '--json', ...args))
  assert.equal(results.length, 1)
  const [pack] = results
  assert.equal(pack.name, pkg.name)
  assert.equal(pack.version, pkg.version)
  assert.equal(pack.filename, 'quackback-cli-' + pkg.version + '.tgz')
  assert.deepEqual(pack.files.map((file) => file.path).sort(), files)
  return pack
}
try {
  await mkdir(client)
  // Check what npm would include from the real checkout before staging it.
  await packFrom(root, '--dry-run')
  const stage = join(tmp, 'package')
  for (const file of files) {
    const dest = join(stage, file)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(join(root, file), dest)
  }
  async function packStage() {
    // A checkout created with umask 077 otherwise changes the archive digest.
    for (const file of files) await chmod(join(stage, file), archiveMode(file))
    return packFrom(stage, '--pack-destination', tmp)
  }
  const pack = await packStage()
  if (process.platform !== 'win32')
    for (const { path, mode } of pack.files) assert.equal(mode, archiveMode(path), path)
  const example = await readFile(join(stage, 'examples/ci/read-feedback.yml'), 'utf8')
  assert.ok(example.includes(pack.filename), 'CI example must use the current tarball filename')
  const tarball = join(tmp, pack.filename)
  const sha = await sha256(tarball)
  const bundle = join(stage, pkg.bin.quackback)
  const original = await sha256(bundle)
  await execute(process.execPath, ['scripts/build.mjs', dirname(bundle)], { cwd: root, env })
  assert.equal(await sha256(bundle), original, 'Bundle is not reproducible')
  await packStage()
  assert.equal(await sha256(tarball), sha, 'Tarball is not reproducible')
  await npm(client, 'install', '--prefix', client, tarball)
  const installed = join(client, 'node_modules', pkg.name)
  const binary = resolve(installed, pkg.bin.quackback)
  const bytes = await readFile(binary)
  assert.deepEqual(bytes, await readFile(join(root, pkg.bin.quackback)))
  // Check the executable npm actually installed. A bare workspace symlink can
  // otherwise expose a machine-specific path inside dependency labels.
  const labels = /^(?:\/\/ |[ \t]*["'])(?:\.\.\/)+[^\r\n"']*node_modules\//m
  assert.ok(
    !labels.test(bytes.toString('utf8')),
    'Bundle contains dependency paths from the build machine'
  )
  async function run(...args) {
    const { stdout, stderr } = await execute(
      process.execPath,
      [binary, ...args, '--json', '--no-input'],
      { cwd: client, env }
    )
    assert.equal(stderr, '')
    const result = JSON.parse(stdout)
    assert.equal(result.schemaVersion, 1)
    assert.equal(result.error, null)
    return result.data
  }
  assert.equal((await run('--version')).version, pkg.version)
  assert.equal((await run('commands', 'posts', 'list')).effect, 'read')
  assert.equal((await run('import', 'sources')).length, 89)
  const feedback = await run('import', 'inspect', join(installed, 'examples', 'feedback'))
  assert.equal(feedback.inventory.posts, 2)
  assert.equal(feedback.inventory.historicalVotes, 34)
  const docs = await run('import', 'inspect', join(installed, 'examples', 'docs'))
  assert.equal(docs.inventory.articles, 2)
  assert.equal(docs.inventory.internalLinks, 2)
  await mkdir(out, { recursive: true })
  await copyFile(tarball, join(out, pack.filename))
  await writeFile(join(out, pack.filename + '.sha256'), sha + '  ' + pack.filename + '\n')
  process.stdout.write(
    `Offline install passed. Verified ${pack.files.length} files in out/${pack.filename}\nSHA-256 ${sha}\n`
  )
} finally {
  await rm(tmp, { recursive: true, force: true })
}
