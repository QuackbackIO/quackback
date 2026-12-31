// Loaded only by the test CLI subprocess. Store fixed labels, never values,
// customer addresses, device codes, request bodies, credentials or URLs.
const { appendFileSync } = require('node:fs')
const { Socket } = require('node:net')
const { isAbsolute } = require('node:path')
const origin = process.env.QB_CLI_EXPECT_LOOPBACK
const ledger = process.env.QB_CLI_REQUEST_LEDGER
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !isAbsolute(ledger))
  throw Error('Run through login.mjs.')
function reject() {
  record('unexpected')
  throw Error('Only the selected loopback workspace is available.')
}
function record(name) {
  appendFileSync(ledger, name + '\n', { mode: 0o600 })
}
// Capture the desktop launcher call without executing an OS browser. Approval
// pages go through the isolated Playwright context. Dashboard links are only
// checked as handoffs. Nothing on the public dashboard is requested.
const childProcess = require('node:child_process')
const start = childProcess.spawn
const links = new Map([
  ['https://app.quackback.io/dashboard', 'select'],
  ['https://app.quackback.io/new?create=true', 'create'],
  [origin + '/settings/api-keys?cli=1', 'approve'],
])
childProcess.spawn = (file, args, options) => {
  if (file === '/usr/bin/secret-tool') return start(file, args, options)
  if (
    file !== '/usr/bin/xdg-open' ||
    args?.length !== 1 ||
    !links.has(args[0]) ||
    options?.shell !== false ||
    options?.stdio !== 'ignore' ||
    !options?.detached ||
    Object.keys(options?.env ?? process.env).some((k) => /^(QUACKBACK_|QB_|NODE_OPTIONS$)/.test(k))
  )
    return reject()
  appendFileSync(ledger + '.launch', links.get(args[0]) + '\n', { mode: 0o600 })
  return Object.assign(new (require('node:events').EventEmitter)(), { unref() {} })
}
require('node:module').syncBuiltinESMExports()
const connect = Socket.prototype.connect
Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0] : args
  const first = opts[0]
  const host = typeof first === 'object' ? first?.host : opts[1]
  const port = typeof first === 'object' ? first?.port : first
  if (host !== '127.0.0.1' || String(port) !== new URL(origin).port) reject()
  return connect.apply(this, args)
}
const request = global.fetch
global.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input)
  const headers = new Headers(init.headers)
  if (url.origin !== origin || url.search || url.hash || init.redirect !== 'manual') reject()
  const auth = headers.has('authorization')
  const method = init.method ?? 'GET'
  const path = url.pathname
  if (!auth && path === '/api/cli') {
    if (method === 'GET') record('discover')
    else if (method === 'POST') {
      const action = JSON.parse(init.body).action
      if (!['begin', 'exchange'].includes(action)) reject()
      record(action)
    } else reject()
  } else if (auth && method === 'GET' && path === '/api/v1/me') record('identity')
  else if (!auth && method === 'GET' && path === '/api/v1/openapi/json') record('spec')
  else if (auth && ['GET', 'PUT'].includes(method) && path === '/api/v1/keys/policy')
    record(method === 'GET' ? 'readPolicy' : 'setPolicy')
  else reject()
  return request(input, init)
}
