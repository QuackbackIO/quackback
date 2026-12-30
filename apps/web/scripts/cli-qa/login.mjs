// Exercise browser approval at the selected origin, using the installed archive,
// a real pseudo-terminal, a disposable Linux Secret Service and local Mailpit.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { writeFile, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { promisify, parseArgs } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium, expect, firefox, webkit } from '@playwright/test'
import { runLab } from './runtime.mjs'
import { withKeyring, supportsProfiles, terminal } from './terminal.mjs'
const { values } = parseArgs({
  options: {
    engine: { type: 'string', default: 'chromium' },
    locale: { type: 'string' },
    report: { type: 'string' },
    lifecycle: { type: 'boolean' },
    stalePolicy: { type: 'boolean' },
    reassign: { type: 'boolean' },
    width: { type: 'string', default: '1100' },
    launcher: { type: 'boolean' },
    journey: { type: 'string', default: 'direct' },
    mode: { type: 'string', default: 'both' },
  },
})
const { engine, journey, locale } = values
let approvalMessages
if (locale !== undefined) {
  assert.match(locale, /^[a-z]{2,3}(-[a-z]{2})?$/)
  assert.ok(journey === 'direct' && !values.lifecycle, 'Use --locale with direct approval only')
  const url = new URL(`../../src/locales/${locale}.json`, import.meta.url)
  approvalMessages = JSON.parse(await readFile(url, 'utf8'))
}
function approvalText(id, fallback) {
  if (!approvalMessages) return fallback
  const text = approvalMessages['oauthDevice.' + id]
  assert.ok(typeof text === 'string' && text.trim(), 'Missing device message ' + id)
  return text
}
const width = Number(values.width)
assert.ok(Number.isInteger(width) && width >= 320 && width <= 1920)
assert.ok(!values.reassign || values.lifecycle)
assert.ok(['direct', 'wizard', 'new'].includes(journey))
const { QB_CLI_MAILPIT_PORT, QB_CLI_SMTP_PORT } = process.env
const port = Number(QB_CLI_MAILPIT_PORT),
  mailpitPort = Number(QB_CLI_SMTP_PORT)
assert.ok(
  [port, mailpitPort].every((x) => Number.isInteger(x) && x > 1024 && x < 65536),
  'Set the dedicated loopback test mailbox ports.'
)
assert.ok(values.report && supportsProfiles && ['chromium', 'firefox', 'webkit'].includes(engine))
assert.ok(['both', 'self-hosted', 'cloud'].includes(values.mode))
process.umask(0o077)
const controller = new AbortController()
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => controller.abort())
const report = {
  started: new Date().toISOString(),
  ...(locale ? { locale } : {}),
  engine,
  journey,
  width,
  node: process.version,
  calls: 0,
  flows: [],
  offsite: 0,
}
let phase = 'setup'
const step = (s) => {
  phase = s
  console.log(s)
}
const inbox = 'http://127.0.0.1:' + port
const command = promisify(execFile)
async function inboxMessage(path) {
  const result = await fetch(inbox + path, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  assert.ok(result.ok)
  return result.json()
}
async function mailbox(email) {
  const result = await inboxMessage(
    '/api/v1/search?query=' + encodeURIComponent('to:"' + email + '"') + '&limit=20'
  )
  return (result.messages ?? []).filter((m) => m.To.some((x) => x.Address === email))
}
async function signIn(ctx, origin, name, page) {
  const email = name + '@example.test'
  const existing = new Set((await mailbox(email)).map((m) => m.ID))
  if (page) {
    step('signed-out workspace opens the sign-in dialog')
    const field = page.locator('input[type="email"]').first()
    await field.waitFor()
    assert.equal(new URL(page.url()).searchParams.get('callbackUrl'), '/settings/api-keys?cli=1')
    await field.fill(email)
    await field.press('Enter')
    step('select email sign-in')
    await page.getByRole('button', { name: 'Email me a sign-in link instead', exact: true }).click()
    await page.getByRole('button', { name: 'Continue with email', exact: true }).click()
  } else {
    const response = await ctx.request.post('/api/auth/portal-signin', {
      headers: { Origin: origin },
      data: { email, callbackURL: '/settings/api-keys' },
      maxRedirects: 0,
    })
    assert.equal(response.status(), 200)
  }
  step('waiting for synthetic sign-in email')
  let message
  const until = Date.now() + 30000
  while (Date.now() < until && !message) {
    message = (await mailbox(email)).find((m) => !existing.has(m.ID))
    if (!message) await wait(300)
  }
  assert.ok(message)
  const body = await inboxMessage('/api/v1/message/' + encodeURIComponent(message.ID))
  const otp = (body.Text || body.HTML?.replace(/<[^>]*>/g, ' ')).match(/\b\d{6}\b/)?.[0]
  assert.ok(otp, 'Expected a test sign-in email')
  step('synthetic browser sign-in')
  if (page) {
    await page.locator('input[autocomplete="one-time-code"]').fill(otp)
    await page.waitForURL(
      (u) =>
        u.origin === origin &&
        u.pathname === '/settings/api-keys' &&
        u.searchParams.get('cli') === '1'
    )
    return
  }
  const complete = await ctx.request.post('/api/auth/sign-in/email-otp', {
    headers: { Origin: origin },
    data: { email, otp },
    maxRedirects: 0,
  })
  assert.equal(complete.status(), 200)
}
function terminalLinks(output) {
  return Array.from(output.matchAll(/https?:\/\/[^\s)]+/gi), ([link]) => new URL(link))
}

async function login(lab, w, ctx, env, hosting, interrupt = false) {
  const quote = (x) => "'" + x.replaceAll("'", "'\\''") + "'"
  const args = interrupt
    ? ['--url', w.origin, '--browser']
    : journey === 'wizard'
      ? []
      : hosting === 'self-hosted'
        ? ['--url', w.origin, '--browser']
        : journey === 'new'
          ? ['--cloud', '--new-workspace']
          : ['--cloud']
  const cmd = [
    process.execPath,
    lab.exe,
    'auth',
    'login',
    '--profile',
    interrupt ? 'cancelled' : 'demo',
    ...(values.launcher && !interrupt ? [] : ['--manual']),
    ...args,
  ]
    .map(quote)
    .join(' ')
  const child = spawn('/usr/bin/script', ['-qefc', cmd, '/dev/null'], {
    cwd: env.HOME,
    env: { ...env, SHELL: '/bin/sh', TERM: 'xterm-256color' },
  })
  report.calls++
  const ended = once(child, 'close')
  let output = '',
    finished = false
  child.stdout.on('data', (c) => (output += c))
  child.stderr.on('data', (c) => (output += c))
  child.stdin.on('error', () => {})
  child.once('close', () => (finished = true))
  async function until(match) {
    const end = Date.now() + 35000
    while (!match.test(output) && Date.now() < end && !finished) await wait(80)
    if (!match.test(output)) {
      console.error(
        'Terminal state:',
        JSON.stringify({
          finished,
          chars: output.length,
          error: /Error \(([a-z0-9_]+)\)/.exec(output)?.[1],
        })
      )
      throw Error('Terminal stopped')
    }
  }
  try {
    if (!interrupt && journey === 'wizard') {
      step('hosting choice at terminal')
      await until(/Choose hosting \[1\/2\]/)
      assert.match(output, /1  Cloud/)
      assert.doesNotMatch(output, /Cloud \(default\)/)
      assert.match(output, /Self-hosted/)
      assert.equal(terminalLinks(output).length, 0)
      child.stdin.write('\n')
      await until(/Choose a listed option[\s\S]*Choose hosting/)
      assert.doesNotMatch(output, /Cloud workspace/)
      assert.equal(terminalLinks(output).length, 0)
      child.stdin.write(hosting === 'cloud' ? '1\n' : '2\n')
    }
    if (!interrupt && hosting === 'cloud') {
      step('Cloud workspace selection')
      if (journey !== 'new') {
        await until(/Select \[1\/2\/3\]/)
        child.stdin.write(journey === 'wizard' ? '\n' : '3\n')
      }
      await until(/Workspace URL/)
      if (journey !== 'direct') {
        const link =
          'https://app.quackback.io/' + (journey === 'new' ? 'new?create=true' : 'dashboard')
        assert.ok(terminalLinks(output).some((url) => url.href === link))
        assert.match(output, values.launcher ? /Opening in your browser/ : /Open in your browser/)
      }
      child.stdin.write(w.origin + '/admin\n')
    } else if (!interrupt && journey === 'wizard') {
      await until(/Workspace URL/)
      child.stdin.write(w.origin + '\n')
      await until(/Browser \(default\)/)
      child.stdin.write('\n')
    }
    step('explicit origin confirmation')
    await until(/Request access to .* \[y\/N\]/)
    const links = terminalLinks(output)
    assert.ok(links.some((url) => url.origin === w.origin))
    if (hosting === 'self-hosted' || journey === 'direct') {
      // The URL prompt also shows an example address.
      const allowed = new Set([w.origin, 'https://feedback.example.org'])
      assert.ok(links.every((url) => allowed.has(url.origin)))
    }
    child.stdin.write('y\n')
    await until(/Waiting for approval/)
    const code = output.match(/Enter ([A-Z2-9]{5}-[A-Z2-9]{5}) on/)?.[1]
    assert.ok(code)
    const address = w.origin + '/settings/api-keys?cli=1'
    assert.ok(output.includes(address))
    if (interrupt) {
      child.stdin.write('\x03')
      await until(/Login cancelled/)
      child.stdin.end()
      const [status] = await ended
      assert.equal(status, 3)
      assert.doesNotMatch(output, /Saved default profile /)
      return
    }
    const page = await ctx.newPage()
    page.setDefaultTimeout(30000)
    await page.setViewportSize({ width, height: 830 })
    step('open device authorization in the browser')
    page.on('pageerror', (e) => console.log('Web error', e.name))
    const res = await page.goto(address, { waitUntil: 'domcontentloaded' })
    console.log(
      'Authorization page HTTP',
      res?.status(),
      new URL(page.url()).pathname.replace(/[^a-z\/-]/gi, '').slice(0, 75)
    )
    if (journey !== 'direct') await signIn(ctx, w.origin, w.name, page)
    const input = page.locator('#cli-user-code')
    if (locale) {
      step('check the localized approval prompt')
      await page.getByLabel(approvalText('ready.codeLabel'), { exact: true }).waitFor()
      await page.getByText(approvalText('ready.warning'), { exact: true }).waitFor()
      assert.equal(await input.evaluate((field) => getComputedStyle(field).direction), 'ltr')
      assert.equal(await input.inputValue(), '')
    }
    await input.fill(code)
    step('select read access')
    const submit = page.getByRole('button', {
      name: approvalText('ready.approve', 'Approve'),
      exact: true,
    })
    assert.ok(await submit.isDisabled())
    const scope = (key) => approvalMessages['portal.settings.apiKeys.scope.' + key]
    const readFeedback = locale
      ? scope('chipName').replace('{domain}', scope('feedback')).replace('{level}', scope('read'))
      : 'Feedback: Read'
    await page.getByRole('button', { name: readFeedback, exact: true }).click()
    // Approve waits for the code lookup.
    await expect(submit).toBeEnabled()
    step('check the code, scope and approval controls fit the viewport')
    const fit = await page.locator('#cli-user-code').evaluate(async (input) => {
      await document.fonts.ready
      const dialog = input.closest('[role="dialog"]')
      if (!dialog) return { error: 'no dialog' }
      const boundary = dialog.getBoundingClientRect()
      const overflow = [...dialog.querySelectorAll('input,button:not([hidden])')].filter((item) => {
        const rect = item.getBoundingClientRect()
        return rect.width > 0 && (rect.left < boundary.left - 1 || rect.right > boundary.right + 1)
      })
      // A row can fit the viewport by giving the description a single
      // character per line. Keep a readable column or let its controls wrap.
      const descriptions = new Set(
        [...dialog.querySelectorAll('button[aria-pressed]')].map(
          (button) => button.parentElement?.previousElementSibling
        )
      )
      const readable =
        descriptions.size > 0 &&
        [...descriptions].every(
          (text) => text && text.clientWidth >= 140 && text.scrollWidth <= text.clientWidth + 1
        )
      return {
        fits: boundary.left >= -1 && boundary.right <= window.innerWidth + 1,
        readable,
        clipped: overflow.length,
        extra: Math.max(0, dialog.scrollWidth - dialog.clientWidth - 1),
      }
    })
    if (!fit.fits || !fit.readable || fit.clipped || fit.extra)
      console.log('Dialog dimensions', fit)
    assert.deepEqual(fit, { fits: true, readable: true, clipped: 0, extra: 0 })
    step('approve a scoped personal key')
    await submit.click()
    await page
      .getByRole('heading', { name: approvalText('done.approvedTitle', 'Approved'), exact: true })
      .waitFor()
    step('collect approval')
    await until(/Saved default profile demo for /)
    child.stdin.end()
    const [status] = await ended
    assert.equal(status, 0)
    assert.ok(!/qb_[a-z0-9]{20,}/i.test(output))
  } finally {
    if (!finished) {
      child.stdin.write('\x03')
      child.stdin.end()
      child.kill('SIGTERM')
      await ended
    }
  }
}
// These are all synthetic owners, sessions and personal grants in databases
// created, seeded and removed by runLab. Only the outcomes leave the fixture.
async function verifyLifecycle(lab, w, ctx, env, requests) {
  const detail = {
    policyPath: values.stalePolicy ? 'stale' : 'command',
    revoked: false,
    menus: [],
    declined: false,
    expired: false,
    collected: 0,
    latePolls: 0,
    signedOut: false,
    policy: false,
  }
  const { origin, sql } = w
  const active = async () =>
    Number(
      (
        await sql.unsafe(
          "select count(*)::int as n from api_keys where name='Quackback CLI' and kind='personal' and revoked_at is null and expires_at>now()"
        )
      )[0].n
    )
  const approvals = async () =>
    Number(
      (
        await sql.unsafe(
          "select count(*)::int as n from verification where identifier like 'cli:login:%'"
        )
      )[0].n
    )
  const fixture = await sql.unsafe('select current_database() as db,slug from settings')
  assert.equal(fixture.length, 1)
  assert.ok(
    /^qb_cli_test_[a-f0-9]{12}_(selfbilling|cloudfree)$/.test(fixture[0].db) &&
      fixture[0].slug === 'cli-' + w.name
  )
  async function verifyCreationEvents(count) {
    // Read counts only. The target must belong to the approving teammate.
    const [row] = await sql.unsafe(`
      select count(*)::int as total, count(distinct a.target_id)::int as targets,
        count(*) filter (where a.actor_user_id=p.user_id and a.target_type='api_key'
          and a.event_outcome='success' and a.after_value->>'kind'='personal'
          and a.after_value->>'name'=k.name)::int as attributed
      from audit_log a
      left join api_keys k on k.key_prefix=a.after_value->>'keyPrefix'
      left join principal p on p.id=k.created_by_id
      where a.event_type='api_key.created' and a.after_value->>'name'='Quackback CLI'
    `)
    assert.deepEqual([row.total, row.targets, row.attributed], [count, count, count])
    detail.creationEvents = count
  }
  assert.equal(await active(), 1)
  await verifyCreationEvents(1)

  async function post(body) {
    const res = await fetch(origin + '/api/cli', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
    assert.match(res.headers.get('cache-control'), /no-store/)
    if (res.status === 200 && body.action === 'begin') return res.json()
    if (res.status === 200 && body.action === 'exchange') {
      const result = await res.json()
      assert.ok(result.status === 'approved' && typeof result.key === 'string')
    } else await res.body?.cancel()
    return res.status
  }
  const begin = async () => {
    const item = await post({ action: 'begin' })
    assert.ok(typeof item.deviceCode === 'string' && item.userCode && item.expiresIn === 300)
    assert.equal(await approvals(), 1)
    return item
  }
  const poll = (item) => post({ action: 'exchange', deviceCode: item.deviceCode })
  const expire = async () => {
    // Advance only the isolated fixture's login deadline, never the host clock.
    const changed = await sql.unsafe(
      "update verification set expires_at=now()-interval '1 second' where identifier like 'cli:login:%' returning 1"
    )
    assert.equal(changed.length, 1)
  }
  async function approve(item, choice = 'Feedback: Read') {
    const page = await ctx.newPage()
    try {
      await page.goto(origin + '/settings/api-keys?cli=1', { waitUntil: 'domcontentloaded' })
      await page.locator('#cli-user-code').fill(item.userCode)
      await page.getByRole('button', { name: choice, exact: true }).click()
      await page.getByRole('button', { name: 'Approve', exact: true }).click()
      await page.getByRole('heading', { name: 'Approved', exact: true }).waitFor()
    } finally {
      await page.close()
    }
    assert.equal(await active(), 0)
    assert.equal(await approvals(), 1)
  }
  async function revoke() {
    const page = await ctx.newPage()
    try {
      await page.setViewportSize({ width, height: 830 })
      await page.goto(origin + '/settings/api-keys', { waitUntil: 'domcontentloaded' })
      const button = page.getByRole('button', { name: 'Actions for Quackback CLI', exact: true })
      step('wait for the workspace key menu to become interactive')
      // Match e2e/utils/helpers.ts on the exact control. A server-rendered
      // trigger can be visible before React handles its first click.
      await button.waitFor({ state: 'visible' })
      const hydrated = () =>
        button.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps')))
      const readyAtFirstLook = await hydrated()
      await expect.poll(hydrated, { timeout: 20000 }).toBe(true)
      step('select the CLI grant in the key list')
      await button.click()
      const revoke = page.getByRole('menuitem', { name: 'Revoke', exact: true })
      await revoke.waitFor({ state: 'visible' })
      const box = await revoke.boundingBox()
      assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1)
      await revoke.click()
      detail.menus.push({ width, readyAtFirstLook })
      step('confirm key revocation')
      await page.getByRole('button', { name: 'Revoke key', exact: true }).click()
      // The modal hides the list from assistive technology before the
      // server commits. Wait for the transaction and the closed modal.
      const end = Date.now() + 15000
      while ((await active()) && Date.now() < end) await wait(80)
      assert.equal(await active(), 0)
      await page
        .getByRole('button', { name: 'Revoke key', exact: true })
        .waitFor({ state: 'detached' })
      await page
        .getByRole('button', {
          name: 'Actions for Quackback CLI',
          includeHidden: true,
          exact: true,
        })
        .waitFor({ state: 'detached' })
    } finally {
      await page.close()
    }
  }
  step('revoke in the workspace and check the saved CLI profile')
  await revoke()
  report.calls++
  const rejected = await command(
    process.execPath,
    [lab.exe, 'auth', 'status', '--no-input', '--json'],
    { cwd: env.HOME, env, timeout: 30000 }
  ).then(
    () => null,
    (e) => e
  )
  assert.equal(rejected?.code, 4)
  assert.equal(JSON.parse(rejected.stdout).error.code, 'invalid_credentials')
  detail.revoked = true

  step('cancel before requesting a code')
  const args = ['auth', 'login', '--profile', 'cancelled', '--url', origin, '--browser', '--manual']
  const before = await requests()
  report.calls++
  const cancelled = await terminal(lab.exe, args, env, { prompt: '[y/N]', answer: 'n', code: 3 })
  assert.ok(cancelled.includes(origin) && !cancelled.includes('Waiting for approval'))
  assert.deepEqual((await requests()).slice(before.length), ['discover'])
  assert.equal(await approvals(), 0)
  assert.equal(await active(), 0)
  detail.declined = true
  step('interrupt a pending login after a code appears')
  const requested = (await requests()).length
  await login(lab, w, ctx, env, w.name === 'cloudfree' ? 'cloud' : 'self-hosted', true)
  const stopped = (await requests()).slice(requested)
  assert.deepEqual(stopped.slice(0, 2), ['discover', 'begin'])
  assert.ok(stopped.slice(2).every((x) => x === 'exchange'))
  assert.equal(await approvals(), 1)
  assert.equal(await active(), 0)
  await expire()
  detail.interrupted = true

  step('an uncollected approval expires without issuing a key')
  const first = await begin()
  assert.equal(await poll(first), 202)
  await approve(first)
  await expire()
  assert.equal(await poll(first), 410)
  assert.equal(await active(), 0)
  detail.expired = true
  await verifyCreationEvents(1)

  step('concurrent collection creates one personal key')
  const second = await begin()
  await approve(second)
  const outcomes = await Promise.all(Array.from({ length: 4 }, () => poll(second)))
  detail.collected = outcomes.filter((s) => s === 200).length
  detail.latePolls = outcomes.filter((s) => s === 410).length
  assert.equal(detail.collected, 1)
  assert.equal(detail.latePolls, 3)
  assert.equal(await active(), 1)
  assert.equal(await approvals(), 0)
  await verifyCreationEvents(2)
  await revoke()

  if (values.reassign) {
    const denied = async (item) => {
      assert.equal(await poll(item), 403)
      assert.equal(await active(), 0)
      assert.equal(await approvals(), 0)
    }
    // Model an operator changing this fixture's team between the browser
    // approving a key and the terminal collecting it. Restore the exact row.
    step('change an approving teammate to a portal user')
    const left = await begin()
    await approve(left)
    const owners = await sql.unsafe("select id from principal where type='user' and role='admin'")
    assert.equal(owners.length, 1)
    const id = owners[0].id
    await sql.unsafe("update principal set role='user' where id=$1", [id])
    try {
      await denied(left)
      detail.membership = true
    } finally {
      await sql.unsafe("update principal set role='admin' where id=$1", [id])
    }

    if (w.name === 'cloudfree') {
      step('remove the billing grant while keeping the dashboard session')
      const finance = await begin()
      await approve(finance, 'Plan & billing: Read')
      const assigned = await sql.unsafe(
        `insert into principal_role_assignments (id, principal_id, role_id)
          select gen_random_uuid(), $1, id from roles where key='admin' returning id`,
        [id]
      )
      assert.equal(assigned.length, 1)
      try {
        await denied(finance)
        detail.permission = true
      } finally {
        await sql.unsafe('delete from principal_role_assignments where id=$1', [assigned[0].id])
      }
    }
  }

  async function policy(enabled) {
    if (values.stalePolicy) {
      // Model an independent settings update while the request worker has an old
      // cached copy. This is restricted to the private runLab database above.
      await sql.unsafe('update settings set developer_config=$1 where slug=$2', [
        JSON.stringify({ personalApiKeysEnabled: enabled }),
        fixture[0].slug,
      ])
      await w.restart()
      return
    }
    assert.ok(w.keys.policy)
    for (const args of [
      ['keys', 'set-policy', '--enabled', String(enabled), '--yes'],
      ['keys', 'policy'],
    ]) {
      report.calls++
      const result = await command(process.execPath, [lab.exe, ...args, '--json', '--no-input'], {
        env: { ...env, QUACKBACK_API_KEY: w.keys.policy, QUACKBACK_URL: origin },
        cwd: env.HOME,
        timeout: 30000,
      })
      assert.equal(JSON.parse(result.stdout).data.enabled, enabled)
    }
  }
  step('turn personal key creation off before collection')
  const last = await begin()
  await approve(last)
  await policy(false)
  const info = await (await fetch(origin + '/api/cli', { redirect: 'error' })).json()
  assert.equal(info.deviceLogin, false)
  assert.equal(await poll(last), 403)
  assert.equal(await active(), 0)
  assert.equal(await approvals(), 0)
  assert.equal(await post({ action: 'begin' }), 403)
  assert.equal(await approvals(), 0)
  detail.policy = true

  step('re-enable personal keys and close the approving dashboard session before collection')
  await policy(true)
  const third = await begin()
  await approve(third)
  const out = await ctx.request.post('/api/auth/sign-out', {
    headers: { Origin: origin },
    data: {},
    maxRedirects: 0,
  })
  assert.equal(out.status(), 200)
  assert.equal(await poll(third), 403)
  assert.equal(await active(), 0)
  assert.equal(await approvals(), 0)
  detail.signedOut = true
  await verifyCreationEvents(2)
  return detail
}

async function workspace(lab, browser, w, hosting, env) {
  const ledger = join(w.dir, 'cli-requests.txt')
  const preload = fileURLToPath(new URL('./login-requests.cjs', import.meta.url))
  env = {
    ...env,
    NODE_OPTIONS: '--require ' + JSON.stringify(preload),
    QB_CLI_EXPECT_LOOPBACK: w.origin,
    QB_CLI_REQUEST_LEDGER: ledger,
  }
  await writeFile(ledger, '', { flag: 'wx', mode: 0o600 })
  await writeFile(ledger + '.launch', '', { flag: 'wx', mode: 0o600 })
  const launches = async () =>
    (await readFile(ledger + '.launch', 'utf8')).split('\n').filter(Boolean)
  const requests = async () => (await readFile(ledger, 'utf8')).trim().split('\n').filter(Boolean)
  const expected = hosting === 'cloud' ? 'cloudfree' : 'selfbilling'
  assert.equal(w.name, expected)
  assert.match(w.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const ctx = await browser.newContext({
    baseURL: w.origin,
    locale: locale ?? 'en-US',
    serviceWorkers: 'block',
    viewport: { width: 1100, height: 830 },
  })
  const external = new Set()
  await ctx.route('**/*', async (r) => {
    const url = new URL(r.request().url())
    if (url.origin !== w.origin) {
      external.add(url.origin)
      await r.abort()
    } else await r.continue()
  })
  const invoke = async (args) => {
    report.calls++
    const { stdout, stderr } = await command(
      process.execPath,
      [lab.exe, ...args, '--json', '--no-input'],
      { env, cwd: env.HOME, timeout: 35000 }
    )
    assert.ok(!stderr && !/qb_[a-z0-9]{20,}/i.test(stdout))
    return JSON.parse(stdout).data
  }
  try {
    step('inspect without a credential and leave the choice of target open')
    const preview = await invoke([
      'import',
      'inspect',
      join(lab.examples, 'feedback', 'posts.csv'),
      '--destinations',
    ])
    assert.ok(preview)
    assert.equal((await requests()).length, 0)
    assert.deepEqual(await launches(), [])
    step('check local deployment ' + hosting)
    const info = await (await fetch(w.origin + '/api/cli', { redirect: 'error' })).json()
    assert.equal(info.protocol, 1)
    assert.equal(info.hosting, hosting)
    const direct = await command(
      process.execPath,
      [lab.exe, 'auth', 'status', '--json', '--no-input'],
      {
        env: { ...env, QUACKBACK_URL: w.origin, QUACKBACK_API_KEY: w.keys.admin },
        cwd: env.HOME,
        timeout: 35000,
      }
    )
    report.calls++
    const admin = JSON.parse(direct.stdout).data
    assert.equal(admin.identity.deployment.hosting, hosting)
    assert.deepEqual(await requests(), ['identity'])
    if (journey === 'direct') await signIn(ctx, w.origin, expected)
    await login(lab, w, ctx, env, hosting)
    step('check profile, grants and diagnostics')
    const [profile] = await invoke(['auth', 'list'])
    const status = await invoke(['auth', 'status'])
    assert.equal(profile.origin, w.origin)
    assert.equal(profile.hosting, hosting)
    assert.equal(profile.workspaceName, 'QA ' + expected)
    assert.equal(profile.workspaceId, status.identity.workspaceId)
    assert.equal(status.identity.keyKind, 'personal')
    assert.deepEqual(status.identity.scopes, ['read:feedback'])
    const doctor = await invoke(['doctor'])
    assert.equal(doctor.identity.deployment.hosting, hosting)
    assert.ok(
      doctor.features.some((x) => x.feature === 'Draft import' && x.state === 'unavailable')
    )
    const pending = await w.sql.unsafe(
      "select count(*)::int as n from verification where identifier like 'cli:login:%'"
    )
    assert.equal(pending[0].n, 0)
    const logged = await requests()
    assert.deepEqual(logged.slice(0, 3), ['identity', 'discover', 'begin'])
    assert.ok(logged.length >= 8 && logged.slice(3, -4).every((x) => x === 'exchange'))
    assert.deepEqual(logged.slice(-4), ['identity', 'identity', 'spec', 'identity'])
    const details = values.lifecycle ? await verifyLifecycle(lab, w, ctx, env, requests) : null
    await invoke(['auth', 'logout'])
    assert.deepEqual(await invoke(['auth', 'list']), [])
    report.offsite += external.size
    assert.equal(external.size, 0)
    const events = await requests()
    assert.ok(!events.includes('unexpected'))
    const opened = await launches()
    const dashboard =
      hosting === 'cloud' && journey !== 'direct' ? [journey === 'new' ? 'create' : 'select'] : []
    assert.deepEqual(opened, values.launcher ? [...dashboard, 'approve'] : [])
    report.flows.push({
      opened,
      hosting,
      scopes: status.identity.scopes,
      features: doctor.features.length,
      external: external.size,
      events,
      details,
    })
    console.log('PASS', hosting, 'offsite requests blocked', external.size)
  } finally {
    await ctx.close()
  }
}
try {
  report.workspaces = await runLab(
    async (lab) => {
      report.version = lab.version
      report.sha256 = lab.sha256
      const browser = await { chromium, firefox, webkit }[engine].launch()
      report.browser = browser.version()
      try {
        for (const [name, hosting] of [
          ['selfbilling', 'self-hosted'],
          ['cloudfree', 'cloud'],
        ]) {
          if (values.mode !== 'both' && hosting !== values.mode) continue
          await lab.workspace(
            name,
            (w) => {
              const env = { ...lab.env, HOME: w.dir, XDG_CONFIG_HOME: join(w.dir, 'config') }
              return withKeyring(env, (bus) =>
                workspace(lab, browser, w, hosting, { ...env, ...bus })
              )
            },
            { mailpitPort }
          )
        }
      } finally {
        await browser.close()
      }
    },
    controller.signal,
    true
  )
  report.completed = new Date().toISOString()
  await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
} catch (error) {
  const line = /login\.mjs:(\d+)/.exec(error.stack)?.[1]
  const result = { phase, line, kind: error.name, code: error.code }
  if (typeof error.actual === 'number') result.actual = error.actual
  console.error(result)
  process.exitCode = 1
}
