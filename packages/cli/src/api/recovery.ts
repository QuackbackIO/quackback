import { object, Problem, sanitize, type Options, type RecordData } from '../result'
import { catalog, postStatusChange, type Endpoint } from './catalog'
import type { Client } from './client'
import type { Operation } from './contract'
import { macroWarning } from './notices'
import { listColumns } from './read'
import { isId } from './types'

export const changelogCheck = 'changelog list --fields id,title,content,publishedAt'

// Only the same path or a parent can supply a generic check. A shared ID
// alone says nothing about the result of an action.
function writeCheck(ep: Endpoint, path: string, body: RecordData) {
  const fields = Object.keys(body)
  const parts = path.split('/')
  const hasState = fields.length > 0 || ep.fields.some((f) => f !== 'id' && !f.endsWith('Id'))
  for (
    let template = ep.template;
    template;
    template = template.slice(0, template.lastIndexOf('/'))
  ) {
    const get = catalog.get(('GET ' + template) as Operation)
    const command = get?.command ?? get?.via
    if (
      !get ||
      get.effect !== 'read' ||
      !command ||
      get.parameters.some((p) => p.in === 'query' && p.required)
    )
      continue
    if (!hasState && !(ep.method === 'DELETE' && template === ep.template)) continue
    if (
      !ep.fields.every((f) => get.fields.includes(f)) ||
      !fields.every((f) => get.fields.includes(f) && !get.privateFields?.includes(f))
    )
      continue
    const args = template.split('/').flatMap((p, i) => (p.startsWith('{') ? [parts[i]!] : []))
    const columns = get.via && listColumns(template)
    if (columns && fields.some((f) => !columns.includes(f)))
      args.push('--fields', ['id', ...fields].join(','))
    return [command, ...args].join(' ')
  }
  return undefined
}

function privateHint(ep: Endpoint, body: RecordData) {
  switch (ep.command) {
    case 'keys rotate':
    case 'webhooks rotate':
    case 'monitors rotate-ping':
    case 'monitors rotate-webhook':
      return 'The old secret may already have stopped working. The new secret cannot be read back. Rotate again to get a usable secret.'
    case 'widget rotate-secret':
      return 'The old secret may already have stopped working. Use widget secret to retrieve the current secret, or rotate again for a new one.'
    case 'widget secret':
      return 'Repeat in the same workspace to retrieve the current secret. Keep it private.'
    case 'workflows webhook-secret':
      return 'Repeat with the same destination in the same workspace to retrieve the signing secret.'
    case 'widget pair':
      return 'The pairing code cannot be read back. Request a new code in the same workspace.'
    case 'connectors authorize':
    case 'integrations authorize':
      return 'The authorization link cannot be read back. Start authorization again to get a new link.'
    case 'integrations enable-sync':
      return 'Check sync in the workspace. For a manual webhook, the old secret may have stopped working and the new one cannot be read back. If enabled, disable and enable sync again to get a usable secret.'
  }
  if (
    ep.privateFields?.includes('pingUrl') &&
    (body.checkType === 'heartbeat' || body.checkType === 'inbound')
  ) {
    const rotate = body.checkType === 'heartbeat' ? 'rotate-ping' : 'rotate-webhook'
    return `Check the monitor in the workspace. The old URL may already have stopped working. A new URL cannot be read back. Use monitors ${rotate} to get a usable URL.`
  }
  return undefined
}

function writeAdvice(ep: Endpoint, path: string, body: RecordData, flag: string) {
  const [, , id, target] = path.split('/')
  const action = object(body.action) ? body.action.type : undefined
  const check = (command?: string, advice = '') => {
    const checkCommand = command ? 'quackback ' + command + flag : undefined
    const first = checkCommand
      ? `Run ${checkCommand} in the same workspace. A missing result does not prove the change failed.`
      : 'Check the result in the selected workspace.'
    const hint = first + ' ' + (advice || 'Retry only if you confirm it was not saved.')
    return { checkCommand, hint }
  }
  const sent = (command?: string, what = 'the message', advice = '') =>
    check(command, `Repeating can send ${what} again.` + (advice ? ' ' + advice : ''))
  const secret = privateHint(ep, body)
  if (secret) return { hint: secret }

  switch (ep.command) {
    case 'keys create':
    case 'webhooks create': {
      const key = ep.command === 'keys create'
      const remove = key ? 'revoke it' : 'delete it'
      const checkCommand = 'quackback ' + (key ? 'keys' : 'webhooks') + ' list' + flag
      return {
        checkCommand,
        hint: `Run ${checkCommand} in the same workspace. The secret cannot be read back. If you identify a new record from this request without a known secret, ${remove} and create it again.`,
      }
    }
    case 'workflows run':
      return sent(
        isId(body.conversationId, 'conversation')
          ? 'conversations messages ' + body.conversationId + ' --include-internal true'
          : undefined,
        'messages',
        'Webhooks can run again. Check the destination too.'
      )
    case 'conversations status':
    case 'conversations end':
      if (body.status === 'snoozed') break
      return sent('conversations messages ' + id)
    case 'conversations share-post':
      return sent(
        'conversations messages ' + id,
        'the card',
        'Verify the card in the workspace. It may appear here without text.'
      )
    case 'conversations suggest-post':
      return sent('conversations messages ' + id + ' --include-internal true')
    case 'conversations create-post':
    case 'conversations track':
      return sent('conversations posts ' + id, 'the confirmation card')
    case 'widget send-instructions':
      return {
        hint: 'Ask the recipient whether the instructions arrived. Repeating can send the email again.',
      }
    case 'email test':
    case 'email test-address':
      return sent('email log', 'the test email', 'Check your inbox.')
    case 'invitations create':
    case 'invitations resend':
      return sent(
        'invitations list',
        'the invitation',
        'Check the last send time. The private invitation link cannot be read back.'
      )
    case 'portal-invitations create':
    case 'portal-invitations resend':
      return sent(
        'portal-invitations list',
        'the invitation',
        'Check each recipient. A held invitation can still be sent later.'
      )
    case 'integrations connect':
      if (body.sendTest === true)
        return sent(undefined, 'the test message', 'Check the provider for the test message.')
      break
    case 'incidents retry-replies':
    case 'downtimes retry-replies':
      return sent(
        ep.command.split(' ')[0] + ' conversations ' + target,
        'replies',
        'Check each linked conversation for replies.'
      )
    case 'incidents set-reply':
    case 'downtimes set-reply':
      return check(ep.command.split(' ')[0] + ' conversations ' + target)
    case 'incidents create':
      return body.notifySubscribers === false
        ? check('incidents list')
        : sent('incidents list', 'subscriber email')
    case 'incidents update': {
      const command = 'incidents get ' + target
      if (body.status === 'resolved')
        return sent(
          command,
          body.notifySubscribers ? 'subscriber email and replies' : 'replies',
          `Check linked replies with quackback incidents conversations ${target}${flag}.`
        )
      return body.notifySubscribers ? sent(command, 'subscriber email') : check(command)
    }
    case 'downtimes post':
    case 'downtimes past-incident':
      if (body.notifySubscribers)
        return sent(undefined, 'subscriber email', 'Check the published incident.')
      break
    case 'maintenance create':
      if (body.postOnStatusPage !== false) return sent('maintenance list', 'subscriber email')
      break
    case 'changelog create':
    case 'changelog update':
      if (body.notify)
        return sent(
          ep.command === 'changelog create' ? changelogCheck : 'changelog get ' + id,
          'subscriber email',
          'Webhooks can run again.'
        )
      break
    case 'comments create':
      return sent('comments list ' + id)
    case 'messages edit':
      return sent('messages get ' + id, 'the edit', 'Check the linked external thread too.')
    case 'moderation approve-post':
    case 'moderation reject-post':
    case 'moderation approve-comment':
    case 'moderation reject-comment':
      return sent(undefined, 'the decision email', 'Check the moderation decision.')
    case 'tickets create':
      if (body.requesterPrincipalId && (!body.type || body.type === 'customer'))
        return sent(
          'tickets list --fields id,title,requesterPrincipalId,createdAt',
          'the confirmation email',
          'Check the opening message on the ticket.'
        )
      break
    case 'tickets status':
    case 'tickets assign':
      return sent('tickets get ' + id, 'email')
    case 'tickets bulk':
      if (action === 'assign' || action === 'assign_team' || action === 'set_status')
        return sent(undefined, 'email', 'Check each ticket. Do not repeat the batch.')
      break
    case 'conversations bulk':
      if (action === 'close' || action === 'reopen')
        return sent(
          undefined,
          'the message',
          'Check the messages in each conversation. Do not repeat the batch.'
        )
      break
    case 'tickets create-issue':
      return sent(
        'tickets issues ' + id,
        'the issue to the tracker',
        'Check the tracker for the queued issue.'
      )
    case 'tickets unwatch':
      return check('tickets watch-status ' + id)
    case 'posts vote':
      return check('posts voters ' + id)
    case 'monitors import':
      if (!body.dryRun) return check('monitors list')
      break
  }
  return check(writeCheck(ep, path, body))
}

function quote(value: string) {
  return /^[a-zA-Z0-9_./@:-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"
}

function repeatInput(opts: Options, labels: ReadonlyMap<string, string>) {
  // Inline JSON and attachment metadata can contain private text and URLs.
  const json = opts.data
  const dataFile = json?.startsWith('@') && sanitize(json) === json ? quote(json) : undefined
  const file = opts.file && sanitize(opts.file) === opts.file ? quote(opts.file) : '-'
  const inlineFiles = labels.get('attachments') === '--attachments'
  if (inlineFiles || (json !== undefined && !dataFile)) {
    if (file !== '-')
      return { args: '--data - --file ' + file, hint: ' Supply the attachments as JSON on stdin.' }
    return { args: '--data -', hint: ' Supply the full original message as JSON on stdin.' }
  }
  const args = dataFile ? ['--data ' + dataFile] : []
  if (labels.get('content') === '--file' || labels.get('content') === '--content')
    args.push('--file ' + file)
  return {
    args: args.join(' '),
    hint: args.includes('--file -') ? ' Supply the original text on stdin.' : '',
  }
}

export async function recoverWrite(
  error: unknown,
  client: Client,
  ep: Endpoint,
  path: string,
  body: unknown,
  reply?: { key: string; opts: Options; named: boolean; labels: ReadonlyMap<string, string> }
): Promise<never> {
  if (!(error instanceof Problem) || error.code !== 'outcome_unknown') throw error
  const flag = client.profileFlag
  const details = { ...error.details }
  if (reply) {
    const { key, opts, named, labels } = reply
    const [group, action] = ep.command!.split(' ')
    const id = path.split('/')[2]
    const internal = action === 'note' ? ' --include-internal true' : ''
    const check = 'quackback ' + group + ' messages ' + id + internal + flag
    const command = named ? ep.command + ' ' + id : 'api post ' + path
    const input = repeatInput(opts, labels)
    const approval = opts.yes ? ' --yes' : ''
    const repeat = `quackback ${command} ${input.args} --retry-key ${key}${flag}${approval}`
    const support = await client.supportsReplyKey(ep.template)
    const advice = support
      ? 'Use the same account and key within 24 hours of the first send. Repeating later or changing the text or files can send the message again.'
      : 'This server did not confirm retry protection. Repeating can send the message again. Only repeat if you confirm it was not saved.'
    details.retryKey = key
    details.checkCommand = check
    details.retryCommand = repeat
    details.hint = `Check first with ${check}. ${advice}${input.hint} To repeat, run ${repeat}`
  } else if (
    ep.command === 'conversations bulk' &&
    object(body) &&
    object(body.action) &&
    body.action.type === 'macro'
  ) {
    details.hint =
      macroWarning +
      ` For each conversation, run quackback conversations messages "$CONVERSATION_ID"${flag} and check the actions. Do not repeat the batch.`
  } else if (postStatusChange(ep)) {
    if (object(body) && body.notifySubscribers)
      details.hint = 'Repeating can send subscriber email again. ' + details.hint
  } else if (ep.key !== 'POST /posts') {
    const input = object(body) && !(body instanceof Uint8Array) ? body : {}
    Object.assign(details, writeAdvice(ep, path, input, flag))
  }
  throw new Problem(error.code, error.message, error.exit, details)
}
