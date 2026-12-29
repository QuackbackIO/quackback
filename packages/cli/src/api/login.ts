import { hostname } from 'node:os'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { interactive, question } from '../prompt'
import { object, Problem, sanitize, usage, type Options } from '../result'
import { originOf, tokenOf } from './client'
import { hostLabel, isHosting, type Hosting } from './hosting'
import { isId } from './types'

export type LoginDestination = { origin: string; method: 'key' | 'browser'; expected?: Hosting }
type Discovery = {
  protocol: number
  hosting: Hosting
  deviceLogin: boolean
  operatorSetup: boolean
}

const unsupported = (status?: number) =>
  new Problem(
    'browser_login_unavailable',
    'This workspace did not advertise a compatible browser login.',
    3,
    {
      hint: 'Use auth login --url ORIGIN with an existing scoped key, or update the workspace server.',
    },
    status
  )
const unknown = () =>
  new Problem(
    'login_outcome_unknown',
    'The login could not be confirmed. A key may have been created.',
    12,
    {
      hint: 'Check personal API keys in this workspace before trying again. Revoke any unused CLI key.',
      retryable: false,
    }
  )

class RetryExchange extends Error {
  constructor(readonly mayHaveIssued: boolean) {
    super()
  }
}

async function deviceRequest(
  origin: string,
  body?: object,
  timeout = 12000
): Promise<{ status: number; data: Record<string, unknown> }> {
  let reply: Response
  const exchanging = body && 'deviceCode' in body
  try {
    reply = await fetch(originOf(origin) + '/api/cli', {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeout),
      headers: {
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    if (reply.status >= 300 && reply.status < 400)
      throw new Problem('redirect_refused', 'Enter the final workspace origin directly.')
    if (exchanging && [429, 502, 503, 504].includes(reply.status)) {
      await reply.body?.cancel().catch(() => {})
      throw new RetryExchange(reply.status !== 429)
    }
    if (reply.status === 429)
      throw new Problem('rate_limited', 'Too many login requests. Wait a minute and try again.')
    if (reply.status === 403)
      throw new Problem('login_unavailable', 'This installation declined browser login.', 3, {
        hint: 'Check policy, current membership and personal key permissions with the workspace owner.',
      })
    if (reply.status === 410)
      throw new Problem(
        'login_expired',
        'This approval expired or has already been collected. Start a fresh login.',
        3
      )
    if (
      !reply.ok ||
      !reply.body ||
      !reply.headers.get('content-type')?.toLowerCase().includes('application/json')
    ) {
      await reply.body?.cancel().catch(() => {})
      // Older servers reject unknown fields.
      if (reply.status === 400 && body && 'device' in body && body.device)
        return deviceRequest(origin, { action: 'begin' })
      if (exchanging && reply.status >= 400 && reply.status < 500)
        throw new Problem('login_unavailable', 'The workspace rejected the login request.', 3)
      throw exchanging ? unknown() : unsupported(reply.status)
    }
    const reader = reply.body.getReader()
    const buffers: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const item = await reader.read()
        if (item.done) break
        total += item.value.length
        if (total > 16384) throw exchanging ? unknown() : unsupported()
        buffers.push(item.value)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    const data: unknown = JSON.parse(Buffer.concat(buffers).toString('utf8'))
    if (!object(data)) throw exchanging ? unknown() : unsupported()
    return { status: reply.status, data }
  } catch (e) {
    if (e instanceof Problem || e instanceof RetryExchange) throw e
    if (exchanging) {
      if (e instanceof SyntaxError) throw unknown()
      throw new RetryExchange(true)
    }
    throw new Problem(
      'login_unreachable',
      'Could not reach the selected workspace login service.',
      1,
      {
        hint: 'Verify the workspace origin and use doctor --url ORIGIN.',
      }
    )
  }
}

export async function discover(origin: string): Promise<Discovery> {
  const { data: v } = await deviceRequest(origin)
  if (
    !isHosting(v.hosting) ||
    typeof v.protocol !== 'number' ||
    !Number.isSafeInteger(v.protocol) ||
    v.protocol < 1 ||
    typeof v.deviceLogin !== 'boolean' ||
    typeof v.operatorSetup !== 'boolean'
  )
    throw unsupported()
  return {
    hosting: v.hosting,
    protocol: v.protocol,
    deviceLogin: v.deviceLogin,
    operatorSetup: v.operatorSetup,
  }
}

export async function checkOperatorHost(origin: string) {
  let info: Discovery
  try {
    info = await discover(origin)
  } catch (error) {
    // Older installations have /api/v1/setup but no discovery endpoint.
    if (error instanceof Problem && (error.status === 404 || error.status === 406)) return
    throw new Problem(
      'setup_check_failed',
      'Could not verify setup support at this origin. The operator token was not sent.',
      3,
      {
        hint: 'Check the address with quackback doctor --url ' + origin + '.',
      }
    )
  }
  if (info.hosting !== 'self-hosted' || !info.operatorSetup || info.protocol !== 1)
    throw new Problem(
      'setup_unavailable',
      'This server does not offer compatible self-hosted setup. The operator token was not sent.',
      3,
      {
        hint:
          info.hosting === 'cloud'
            ? 'Use quackback auth login --cloud to select or create a Cloud workspace.'
            : 'Check the server version and setup policy.',
      }
    )
}

function visit(address: string, opts: Options) {
  process.stderr.write(
    (opts.manual ? 'Open in your browser' : 'Opening in your browser') + '\n  ' + address + '\n'
  )
  if (opts.manual) return
  const [executable, args]: [string, string[]] =
    process.platform === 'darwin'
      ? ['/usr/bin/open', [address]]
      : process.platform === 'win32'
        ? ['rundll32.exe', ['url.dll,FileProtocolHandler', address]]
        : ['/usr/bin/xdg-open', [address]]
  // No shell and no user-supplied flags. The browser gets only a fixed page URL.
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    'LANG',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR',
    'XDG_CURRENT_DESKTOP',
    'DBUS_SESSION_BUS_ADDRESS',
    'SystemRoot',
    'LOCALAPPDATA',
    'USERPROFILE',
    'XAUTHORITY',
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  const child = spawn(executable, args, { env, stdio: 'ignore', detached: true, shell: false })
  child.on('error', () => process.stderr.write('Open the printed URL manually.\n'))
  child.unref()
}

async function askOrigin(opts: Options) {
  for (;;) {
    const input = await question(
      'Workspace URL (for example https://feedback.example.org) > ',
      opts
    )
    if (!input) throw new Problem('cancelled', 'No workspace selected.', 3)
    try {
      // The dashboard often lands on /admin. Discard paths but never accept
      // credentials, query parameters or fragments in a pasted workspace URL.
      const url = new URL(input)
      if (
        !url.username &&
        !url.password &&
        !input.includes('\\') &&
        !/[?#\s]/.test(input) &&
        /^https?:\/\//i.test(input)
      )
        return originOf(url.origin)
    } catch {}
    process.stderr.write(
      'Enter an HTTPS workspace address without credentials, query or fragment.\n'
    )
  }
}

async function choice(opts: Options, prompt: string, allowed: Record<string, string>) {
  for (;;) {
    const answer = (await question(prompt, opts)).toLowerCase()
    if (Object.hasOwn(allowed, answer)) return allowed[answer]!
    if (answer === 'q' || answer === 'quit')
      throw new Problem('cancelled', 'No login was saved.', 3)
    process.stderr.write('Choose a listed option or type q to cancel.\n')
  }
}

export async function destination(opts: Options): Promise<LoginDestination> {
  if (opts.newWorkspace && !opts.cloud) usage('Use --new-workspace with --cloud.')
  if (opts.url !== undefined && opts.cloud)
    usage('Choose --url for direct login or --cloud for workspace selection.')
  if (opts.withToken && (opts.browser || opts.manual || opts.cloud))
    usage('Use --with-token with --url only. Browser login never reads a key from stdin.')
  if (opts.url !== undefined) {
    if (opts.manual && !opts.browser)
      usage('Use --manual with --browser to open the printed link yourself.')
    const origin = originOf(opts.url)
    if (opts.browser && !interactive(opts))
      throw new Problem(
        'interaction_required',
        'Browser approvals require a terminal. Use --url and --with-token for scripts.',
        3
      )
    return { origin, method: opts.browser ? 'browser' : 'key' }
  }
  if (opts.withToken || !interactive(opts))
    usage(
      'Supply --url with the workspace origin. Use --with-token to read a key from stdin. Interactive login needs a terminal.'
    )
  const host = opts.cloud
    ? 'cloud'
    : await choice(
        opts,
        'Sign in to Quackback\n  1  Cloud (default)\n  2  Self-hosted\nChoose hosting [1/2] > ',
        {
          '': 'cloud',
          '1': 'cloud',
          cloud: 'cloud',
          '2': 'self-hosted',
          'self-hosted': 'self-hosted',
        }
      )
  if (host === 'self-hosted') {
    const origin = await askOrigin(opts)
    const method = opts.browser
      ? 'browser'
      : await choice(opts, 'Sign in with  1  Browser (default)   2  API key  [1/2] > ', {
          '': 'browser',
          '1': 'browser',
          '2': 'key',
          browser: 'browser',
          key: 'key',
        })
    return { origin, method: method === 'key' ? 'key' : 'browser', expected: 'self-hosted' }
  }
  const action = opts.newWorkspace
    ? 'new'
    : await choice(
        opts,
        'Cloud workspace\n  1  Select in dashboard (default)\n  2  Create a workspace\n  3  Enter a workspace URL\nSelect [1/2/3] > ',
        {
          '': 'dashboard',
          '1': 'dashboard',
          '2': 'new',
          '3': 'direct',
          new: 'new',
          dashboard: 'dashboard',
          direct: 'direct',
        }
      )
  if (action !== 'direct') {
    visit('https://app.quackback.io/' + (action === 'new' ? 'new?create=true' : 'dashboard'), opts)
    process.stderr.write(
      'Sign in and ' +
        (action === 'new' ? 'create' : 'open') +
        ' your workspace. Copy its URL and return here.\n'
    )
  }
  return { origin: await askOrigin(opts), method: 'browser', expected: 'cloud' }
}

export async function browserKey(target: LoginDestination, opts: Options) {
  if (!interactive(opts))
    throw new Problem('interaction_required', 'Browser login needs an interactive terminal.', 3)
  const device =
    opts.device === undefined
      ? Array.from(sanitize(hostname().split('.')[0]).trim())
          .slice(0, 60)
          .join('')
      : sanitize(opts.device).trim()
  if (Array.from(device).length > 60) usage('Use a device name of up to 60 characters.')
  const { origin } = target
  const info = await discover(origin)
  if (target.expected && info.hosting !== target.expected)
    throw new Problem(
      'hosting_mismatch',
      'The server reported ' +
        hostLabel(info.hosting) +
        '. Confirm the hosting choice and workspace URL.',
      3
    )
  if (info.protocol !== 1) throw unsupported()
  if (!info.deviceLogin)
    throw new Problem(
      'login_unavailable',
      'This workspace does not allow new browser sign-ins.',
      3,
      {
        hint: 'Check the personal API key policy with a workspace administrator or sign in with an existing scoped key.',
      }
    )
  if (device) process.stderr.write('Device  ' + device + '\n')
  const answer = await choice(
    opts,
    'Request access to ' + hostLabel(info.hosting) + ' · ' + origin + '? [y/N] > ',
    { y: 'yes', yes: 'yes', n: 'no', no: 'no', '': 'no' }
  )
  if (answer !== 'yes') throw new Problem('cancelled', 'No login was requested.', 3)
  const { data } = await deviceRequest(origin, { action: 'begin', device: device || undefined })
  const { userCode, deviceCode, expiresIn, interval } = data
  if (
    data.protocol !== 1 ||
    typeof userCode !== 'string' ||
    !/^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/.test(userCode) ||
    typeof deviceCode !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(deviceCode) ||
    typeof expiresIn !== 'number' ||
    !Number.isInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > 600 ||
    typeof interval !== 'number' ||
    !Number.isInteger(interval) ||
    interval < 1 ||
    interval > 30
  )
    throw unsupported()
  process.stderr.write(
    'Enter ' + userCode + ' on the workspace page. Choose the access you need and approve it.\n'
  )
  visit(origin + '/settings/api-keys?cli=1', opts)
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  try {
    const end = performance.now() + expiresIn * 1000
    let delay = interval
    let mayHaveIssued = false
    let update = performance.now() + 15000
    process.stderr.write(
      'Waiting for approval. The code expires in ' + expiresIn + ' seconds. Ctrl+C cancels.\n'
    )
    while (performance.now() < end) {
      const remaining = end - performance.now()
      await wait(Math.min(delay * 1000, Math.ceil(remaining)), undefined, {
        signal: stop.signal,
      }).catch((error) => {
        if (!stop.signal.aborted) throw error
      })
      if (stop.signal.aborted) {
        if (mayHaveIssued) throw unknown()
        throw new Problem(
          'cancelled',
          'Login cancelled. This terminal will not collect the approval.',
          3
        )
      }
      if (delay * 1000 >= remaining || performance.now() >= end) break
      if (performance.now() >= update) {
        process.stderr.write(
          'Still waiting for approval · ' +
            Math.ceil((end - performance.now()) / 1000) +
            ' seconds left.\n'
        )
        update = performance.now() + 15000
      }
      let reply
      try {
        reply = await deviceRequest(
          origin,
          { action: 'exchange', deviceCode },
          Math.max(1, Math.min(12000, Math.ceil(end - performance.now())))
        )
      } catch (error) {
        if (!(error instanceof RetryExchange)) {
          if (mayHaveIssued) throw unknown()
          throw error
        }
        // A later refusal cannot rule out a key issued before a lost response.
        mayHaveIssued ||= error.mayHaveIssued
        delay = Math.min(30, delay * 2)
        continue
      }
      delay = interval
      const { data: v, status } = reply
      // Never abandon an in-flight exchange. If a key has just been issued,
      // finish saving it so cancellation does not leave an untracked live key.
      if (status === 202 && v.status === 'pending') {
        mayHaveIssued = false
        continue
      }
      if (
        status !== 200 ||
        v.status !== 'approved' ||
        typeof v.key !== 'string' ||
        !isId(v.workspaceId, 'workspace')
      )
        throw unknown()
      return { key: tokenOf(v.key), workspaceId: v.workspaceId, hosting: info.hosting }
    }
    if (mayHaveIssued) throw unknown()
    throw new Problem(
      'login_expired',
      'The approval window closed. Run auth login again for a new code.',
      3
    )
  } finally {
    process.off('SIGINT', cancel)
  }
}
