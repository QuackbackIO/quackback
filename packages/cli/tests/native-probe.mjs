// Temporary: shows how the system programs behave. All values are made up.
import { execFile } from 'node:child_process'
const run = (label, program, args, env, input) =>
  new Promise((done) => {
    const t = Date.now()
    const child = execFile(program, args, { env, timeout: 60000 }, (err, out, stderr) => {
      console.log('##', label, { ms: Date.now() - t, code: err?.code ?? 0, signal: err?.signal, out, stderr })
      done(out)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
if (process.platform === 'darwin') {
  const s = '/usr/bin/security'
  for (const [name, env] of [['empty', {}], ['home', { HOME: process.env.HOME }]]) {
    const login = await run(name + ' login', s, ['login-keychain', '-d', 'user'], env)
    await run(name + ' default', s, ['default-keychain'], env)
    const path = login.trim().replaceAll('"', '')
    const item = ['-s', 'quackback-probe', '-a', name]
    await run(name + ' add', s, ['-i'], env, `add-generic-password ${item.join(' ')} -w TUFERQ== "${path}"\n`)
    await run(name + ' find', s, ['find-generic-password', ...item, '-w', path], env)
    await run(name + ' delete', s, ['delete-generic-password', ...item, path], env)
    await run(name + ' delete again', s, ['delete-generic-password', ...item, path], env)
  }
} else {
  const root = process.env.SystemRoot
  const ps = root + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  const small = { SystemRoot: root }
  const flags = ['-NoProfile', '-NonInteractive']
  const read = '[Console]::Write([Console]::In.ReadToEnd().Length)'
  const add = 'Add-Type -AssemblyName System.Security; [Console]::Write("ok")'
  await run('root', ps, [...flags, '-Command', '[Console]::Write(1)'], small, 'MADE')
  await run('small env', ps, [...flags, '-Command', read], small, 'MADE')
  await run('full env', ps, [...flags, '-Command', read], process.env, 'MADE')
  await run('full env, add type', ps, [...flags, '-Command', add], process.env, 'MADE')
  await run('small env, add type', ps, [...flags, '-Command', add], small, 'MADE')
  await run('small env, text input', ps, [...flags, '-InputFormat', 'Text', '-Command', read], small, 'MADE')
  for (const key of ['TEMP', 'USERPROFILE', 'LOCALAPPDATA', 'PATH', 'PSModulePath', 'windir'])
    await run('small env + ' + key, ps, [...flags, '-Command', add], { ...small, [key]: process.env[key] }, 'MADE')
}
