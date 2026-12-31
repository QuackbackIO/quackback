import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

export const supportsProfiles =
  process.platform === 'linux' &&
  ['dbus-run-session', 'gnome-keyring-daemon', 'secret-tool', 'script'].every((name) =>
    existsSync('/usr/bin/' + name)
  )

// An explicit home and bus keep tests away from the user's real keyring.
// The bus and keyring exit when stdin closes. No credentials go in arguments.
export async function withKeyring(env, fn) {
  const runtime = { ...env, PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: env.HOME }
  const session = spawn(
    '/usr/bin/dbus-run-session',
    [
      '--',
      '/bin/sh',
      '-ec',
      [
        'head -c 24 /dev/urandom | base64 | gnome-keyring-daemon --unlock --components=secrets >/dev/null',
        'printf "%s\\n" "$DBUS_SESSION_BUS_ADDRESS"',
        'cat >/dev/null',
      ].join('\n'),
    ],
    { env: runtime, stdio: ['pipe', 'pipe', 'ignore'] }
  )
  const closed = once(session, 'close')
  const lines = createInterface({ input: session.stdout })
  const timeout = setTimeout(() => session.kill(), 15000)
  try {
    const { value } = await lines[Symbol.asyncIterator]().next()
    assert.ok(value?.startsWith('unix:'), 'Could not start a private Secret Service session')
    clearTimeout(timeout)
    await fn({ DBUS_SESSION_BUS_ADDRESS: value, XDG_RUNTIME_DIR: env.HOME })
  } finally {
    clearTimeout(timeout)
    lines.close()
    session.stdin.end()
    await closed
  }
}

// script(1) supplies a real terminal, including line editing and echo.
// Respond only after seeing the prompt so login runs in hidden-input mode.
export async function terminal(exe, args, env, { prompt, answer, code = 0, secrets = [] }) {
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  const command = [process.execPath, exe, ...args].map(quote).join(' ')
  const result = await new Promise((resolve) => {
    const p = execFile(
      '/usr/bin/script',
      ['-qefc', command, '/dev/null'],
      {
        cwd: env.HOME,
        env: { ...env, SHELL: '/bin/sh', TERM: 'xterm-256color' },
        timeout: 18000,
      },
      (e, out, err) => resolve({ out: out + err, exit: e?.code ?? (e ? 1 : 0) })
    )
    p.stdin.on('error', () => {})
    let buffer = ''
    let sent = false
    p.stdout.on('data', (chunk) => {
      buffer += chunk
      if (!sent && buffer.includes(prompt)) {
        sent = true
        p.stdin.write(answer + '\n')
      }
    })
  })
  assert.ok(
    !secrets.some((key) => result.out.includes(key)),
    'A credential was visible on the terminal'
  )
  assert.ok(result.out.includes(prompt), 'The expected terminal prompt was missing')
  assert.equal(result.exit, code, 'Unexpected terminal exit')
  return result.out
}
