import { object, Problem, sanitize, type Options, type RecordData } from '../result'
import { catalog, postStatusChange, type Endpoint } from './catalog'
import type { Client } from './client'
import type { Operation } from './contract'
import { macroWarning } from './notices'
import { visibleFields } from './read'
import { isId } from './types'

export const changelogCheck = 'changelog list --fields id,title,content,publishedAt'

const idField = (f: string) => f === 'id' || f.endsWith('Id')
const retry = 'Retry only if you confirm it was not saved.'
const emailLog = 'email log --fields id,direction,emailType,status,createdAt'

// A generic check must show the change on the same path or a parent.
function writeCheck(ep: Endpoint, parts: string[], fields: string[], extra?: string[]) {
  const hasState = fields.length > 0 || !ep.fields.every(idField)
  let template = ep.template
  while (template) {
    const get = catalog.get(('GET ' + template) as Operation)
    template = template.slice(0, template.lastIndexOf('/'))
    const command = get?.command ?? get?.via
    if (!get || !command || get.effect !== 'read') continue
    if (get.parameters.some((p) => p.in === 'query' && p.required)) continue
    // Only explicit checks can show partial results.
    if (!extra) {
      if (!hasState && !(ep.method === 'DELETE' && get.template === ep.template)) continue
      if (!ep.fields.every((f) => get.fields.includes(f))) continue
      if (fields.some((f) => !get.fields.includes(f) || get.privateFields?.includes(f))) continue
    }
    const args = get.template.split('/').flatMap((p, i) => (p.startsWith('{') ? [parts[i]!] : []))
    if (/ (list|get)$/.test(command)) {
      const changed = [...(fields.length || extra ? fields : ep.fields), ...(extra ?? [])]
      // A deleted post or comment can still be read.
      if (ep.method === 'DELETE') changed.push('deletedAt')
      args.push('--fields', visibleFields(get, changed).join(','))
      if (command === 'portal-invitations list') args.push('--all', '--limit', '100')
    }
    return [command, ...args].join(' ')
  }
  return undefined
}

function privateHint(ep: Endpoint, body: RecordData, parts: string[], flag: string) {
  const old = 'The old secret may have stopped working.'
  const current = `Run quackback widget secret${flag} for the current secret. Keep it private.`
  switch (ep.command) {
    case 'keys rotate':
    case 'webhooks rotate':
    case 'monitors rotate-ping':
    case 'monitors rotate-webhook':
      return `${old} The new secret cannot be read back. Rotate again with quackback ${ep.command} ${parts.at(-2)}${flag} if needed.`
    case 'widget rotate-secret':
      return `${old} ${current} Run quackback widget rotate-secret${flag} to rotate again.`
    case 'widget secret':
      return current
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
    const command = `quackback monitors ${rotate} ${parts[3] ?? '"$MONITOR_ID"'}${flag}`
    const lost = 'URLs cannot be read back.'
    return ep.method === 'PATCH'
      ? `${lost} The URL changes only if the check type changed. Test the current URL first. Rotate with ${command} only if it no longer works.`
      : `${lost} Set MONITOR_ID to the new monitor ID. Run ${command} for a new URL.`
  }
  return undefined
}

function writeAdvice(ep: Endpoint, path: string, body: RecordData, flag: string) {
  const parts = path.split('/')
  const [, , id, target] = parts
  const fields = Object.keys(body)
  const messages = 'conversations messages '
  const read = (...extra: string[]) => writeCheck(ep, parts, fields, extra)
  const action = object(body.action) && body.action.type
  const check = (command?: string, what?: string, advice?: string) => {
    const checkCommand = command && `quackback ${command}${flag}`
    const first = checkCommand
      ? `Run ${checkCommand} in the same workspace. A missing result does not prove failure.`
      : 'Check the result in the workspace.'
    const repeat = what && `Repeating can send ${what} again.`
    return { checkCommand, hint: [first, repeat, advice, retry].filter(Boolean).join(' ') }
  }
  const hint = privateHint(ep, body, parts, flag)
  if (hint) return { hint }

  switch (ep.command) {
    case 'keys create':
    case 'webhooks create': {
      const remove = ep.command === 'keys create' ? 'revoke it' : 'delete it'
      return check(
        read('createdAt', 'keyPrefix', 'status'),
        undefined,
        `The secret cannot be read back. If you find the new record, ${remove} and create it again.`
      )
    }
    case 'workflows status':
      return check(read('status'))
    case 'workflows run':
      return check(
        isId(body.conversationId, 'conversation')
          ? messages + body.conversationId + ' --include-internal true'
          : undefined,
        'messages',
        'Webhooks can run again. Check the destination too.'
      )
    case 'conversations status':
    case 'conversations end':
      return check(read('status'), body.status === 'snoozed' ? undefined : 'the message')
    case 'conversations share-post':
      return check(messages + id, 'the card', 'Check the card in the workspace, even if blank.')
    case 'conversations suggest-post':
      return check(messages + id + ' --include-internal true', 'the message')
    case 'conversations create-post':
    case 'conversations track':
      return check('conversations posts ' + id, 'the confirmation card')
    case 'widget send-instructions':
      return check(undefined, 'the email', 'Ask the recipient whether the instructions arrived.')
    case 'email test':
    case 'email test-address':
      return check(emailLog, 'the test email', 'Check your inbox.')
    case 'invitations create':
    case 'invitations resend':
    case 'portal-invitations create':
    case 'portal-invitations resend': {
      const list = read('email', 'status', 'lastSentAt')
      const portal = parts[1] === 'portal'
      const invite = portal ? target : id
      const match = invite ? 'invitation ID ' + invite : "each recipient's invitation ID"
      const note = portal ? 'Held invites can be sent later.' : 'The link cannot be read back.'
      return check(list, 'the invitation', `Check the last send time for ${match}. ${note}`)
    }
    case 'integrations connect':
      if (body.sendTest === true) return check(undefined, 'the test message', 'Check the provider.')
      break
    case 'incidents retry-replies':
    case 'downtimes retry-replies':
    case 'incidents set-reply':
    case 'downtimes set-reply': {
      const command = id + ' conversations ' + target
      return ep.command.endsWith('set-reply')
        ? check(command)
        : check(command, 'replies', 'Check linked conversations for replies.')
    }
    case 'incidents create':
    case 'incidents update': {
      const command = read('updates')
      const notify = body.notifySubscribers ?? ep.command === 'incidents create'
      if (target && body.status === 'resolved')
        return check(
          command,
          body.notifySubscribers ? 'subscriber email and replies' : 'replies',
          `Run quackback incidents conversations ${target}${flag} to check linked replies.`
        )
      return check(command, notify ? 'subscriber email' : undefined)
    }
    case 'downtimes post':
    case 'downtimes past-incident':
      if (body.notifySubscribers)
        return check(undefined, 'subscriber email', 'Check the published incident.')
      break
    case 'maintenance create':
      if (body.postOnStatusPage !== false) return check(read(), 'subscriber email')
      break
    case 'changelog create':
    case 'changelog update':
      if (body.notify) return check(read(), 'subscriber email', 'Webhooks can run again.')
      break
    case 'comments create':
      return check(read('replies'), 'the message')
    case 'messages edit':
      return check(read(), 'the edit', 'Check the external thread too.')
    case 'moderation approve-post':
    case 'moderation reject-post':
    case 'moderation approve-comment':
    case 'moderation reject-comment':
      return check(undefined, 'the decision email', 'Check the moderation decision.')
    case 'tickets create':
      if (body.requesterPrincipalId && (!body.type || body.type === 'customer'))
        return check(read('createdAt'), 'the confirmation email', 'Check the opening message.')
      break
    case 'tickets status':
    case 'tickets assign':
      return check(read(), 'email')
    case 'tickets bulk':
      if (action === 'assign' || action === 'assign_team' || action === 'set_status')
        return check(undefined, 'email', 'Check each ticket. Do not repeat the batch.')
      break
    case 'conversations bulk':
      if (action === 'macro')
        return {
          hint: `${macroWarning} For each conversation, run quackback ${messages}"$CONVERSATION_ID"${flag} and check the actions. Do not repeat the batch.`,
        }
      if (action === 'close' || action === 'reopen')
        return check(
          undefined,
          'the message',
          'Check messages in each conversation. Do not repeat the batch.'
        )
      break
    case 'tickets create-issue':
      return check('tickets issues ' + id, 'the issue', 'Check the tracker for the queued issue.')
    case 'tickets unwatch':
      return check('tickets watch-status ' + id)
    case 'posts vote':
      return check('posts voters ' + id)
    case 'monitors import':
      if (!body.dryRun) return check(read('name', 'checkType'))
      break
  }
  return check(writeCheck(ep, parts, fields))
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
  } else if (postStatusChange(ep)) {
    if (object(body) && body.notifySubscribers)
      details.hint = 'Repeating can send subscriber email again. ' + details.hint
  } else if (ep.key !== 'POST /posts') {
    const input = object(body) && !(body instanceof Uint8Array) ? body : {}
    Object.assign(details, writeAdvice(ep, path, input, flag))
  }
  if (!reply && ep.method === 'POST' && ep.success.includes(201) && ep.fields.some(idField))
    details.hint = 'Repeating can create a second record. ' + details.hint
  throw new Problem(error.code, error.message, error.exit, details)
}
