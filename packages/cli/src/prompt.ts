import { createInterface } from 'node:readline/promises'
import { Problem, sanitize, usage, type Options } from './result'

export function interactive(opts: Options) {
  return (
    !opts.noInput &&
    !opts.json &&
    !process.env.CI &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.stderr.isTTY
  )
}

export async function question(message: string, opts: Options): Promise<string> {
  if (!interactive(opts))
    throw new Problem(
      'interaction_required',
      'Use a terminal, or supply --url and a key on stdin with --with-token.',
      3
    )
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  const cancel = new AbortController()
  rl.once('SIGINT', () => cancel.abort())
  rl.once('close', () => cancel.abort())
  try {
    return (await rl.question(message, { signal: cancel.signal })).trim()
  } catch (e) {
    if (!cancel.signal.aborted) throw e
    process.stderr.write('\n')
    throw new Problem('cancelled', 'No login was saved.', 3)
  } finally {
    rl.close()
  }
}

export async function confirm(
  change: { action: string; resource: string; summary: string },
  opts: Options,
  target: { origin: string; confirmation?: string; profileArgument?: string },
  warnings: string[] = []
) {
  if (
    opts.experimental &&
    !opts.quiet &&
    !opts.json &&
    (opts.human || process.stdout.isTTY) &&
    (opts.yes || interactive(opts))
  ) {
    process.stderr.write('This command is experimental and may change or be removed.\n')
  }
  if (opts.yes) return
  if (!interactive(opts)) {
    // Keep private values from the full terminal preview out of script output.
    const action = sanitize(change.action)
    const description = action.charAt(0).toLowerCase() + action.slice(1)
    const resource = sanitize(change.resource)
    const workspace = sanitize(target.confirmation ?? target.origin)
    const approvalArgs =
      target.profileArgument && !opts.profile
        ? ['--profile', target.profileArgument, '--yes']
        : ['--yes']
    throw new Problem(
      'confirmation_required',
      `Not sent. This would ${description} (${resource}) in ${workspace}. Ask the workspace owner. To approve it, add ${approvalArgs.join(' ')}.`,
      3,
      {
        action,
        resource,
        workspace,
        origin: target.origin,
        approvalArgs,
        ...(warnings.length ? { warnings: warnings.map(sanitize) } : {}),
      }
    )
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  // Closing readline alone can leave question() pending on Ctrl+C or EOF.
  const cancel = new AbortController()
  rl.once('SIGINT', () => cancel.abort())
  rl.once('close', () => cancel.abort())
  try {
    const answer = await rl.question(
      [target.confirmation, change.summary, ...warnings]
        .filter(Boolean)
        .join('\n')
        .split('\n')
        .map(sanitize)
        .join('\n') + '\nContinue? [y/N] ',
      { signal: cancel.signal }
    )
    if (!/^y(es)?$/i.test(answer.trim())) throw new Problem('cancelled', 'No changes made.', 3)
  } catch (error) {
    if (!cancel.signal.aborted) throw error
    process.stderr.write('\n')
    throw new Problem('cancelled', 'No changes made.', 3)
  } finally {
    rl.close()
  }
}

export async function readToken(
  opts: Options,
  purpose: 'login' | 'setup' = 'login'
): Promise<string> {
  const label = purpose === 'setup' ? 'setup token' : 'API key'
  if (opts.withToken) {
    if (process.stdin.isTTY)
      usage('Pipe a token on stdin with --with-token, or omit the flag to use the masked prompt.')
    let value = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      value += chunk
      if (value.length > 4100) usage('Expected one ' + label + ' on stdin.')
    }
    return value.replace(/\r?\n$/, '')
  }
  if (!interactive(opts))
    throw new Problem(
      'token_required',
      purpose === 'setup'
        ? 'Pipe the setup token on stdin using --with-token or use a terminal.'
        : 'Pipe a key on stdin using --with-token or use a terminal.',
      3
    )
  const tty = process.stdin
  const previous = tty.isRaw
  try {
    // A paste can arrive as soon as the prompt is visible. Disable echo first.
    tty.setRawMode(true)
    tty.setEncoding('utf8')
    process.stderr.write(label + ' (hidden): ')
    let value = ''
    for await (const input of tty.iterator({ destroyOnReturn: false })) {
      for (const ch of String(input)) {
        if (ch === '\r' || ch === '\n') return value
        if (ch === '\u0003' || ch === '\u0004')
          throw new Problem(
            'cancelled',
            purpose === 'setup' ? 'Setup cancelled.' : 'Login cancelled.',
            3
          )
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1)
          continue
        }
        if (value.length >= 4096 || !/^[\x21-\x7e]$/.test(ch))
          usage('Expected a single ' + label + '.')
        value += ch
      }
    }
    throw new Problem(
      'token_required',
      purpose === 'setup' ? 'No setup token supplied.' : 'No key supplied.',
      3
    )
  } finally {
    tty.setRawMode(previous)
    tty.pause()
    process.stderr.write('\n')
  }
}
