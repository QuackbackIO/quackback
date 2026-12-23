// Exercise the real command parser and the request builder in process.
// No requests, user profiles, browser sessions or provider accounts are needed.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { catalog, inputs } from '../../../../../packages/cli/src/api/catalog'
import { prepareInputs } from '../../../../../packages/cli/src/api/inputs'
import { commands } from '../../../../../packages/cli/src/commands'
import { install } from '../../../../../packages/cli/src/registry'
import { ID_PREFIXES } from '@quackback/ids'
import { prefixes, request } from '../../../../../packages/cli/tests/operation-inputs.mjs'
import { label, random } from './generate.mjs'

// Keep the standalone CLI independent of the server workspace. Cross-check
// path fixtures here before generating requests against the real parser.
const serialized = new Set(Object.values(ID_PREFIXES))
for (const [field, prefix] of Object.entries(prefixes))
  assert.ok(serialized.has(prefix), field + ' uses an unknown TypeID prefix')
assert.equal(prefixes.columnId, ID_PREFIXES.roadmap_column)

const { Command } = createRequire(
  new URL('../../../../../packages/cli/package.json', import.meta.url)
)('commander')
const {
  values: { start, rounds, report, packed },
} = parseArgs({
  options: {
    start: { type: 'string', default: '1' },
    rounds: { type: 'string', default: '4' },
    report: { type: 'string' },
    packed: { type: 'boolean' },
  },
})
assert.ok(Number.isSafeInteger(+start) && +start > 0 && +start < 1e8)
assert.ok(Number.isSafeInteger(+rounds) && +rounds >= 1 && +rounds <= 100)
const specs = commands(new Command('quackback'))
const dir = await mkdtemp(join(tmpdir(), 'qb-command-test-'))
const upload = join(dir, 'handbook.pdf')
const file = join(dir, 'input.json')
const counters = {
  schema: 1,
  start: +start,
  rounds: +rounds,
  commands: specs.length,
  operations: catalog.size,
  checked: 0,
  modified: 0,
  dedicated: 0,
  raw: 0,
  named: 0,
  omissions: 0,
  failures: [],
}
const timer = performance.now()
const realFetch = globalThis.fetch
let connections = 0
globalThis.fetch = async () => {
  connections++
  throw Error('The preview must stay offline')
}

let installed
async function invoke(argv) {
  const root = new Command('quackback')
    .exitOverride()
    .configureOutput({ writeOut() {}, writeErr() {} })
  let output
  install(
    root,
    specs,
    (r) => {
      output = r
    },
    argv[0]
  )
  try {
    await root.parseAsync(argv, { from: 'user' })
  } catch (error) {
    installed?.compare(argv, null, error)
    throw error
  }
  installed?.compare(argv, output)
  return {
    output,
    options: root.commands
      .find((c) => c.name() === argv[0])
      .commands.find((c) => c.name() === argv[1])
      .opts(),
  }
}

function vary(ep, r) {
  const original = request(ep)
  const text = JSON.stringify(original)
  // Replace only fixture IDs, preserving their UUID version and variant.
  const suffix = String(r.int(1000000)).padStart(6, '0')
  const data = JSON.parse(
    text.replaceAll('01h455vb4pex5vsknk084sn02q', '01h455vb4pex5vsknk08' + suffix)
  )
  const { body, query } = data
  for (const { name, source, schema } of inputs(ep)) {
    if (schema.enum || schema.const !== undefined || schema.pattern) continue
    if (source === 'query') {
      if (name === 'limit' && schema.type === 'integer')
        query.limit = r.pick(
          [1, 5, 17, 20, 50].filter(
            (n) => n >= (schema.minimum ?? 1) && n <= (schema.maximum ?? 100)
          )
        )
      if (name === 'search' && schema.type === 'string')
        query.search = label(r) + ' & ' + r.pick(['café', 'green:blue', 'a=b?', '"summer"', '50%'])
      if (schema.type === 'boolean' && name !== 'strictCursor') query[name] = r.int(2) === 1
    } else if (
      typeof body[name] === 'string' &&
      ['title', 'name', 'content', 'body', 'description', 'message', 'label'].includes(name)
    ) {
      const value = 'Test ' + label(r) + r.pick([' "a"', ' / b', ' 10%', ' a,b', ' (1)'])
      if (
        Array.from(value).length <= (schema.maxLength ?? 100) &&
        value.length <= (schema.maxLength ?? 100)
      )
        body[name] = value
    }
  }
  if (text !== JSON.stringify(data)) counters.modified++
  return data
}

function encode(flags, r) {
  return r
    .shuffle(flags)
    .flatMap(([flag, value]) =>
      value === undefined ? [flag] : r.int(2) ? [flag, String(value)] : [flag + '=' + value]
    )
}

async function check(ep, seed) {
  const r = random(seed)
  const { args, path, query, body } = vary(ep, r)
  const base = ['api', ep.method.toLowerCase(), r.int(2) ? '/api/v1' + path : path]
  if (ep.dedicated) {
    await assert.rejects(
      () => invoke([...base, '--dry-run']),
      (e) => e.code === 'invalid_usage' && e.message.includes(ep.dedicated)
    )
    counters.dedicated++
    return
  }
  const raw = [['--dry-run']]
  const fields = [['--dry-run']]
  if (ep.binary) {
    raw.push(['--file', upload])
    fields.push(['--file', upload])
  }
  if (Object.keys(query).length) raw.push(['--query', JSON.stringify(query)])
  if (ep.privateInput) {
    await writeFile(file, JSON.stringify(body), { mode: 0o600 })
    raw.push(['--data', '@' + file])
    fields.push(['--data', '@' + file])
  } else if (Object.keys(body).length) {
    raw.push([
      '--data',
      JSON.stringify(Object.fromEntries(r.shuffle(Object.entries(body))), null, r.pick([0, 1, 2])),
    ])
  }
  const a = await invoke([...base, ...encode(raw, r)])
  assert.equal(a.output.meta.sent, false, 'offline preview')
  assert.equal(a.output.meta.offline, true, 'offline preview')
  assert.equal(a.output.data.method, ep.method, 'method')
  assert.equal(a.output.data.path, '/api/v1' + path, 'path')
  assert.equal(a.output.meta.permission, ep.permission, 'permission')
  // The wire values must agree. Local validation labels describe how the
  // caller supplied each field and must match the corresponding invocation.
  const { validation: rawValidation, ...expected } = await prepareInputs(ep, a.options, false)
  const route = { method: ep.method, template: ep.template }
  const rawLabels = new Map()
  const namedLabels = new Map()
  for (const input of inputs(ep)) {
    const source = input.source === 'query' ? query : body
    if (!Object.hasOwn(source, input.name)) continue
    const value = source[input.name]
    const flag = '--' + input.flag
    const option = input.source === 'query' ? '--query' : '--data'
    rawLabels.set(input.name, input.name + ' in ' + option)
    namedLabels.set(input.name, flag)
    fields.push([flag, typeof value === 'string' ? value : JSON.stringify(value)])
  }
  assert.deepEqual(rawValidation, { ...route, labels: rawLabels }, 'API input labels')
  for (const [key, val] of Object.entries(query))
    assert.equal(expected.query[key], String(val), 'query value')
  if (!ep.binary)
    for (const [key, val] of Object.entries(body))
      assert.deepEqual(expected.body?.[key], val, 'body value')
  counters.raw++
  if (ep.command) {
    const b = await invoke([...ep.command.split(' '), ...args, ...encode(fields, r)])
    assert.deepEqual(b.output, a.output, 'equivalent dry runs')
    const { validation, ...actual } = await prepareInputs(ep, b.options, true)
    assert.deepEqual(actual, expected, 'equivalent wire values')
    assert.deepEqual(validation, { ...route, labels: namedLabels }, 'named input labels')
    counters.named++
  }
  const required = ep.parameters.filter((p) => p.in === 'query' && p.required)
  if (ep.binary) {
    // --file supplies a default name, so removing the name is valid.
    const omitted = raw.filter(([k]) => k !== '--file')
    await assert.rejects(
      () => invoke([...base, ...encode(omitted, r)]),
      (e) => e.code === 'invalid_usage'
    )
    counters.omissions++
  } else if (required.length) {
    const subset = { ...query }
    delete subset[r.pick(required).name]
    const omitted = raw.filter(([k]) => k !== '--query')
    omitted.push(['--query', JSON.stringify(subset)])
    await assert.rejects(
      () => invoke([...base, ...encode(omitted, r)]),
      (e) => e.code === 'invalid_usage'
    )
    counters.omissions++
  } else if (!ep.privateInput && ep.body?.required?.length) {
    const subset = { ...body }
    delete subset[r.pick(ep.body.required)]
    const omitted = raw.filter(([k]) => k !== '--data')
    omitted.push(['--data', JSON.stringify(subset)])
    await assert.rejects(
      () => invoke([...base, ...encode(omitted, r)]),
      (e) => e.code === 'invalid_usage'
    )
    counters.omissions++
  }
}

try {
  if (packed) {
    const { installedCommands } = await import('./installed-commands.mjs')
    installed = await installedCommands(dir, counters)
  }
  await writeFile(upload, 'A short synthetic document.', { mode: 0o600 })
  for (let seed = +start; seed < +start + +rounds; seed++) {
    for (const ep of catalog.values()) {
      counters.checked++
      try {
        await check(ep, seed)
      } catch (error) {
        const type = error.name === 'AssertionError' ? 'assertion' : (error.code ?? 'unexpected')
        const line = error.stack?.match(/\/commands.mjs:(\d+)/)?.[1]
        counters.failures.push({ seed, key: ep.key, type, line })
        if (counters.failures.length <= 12) console.error('FAIL', seed, ep.key, type, line)
      }
    }
  }
  if (installed && counters.failures.length === 0) installed.finish()
} finally {
  globalThis.fetch = realFetch
  await rm(dir, { recursive: true, force: true })
}
counters.elapsedMs = Math.round(performance.now() - timer)
counters.connections = connections
if (report)
  await writeFile(report, JSON.stringify(counters, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
console.log(
  counters.checked,
  'operations,',
  counters.named,
  'named,',
  counters.raw,
  'generic,',
  counters.dedicated,
  'dedicated,',
  counters.omissions,
  'omissions,',
  counters.failures.length,
  'failed'
)
if (counters.failures.length || connections) process.exitCode = 1
