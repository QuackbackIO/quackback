// A team prepares, applies and checks the same plan from different clients.
// All paths, credentials and databases belong to the disposable local lab.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { runLab } from './runtime.mjs'
import { importPlan } from './common.mjs'
import { auditArticles, auditPosts } from './scale-audit.mjs'
import { articleBatch, mappedPost, postBatch, size, syntheticPost } from './scale-inputs.mjs'

const { values } = parseArgs({
  options: {
    windows: { type: 'string' },
    arm: { type: 'string' },
    report: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.help || !values.windows || !values.arm) {
  console.log(
    'Usage: node handoff.mjs --windows <node-wrapper> --arm <node-wrapper> [--report <new-file>]'
  )
  process.exit(values.help ? 0 : 2)
}
process.umask(0o077)
const clients = [process.execPath, resolve(values.windows), resolve(values.arm)]
const controller = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort())
const result = { clients: [], transfers: [], calls: 0 }
let stage = 'setup'

// Hold the reviewed-import lock in this disposable database until all three
// requests are waiting for it. Queue the intended winner first so the rotation
// covers each client even when the emulators run at different speeds.
async function compete(sql, first, rivals) {
  const pending = []
  const waitFor = async (tx, count) => {
    const deadline = performance.now() + 10000
    while (performance.now() < deadline) {
      controller.signal.throwIfAborted()
      const [row] = await tx`
        select count(*)::int as waiting from pg_locks waiter
        join pg_locks holder using (locktype, database, classid, objid, objsubid)
        where holder.pid = pg_backend_pid() and holder.locktype = 'advisory'
          and holder.granted and not waiter.granted`
      if (row.waiting === count) return
      await delay(50)
    }
    throw Error('Did not observe ' + count + ' overlapping commits')
  }
  let results
  try {
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('quackback:reviewed-import'))`
      pending.push(Promise.allSettled([first()]))
      await waitFor(tx, 1)
      pending.push(Promise.allSettled(rivals.map((apply) => apply())))
      await waitFor(tx, 1 + rivals.length)
    })
  } finally {
    // Release the lock before draining clients, including on a failed check.
    results = (await Promise.all(pending)).flat()
  }
  for (const result of results) if (result.status === 'rejected') throw result.reason
  const [winner, ...stale] = results.map((r) => r.value)
  for (const rival of stale) assert.equal(rival.error.code, 'stale_plan')
  return { winner, queued: results.length, stale: stale.length }
}

async function exercise(lab) {
  const { exe, env, sha256, version } = lab
  Object.assign(result, { sha256, version })
  const io = async (i, args, cwd, credentials = {}, exit = 0) => {
    const { stdout, stderr, actual } = await new Promise((resolve) => {
      const child = execFile(
        clients[i],
        args,
        {
          env: { ...env, ...credentials },
          cwd,
          timeout: 180000,
          signal: controller.signal,
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, stdout, stderr) => resolve({ stdout, stderr, actual: error ? error.code : 0 })
      )
      child.stdin.on('error', () => {})
      child.stdin.end()
    })
    if (actual !== exit)
      console.error(
        'Client',
        i,
        'expected exit',
        exit,
        'got',
        typeof actual === 'number' ? actual : 'no exit code'
      )
    assert.equal(actual, exit)
    assert.equal(stderr, '')
    assert.ok(!credentials.QUACKBACK_API_KEY || !stdout.includes(credentials.QUACKBACK_API_KEY))
    const response = JSON.parse(stdout)
    if (args[0] === exe) {
      assert.equal(response.schemaVersion, 1)
      result.calls++
    }
    return response
  }
  for (const i of clients.keys()) {
    const [platform, arch, node] = await io(
      i,
      ['-p', 'JSON.stringify([process.platform,process.arch,process.version])'],
      lab.dir
    )
    assert.equal(platform + '-' + arch, ['linux-x64', 'win32-x64', 'linux-arm64'][i])
    result.clients.push({ platform, arch, node })
  }
  const allIds = new Set()
  for (const type of ['csv', 'markdown']) {
    const dir = join(lab.dir, type)
    if (type === 'csv') await postBatch(dir, type, 0)
    else await articleBatch(dir, type, 0)
  }
  const accounts = []
  async function rotate(i) {
    // These fixtures each create an admin key and a distinct scoped key.
    if (i < clients.length)
      return lab.workspace(['imports', 'settings', 'releases'][i], async (w) => {
        accounts.push(w)
        await rotate(i + 1)
      })
    assert.equal(new Set(accounts.map((w) => w.workspaceId)).size, 3)
    for (const [writer, w] of accounts.entries()) {
      const next = (writer + 1) % 3
      const reader = (writer + 2) % 3
      const other = accounts[next]
      const run = (client, args, exit = 0, workspace = w, key = 'admin') => {
        if (key) assert.ok(workspace.keys[key], 'Missing fixture credential')
        return io(
          client,
          [exe, ...args, '--no-input', '--json'],
          w.dir,
          key
            ? {
                QUACKBACK_URL: workspace.origin,
                QUACKBACK_API_KEY: workspace.keys[key],
              }
            : {},
          exit
        )
      }
      for (const type of ['csv', 'markdown']) {
        const article = type === 'markdown'
        const source = join(lab.dir, type)
        const name = type + '-map.json'
        const planFile = type + '-review.json'
        const plan = (path) => [...importPlan(source, name, path), '--from', type, '--exit-code']
        stage = 'inspect ' + type + ' on ' + writer
        const scan = await run(
          writer,
          ['import', 'inspect', source, '--from', type, '--write-map', name],
          0,
          w,
          null
        )
        const template = JSON.parse(await readFile(join(w.dir, name), 'utf8'))
        const dest = article
          ? { targetCategoryId: w.categoryId, authorId: w.authorId }
          : mappedPost(type, template, w.boardId)
        await writeFile(
          join(w.dir, name),
          JSON.stringify({ ...template, ...dest, source: type + ':handoff' })
        )
        stage = 'plan ' + type + ' on ' + writer
        const { data } = await run(writer, plan(planFile), 10)
        assert.deepEqual(data.totals, { rows: size, create: size, unchanged: 0 })
        assert.equal(data.sourceDigest, scan.data.source.sha256)
        const apply = ['import', 'apply', planFile]
        const yes = [...apply, '--yes']
        stage = 'check destination on ' + next
        const wrong = await run(next, yes, 1, other)
        assert.equal(wrong.error.code, 'wrong_workspace')
        assert.equal((await run(next, apply, 3)).error.code, 'confirmation_required')
        stage = 'check key on ' + next
        const denied = await run(next, yes, 1, w, 'automation')
        assert.equal(denied.error.code, 'import_not_found')
        const before = article ? 1 : 0
        assert.equal((await w.sql`select count(*)::int n from import_runs`)[0].n, before)
        stage = 'separate reviews for the same rows'
        const rivals = [
          { client: writer, key: 'admin' },
          { client: reader, key: 'automation' },
        ]
        const reserved = new Set([data.planId])
        for (const rival of rivals) {
          rival.path = type + '-other-' + rival.client + '.json'
          const review = await run(rival.client, plan(rival.path), 10, w, rival.key)
          assert.deepEqual(review.data.totals, data.totals)
          assert.equal(review.data.sourceDigest, data.sourceDigest)
          rival.id = review.data.planId
          reserved.add(rival.id)
        }
        assert.equal(reserved.size, clients.length)
        stage = 'simultaneous apply on all clients with ' + next + ' first'
        const { winner, queued, stale } = await compete(
          w.sql,
          () => run(next, yes),
          rivals.map(
            ({ client, key, path }) =>
              () =>
                run(client, ['import', 'apply', path, '--yes'], 1, w, key)
          )
        )
        assert.equal(winner.data.runId, data.planId)
        assert.equal((await w.sql`select count(*)::int n from import_run_reviews`)[0].n, before + 1)
        for (const { client, key, id } of rivals) {
          const missing = await run(client, ['import', 'status', id], 1, w, key)
          assert.equal(missing.error.code, 'import_not_found')
        }
        stage = 'verify on ' + reader
        const verify = ['import', 'verify', data.planId]
        const receipt = await run(reader, verify)
        assert.equal(receipt.meta.matched, size)
        assert.equal(receipt.meta.complete, true)
        const ids = receipt.data.records.map((row) => row.targetId)
        assert.ok(
          receipt.data.records.every((r) => r.action === 'created' && r.match === 'matched')
        )
        for (const id of ids) {
          assert.ok(!allIds.has(id))
          allIds.add(id)
        }
        stage = 'check missing run on ' + reader
        const elsewhere = await run(reader, verify, 1, other)
        assert.equal(elsewhere.error.code, 'import_not_found')
        stage = 'replay the receipt on all clients'
        const repeat = await Promise.allSettled(clients.map((_, i) => run(i, yes)))
        for (const item of repeat) {
          if (item.status === 'rejected') throw item.reason
          assert.equal(item.value.data.runId, data.planId)
        }
        assert.equal((await w.sql`select count(*)::int n from import_runs`)[0].n, before + 1)
        stage = 'repeat plan on ' + reader
        const again = await run(reader, plan('again-' + type + '.json'))
        assert.deepEqual(again.data.totals, { rows: size, create: 0, unchanged: size })
        assert.equal(again.data.sourceDigest, data.sourceDigest)
        stage = 'compare database'
        const stored = article
          ? await auditArticles(w.sql, size, size)
          : await auditPosts(w.sql, size, syntheticPost)
        result.transfers.push({
          type,
          sha256: data.sourceDigest,
          writer,
          appliedBy: next,
          reader,
          stored,
          queued,
          stale,
          refused: [wrong.error.code, denied.error.code, elsewhere.error.code],
          repeated: repeat.length,
          verified: receipt.meta.matched,
          unchanged: again.data.totals.unchanged,
        })
      }
    }
    for (const w of accounts) {
      assert.equal((await w.sql`select count(*)::int n from import_record_links`)[0].n, 1000)
      assert.equal((await w.sql`select count(*)::int n from import_runs`)[0].n, 2)
    }
    result.distinct = allIds.size
  }
  await rotate(0)
}
try {
  result.workspaces = await runLab(exercise, controller.signal, true)
  assert.equal(result.workspaces, 3)
  assert.equal(result.distinct, 3000)
  if (values.report)
    await writeFile(values.report, JSON.stringify(result, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
  console.log(
    'Six plans crossed all three clients. Verified',
    result.distinct,
    'distinct targets in',
    result.workspaces,
    'workspaces.'
  )
} catch (error) {
  const line = /handoff\.mjs:(\d+)/.exec(error.stack)?.[1] ?? '-'
  console.error('Handoff failed during', stage, 'at line', line, error.name)
  process.exitCode = 1
}
