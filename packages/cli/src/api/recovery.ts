import { object, Problem, sanitize, type Options } from '../result'
import { catalog, inputs, postStatusChange, type Endpoint } from './catalog'
import type { Client } from './client'
import type { Operation } from './contract'
import { macroWarning } from './notices'
import { isId } from './types'

// Match the collection or record first, then walk back from actions to their
// parent resource. Only use validated path arguments, never request body text.
export function writeCheck(key: Operation, path: string, profileFlag: string) {
  const ep = catalog.get(key)!
  const parts = path.split('/')
  const read = (template: string) => {
    const get = catalog.get(('GET ' + template) as Operation)
    if (!get || get.effect !== 'read' || get.parameters.some((p) => p.in === 'query' && p.required))
      return
    const command = get.command ?? get.via
    if (!command) {
      if (get.alias) return 'quackback api get ' + path + profileFlag
      return
    }
    const args = template.split('/').flatMap((p, i) => (p.startsWith('{') ? [parts[i]] : []))
    return ['quackback', command, ...args].join(' ') + profileFlag
  }
  const exact = read(ep.template)
  if (exact) return exact
  // A general settings or collection read cannot confirm a one-time code,
  // secret or authorization link.
  if (
    ep.privateFields?.includes('authorizationUrl') ||
    (ep.privateFields?.some((field) => ep.fields.includes(field)) &&
      !ep.fields.includes('id') &&
      !ep.template.includes('{'))
  )
    return undefined
  if (ep.method === 'POST' && /\/(preview|draft)$/.test(ep.template)) return undefined
  const parent = (template: string) => template.slice(0, template.lastIndexOf('/'))
  let template = parent(ep.template)
  const created = ep.command?.split(' create-')[1]
  if (created) {
    const collection = read(template + '/' + created + 's') ?? read('/' + created + 's')
    if (collection) return collection
  }
  if (ep.template.endsWith('/reply') || ep.template.endsWith('/retry-replies'))
    return read(template + '/conversations')
  let queryCheck: string | undefined
  // Related actions can return the same state as a sibling read, such as
  // watching, unwatching and muting a ticket.
  for (const get of catalog.values()) {
    if (get.method !== 'GET' || parent(get.template) !== template || !get.command) continue
    if (
      !get.template.endsWith('}') &&
      ep.fields.length > 1 &&
      get.fields.length === ep.fields.length &&
      get.fields.every((field) => ep.fields.includes(field))
    ) {
      const check = read(get.template)
      if (check) return check
    }
    // Preserve external references as placeholders, never shell arguments.
    const required = inputs(get).filter((i) => i.required)
    if (
      !get.template.includes('{') &&
      required.length &&
      required.every((i) => ep.body?.required?.includes(i.name))
    ) {
      const args = required.map(
        (i) => '--' + i.flag + ' "$' + i.flag.toUpperCase().replaceAll('-', '_') + '"'
      )
      queryCheck = ['quackback', get.command, ...args].join(' ') + profileFlag
      if (get.template === ep.template || get.command.endsWith(' get')) return queryCheck
    }
  }
  const voters = ep.template.replace(/\/vote(?:\/proxy)?$/, '/voters')
  if (voters !== ep.template) return read(voters)
  if (template.endsWith('/subscribers')) return read(template)
  while (template) {
    const log = ep.template.endsWith('test') ? read(template + '/log') : undefined
    const check =
      log ??
      read(template) ??
      read(template + '/configuration') ??
      read(template + '/pending') ??
      read(template + '/overview')
    if (check) return check
    template = parent(template)
  }
  return queryCheck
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
      ? 'Use the same account and key within 24 hours of the first send. Changing the text or files sends a new reply.'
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
  } else if (!postStatusChange(ep) && ep.key !== 'POST /posts') {
    const onConversation = ep.template.endsWith('/apply') || ep.template.endsWith('/run')
    const check =
      onConversation && object(body) && isId(body.conversationId, 'conversation')
        ? writeCheck(
            'GET /conversations/{conversationId}',
            '/conversations/' + body.conversationId,
            flag
          )
        : writeCheck(ep.key, path, flag)
    if (check) {
      details.checkCommand = check
      const setup = check.includes('"$')
        ? 'Set the variables to the values from the original request. '
        : ''
      details.hint = `${setup}Run ${check} in the same workspace. A missing result does not prove the change failed. Retry only if you confirm it was not saved.`
    }
  }
  throw new Problem(error.code, error.message, error.exit, details)
}
