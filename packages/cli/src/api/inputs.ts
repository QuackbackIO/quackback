import { checkMarkdownImages } from './markdown-images'
import { basename } from 'node:path'
import { lstat } from 'node:fs/promises'
import { assetPath, assetLimit, oversizedAsset } from './asset-uploads'
import type { IdentityResponse } from './wire.generated'
import { decode, parseFileJson, readFileBytes } from '../files'
import { localHint, object, Problem, usage, type Options, type RecordData } from '../result'
import {
  flag,
  inputs,
  kinds,
  optionName,
  postStatusChange,
  subscriberImport,
  textField,
  type Endpoint,
  type Schema,
} from './catalog'
import { isId, requireId } from './types'

const bodyLimit = 4 * 1024 * 1024
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const owns = (obj: object, name: string) => Object.hasOwn(obj, name)
export function parseJson(text: string, label: string) {
  if (Buffer.byteLength(text) > bodyLimit) usage(label + ' exceeds the JSON input limit of 4 MiB.')
  try {
    const value = parseFileJson(text)
    const inspect = (v: unknown, d: number) => {
      if (d > 64) usage('Use at most 64 levels of nested JSON.')
      if (v && typeof v === 'object')
        for (const [key, child] of Object.entries(v)) {
          if (forbidden.has(key)) usage('Use plain JSON field names.')
          inspect(child, d + 1)
        }
    }
    inspect(value, 0)
    return value
  } catch (e) {
    if (e instanceof Problem) usage(e.message)
    usage(label + ' requires valid JSON.')
  }
}

export function inputReader() {
  let consumed = false
  const bytes = async (
    file: string,
    cap = bodyLimit,
    asset?: () => Promise<number | undefined>
  ) => {
    const snapshot = file !== '-' && asset ? await lstat(file).catch(() => undefined) : undefined
    if (asset && file !== '-' && !snapshot?.isFile())
      usage('Cannot read this input. Supply a regular file that you have permission to read.')
    if (file === '-' && (consumed || process.stdin.isTTY))
      usage('Pipe one input to the command when using - for stdin.')
    if (snapshot?.size === 0) usage('Upload a non-empty file.')
    const advertised = await asset?.()
    const local = advertised === undefined || advertised > cap
    if (!local) cap = advertised
    if (snapshot && snapshot.size > cap) oversizedAsset(snapshot.size, cap, false, local)
    try {
      if (file !== '-') return await readFileBytes(file, cap, snapshot)
      consumed = true
      let total = 0
      const buffers: Buffer[] = []
      for await (const chunk of process.stdin) {
        const buf = Buffer.from(chunk)
        total += buf.length
        if (total > cap && asset) oversizedAsset(total, cap, true, local)
        if (total > cap) usage('Input exceeds the size limit of ' + cap + ' bytes.')
        buffers.push(buf)
      }
      return Buffer.concat(buffers)
    } catch (e) {
      if (
        snapshot &&
        e instanceof Problem &&
        (e.code === 'invalid_file' || e.code === 'changed_file')
      )
        usage('The file changed before the upload. Check the file and run the command again.')
      if (e instanceof Problem && (e.code === 'invalid_usage' || e.code === 'too_large')) throw e
      if (file !== '-' && object(e) && (e.code === 'EACCES' || e.code === 'EPERM'))
        usage('Cannot read this file. Check that you have permission to read it.')
      usage('Cannot read this input. Supply a regular file of at most ' + cap + ' bytes.')
    }
  }
  const text = async (file: string) => {
    const content = await bytes(file)
    try {
      return decode(content)
    } catch {
      usage('Supply a UTF-8 text file.')
    }
  }
  const json = async (value: string, label: string) => {
    const raw =
      value === '-' ? await text('-') : value.startsWith('@') ? await text(value.slice(1)) : value
    const parsed = parseJson(raw, label)
    if (!object(parsed)) usage(label + ' expects a JSON object.')
    return parsed
  }
  return { bytes, text, json }
}

function matches(value: unknown, type: string) {
  switch (type) {
    case 'array':
      return Array.isArray(value)
    case 'object':
      return object(value)
    case 'null':
      return value === null
    case 'integer':
      return Number.isSafeInteger(value)
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
    case 'string':
      return typeof value === type
    default:
      return false
  }
}

// UTC with seconds works both for fields that require Z and for fields
// that also accept an offset. Never reinterpret an offset as UTC.
function timestampError(label: string) {
  return (
    label +
    ' needs a valid timestamp. Convert the time to UTC and include seconds and a final Z, as in 2030-01-15T08:00:00Z.'
  )
}

// The server rechecks the full domain rules. These diagnostics refer only to
// pinned field names, never caller values or response messages.
export function validate(
  schema: Schema,
  value: unknown,
  label: string,
  strict = false,
  fieldLabel?: (key: string) => string,
  defs = schema.$defs,
  depth = 0
): string | null {
  if (depth > 240) return label + ' exceeds the maximum nesting depth.'
  const nested = (rule: Schema, item: unknown, name: string) =>
    validate(rule, item, name, false, undefined, defs, depth + 1)
  if (schema.$ref) {
    const key = schema.$ref.slice('#/$defs/'.length)
    if (!schema.$ref.startsWith('#/$defs/') || !defs || !owns(defs, key))
      return 'Invalid reference in the packaged API definition.'
    return nested(defs[key]!, value, label)
  }
  const choices = schema.oneOf ?? schema.anyOf
  if (choices && !choices.some((s) => nested(s, value, label) === null)) {
    if (
      typeof value === 'string' &&
      choices.some((s) => s.format === 'date-time') &&
      choices.every((s) => s.type === 'null' || s.format === 'date-time')
    )
      return timestampError(label)
    return label + ' does not match an accepted format.'
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : []
  if (types.length && !types.some((t) => matches(value, t)))
    return label + ' must be ' + types.join(' or ') + '.'
  if (owns(schema, 'const') && value !== schema.const) return label + ' has an unsupported value.'
  if (schema.enum && !schema.enum.includes(value))
    return label + ' must be one of ' + schema.enum.join(', ') + '.'
  if (typeof value === 'string') {
    if (
      (schema.minLength != null && value.length < schema.minLength) ||
      (schema.maxLength != null && value.length > schema.maxLength)
    )
      return (
        label +
        ' must be ' +
        (schema.minLength ?? 0) +
        ' to ' +
        (schema.maxLength ?? 'unlimited') +
        ' characters.'
      )
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value))
      return schema.format === 'date-time'
        ? timestampError(label)
        : label + ' does not match the expected format.'
    if (
      schema.format === 'date-time' &&
      (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value) ||
        !Number.isFinite(Date.parse(value)))
    )
      return timestampError(label)
    if (schema.format === 'email' && !/^[^\s@]+@[^\s@]+$/.test(value))
      return label + ' requires a valid email address.'
    if (schema.format === 'uri' && !URL.canParse(value)) return label + ' requires an absolute URL.'
    if (schema.format === 'uuid' && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
      return label + ' requires a UUID.'
  }
  if (typeof value === 'number') {
    if (schema.minimum != null && value < schema.minimum)
      return label + ' must be at least ' + schema.minimum + '.'
    if (schema.maximum != null && value > schema.maximum)
      return label + ' must be at most ' + schema.maximum + '.'
  }
  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems)
      return label + ' needs at least ' + schema.minItems + ' entries.'
    if (schema.maxItems != null && value.length > schema.maxItems)
      return label + ' allows up to ' + schema.maxItems + ' entries.'
    if (schema.items)
      for (const [i, entry] of value.entries()) {
        const error = nested(schema.items, entry, label + '[' + i + ']')
        if (error) return error
      }
  }
  if (object(value)) {
    for (const name of schema.required ?? [])
      if (!owns(value, name)) return label + '.' + name + ' is required.'
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && owns(schema.properties, key)) {
        // Only the top-level request has CLI flags. Keep nested keys and
        // array positions relative to the actual source of the field.
        const error = nested(schema.properties[key]!, item, fieldLabel?.(key) ?? label + '.' + key)
        if (error) return error
      } else if (typeof schema.additionalProperties === 'object') {
        const error = nested(schema.additionalProperties, item, label + ' entry')
        if (error) return error
      } else if (
        schema.additionalProperties === false ||
        (strict && schema.properties && schema.additionalProperties !== true)
      ) {
        return label + ' has an unrecognized field. Check the inputs with quackback api describe.'
      }
    }
  }
  return null
}

function coerce(text: string, schema: Schema, label: string): unknown {
  const types = kinds(schema)
  if (text === 'null' && types.includes('null')) return null
  if (types.includes('string') || !types.length) return text
  if (types.includes('boolean')) {
    if (text !== 'true' && text !== 'false') usage(label + ' must be true or false.')
    return text === 'true'
  }
  if (types.some((t) => t === 'integer' || t === 'number')) {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) usage(label + ' must be a number.')
    return Number(text)
  }
  if (
    types.includes('array') &&
    kinds(schema.items ?? {}).includes('string') &&
    !text.trim().startsWith('[')
  ) {
    const words = text.split(',').map((s) => s.trim())
    if (words.some((s) => !s))
      usage(label + ' needs a comma-separated list without empty entries. Use [] to clear it.')
    return words
  }
  return parseJson(text, label)
}

const idTypes: Record<string, string> = {
  trackerTicketId: 'ticket',
  conversationId: 'conversation',
  fileIds: 'file',
  orderedIds: 'ticket_status',
  officeHoursScheduleId: 'office_hours',
  policyId: 'sla_policy',
  workflowId: 'workflow',
  versionId: 'workflow_version',
  userTagId: 'user_tag',
  targetPrincipalId: 'principal',
  categoryIds: 'changelog_category',
  componentIds: 'status_component',
  groupId: 'status_group',
  groupIds: 'status_group',
  templateId: 'status_tmpl',
  workspaceId: 'workspace',
  ruleIds: 'assistant_guidance',
  websiteId: 'assistant_website',
  addressId: 'channel_account',
  messageId: 'conversation_msg',
  principalId: 'principal',
  conversationIds: 'conversation',
  ticketIds: 'ticket',
  sendingDomainIds: 'sending_domain',
  boardId: 'board',
  roadmapIds: 'roadmap',
  boardIds: 'board',
  canonicalPostId: 'post',
  postId: 'post',
  postIds: 'post',
  linkedPostIds: 'post',
  ownerPrincipalId: 'principal',
  assigneePrincipalId: 'principal',
  assigneeTeamId: 'team',
  requesterPrincipalId: 'principal',
  voterPrincipalId: 'principal',
  assignedAgentPrincipalId: 'principal',
  visitorPrincipalId: 'principal',
  principalIds: 'principal',
  authorPrincipalId: 'principal',
  authorId: 'principal',
  categoryId: 'kb_category',
  companyId: 'company',
  ticketTypeId: 'ticket_type',
  monitorIds: 'status_component',
  roleId: 'role',
  duplicateFromRoleId: 'role',
  reassignToRoleId: 'role',
  tagIds: 'post_tag',
  tagId: 'conversation_tag',
  visibleSegmentIds: 'segment',
  segmentIds: 'segment',
}
function validateFieldId(ep: Endpoint, name: string, value: unknown, label: string) {
  if (value === null) return
  let prefix = owns(idTypes, name) ? idTypes[name] : null
  if (ep.template === '/changelog/labels/order' && name === 'ids') prefix = 'changelog_category'
  if (ep.template === '/users' && name === 'tagIds') prefix = 'user_tag'
  if (ep.template === '/workflows/order' && name === 'ids') prefix = 'workflow'
  if (name === 'targetId' && ep.template.endsWith('/incident'))
    prefix =
      typeof value === 'string' && value.startsWith('status_downtime_')
        ? 'status_downtime'
        : 'status_incident'
  if (name === 'statusId')
    prefix = ep.template.startsWith('/tickets') ? 'ticket_status' : 'post_status'
  if (ep.template === '/identity/providers' && name === 'id') prefix = 'idp'
  if (name === 'parentId' && !ep.template.startsWith('/integrations/'))
    prefix = ep.template.startsWith('/help-center') ? 'kb_category' : 'post_comment'
  if (!prefix) return
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string' && name.endsWith('Ids')
      ? value.split(',')
      : [value]
  for (const v of items) requireId(v, prefix, label)
}

const idLists: Record<string, string> = {
  boardId: 'boards list',
  boardIds: 'boards list',
  authorId: 'members list',
  categoryId: 'categories list',
  canonicalPostId: 'posts list',
  postId: 'posts list',
  postIds: 'posts list',
  voterPrincipalId: 'users list',
  targetPrincipalId: 'users list',
  trackerTicketId: 'tickets list --type tracker',
  ticketIds: 'tickets list',
  orderedIds: 'tickets statuses',
  conversationId: 'conversations list',
  conversationIds: 'conversations list',
  tagId: 'labels list',
  companyId: 'companies list',
  monitorIds: 'monitors list',
  groupIds: 'monitor-groups list',
  targetId: 'incidents linkable',
  roadmapIds: 'roadmaps list',
  ruleIds: 'guidance list',
  roleId: 'keys roles',
  workspaceId: 'workspace get',
  purposeId: 'email switches',
  destinationId: 'integrations destinations <integration-id> --kind <kind>',
  channelId: 'integrations destinations <integration-id> --kind channel',
}

function listForInput(ep: Endpoint, name: string) {
  const [group, action] = ep.command?.split(' ') ?? []
  if (action?.startsWith('keep-')) return group + ' limits'
  if (ep.command === 'integrations remove-channel') return 'integrations get <integration-id>'
  if (ep.command === 'tickets unlink') return 'tickets links <ticket-id>'
  if (ep.command === 'posts unvote-for') return 'posts voters <post-id>'
  if (ep.command === 'segments remove-members') return 'segments members <slug>'
  if (name === 'statusId') return group === 'tickets' ? 'tickets statuses' : 'statuses list'
  if (name === 'ids') return group + ' list'
  if (name === 'messageId')
    return group === 'tickets'
      ? 'tickets messages <ticket-id>'
      : 'conversations messages <conversation-id>'
  if (name === 'principalIds') return group === 'segments' ? 'users list' : 'members list'
  if (name === 'principalId') {
    if (ep.command === 'tickets remove-watcher') return 'tickets watchers <ticket-id>'
    if (group === 'conversations') return 'conversations participants <conversation-id>'
    return group === 'tickets' ? 'members list' : 'users list'
  }
  return idLists[name]
}

function requiredError(ep: Endpoint, names: string[], named: boolean, opts: Options) {
  const labels = names.map((n) => (named ? '--' + flag(n) : n))
  const message = 'Missing ' + labels.join(', ') + '.'
  const lists = new Set(
    names.map((name) => listForInput(ep, name)).filter((list) => list !== undefined)
  )
  if (lists.size)
    throw new Problem('invalid_usage', message, 2, {
      hint: localHint(opts, (profile) =>
        [...lists]
          .map((list) => {
            const goal = list.endsWith(' limits')
              ? 'the available IDs and --revision'
              : ep.command === 'integrations remove-channel'
                ? 'the configured channel IDs and --revision'
                : 'the ID'
            return 'Run quackback ' + list + profile + ' to find ' + goal + '.'
          })
          .join(' ')
      ),
    })
  usage(message + ' Run quackback api describe ' + ep.key + ' for the schema.')
}

export async function prepareInputs(
  ep: Endpoint,
  opts: Options,
  named: boolean,
  defaults: RecordData = {},
  limits?: () => Promise<IdentityResponse['assetUploadLimits']>
) {
  const reader = inputReader()
  const body: RecordData = Object.create(null)
  const query: Record<string, string> = Object.create(null)
  const params = ep.parameters.filter((p) => p.in === 'query')
  const q: RecordData = Object.create(null)
  const set = (name: string, val: unknown, source: string) => {
    const target = source === 'body' ? body : q
    if (owns(target, name)) usage('Supply each field only once. Check JSON and individual flags.')
    target[name] = val
  }
  // A named --query is a literal search term. Only generic api takes a JSON query object.
  if (!named && opts.query !== undefined) Object.assign(q, await reader.json(opts.query, '--query'))
  const subscriberFile = named && subscriberImport(ep) && opts.file !== undefined
  if (subscriberFile && (opts.data !== undefined || !opts.consent))
    usage(
      'Use --file with --consent only for people who agreed to these emails. Supply CSV or JSON separately.'
    )
  if (subscriberImport(ep) && opts.consent && !subscriberFile)
    usage('Use --consent with --file. For JSON, include consent=true in the file.')
  if (ep.privateInput && !subscriberFile && !(opts.data === '-' || opts.data?.startsWith('@')))
    usage('Read private data from --data @file or --data - to keep them out of shell history.')
  if (opts.data !== undefined) {
    if (!ep.body || ep.binary) usage('This operation does not take a JSON body.')
    const data = await reader.json(opts.data, '--data')
    if (
      (owns(data, 'secretHeaders') || owns(data, 'signingSecret')) &&
      !(opts.data === '-' || opts.data.startsWith('@'))
    )
      usage(
        'Read private monitor credentials from --data @file or --data - to keep them out of your shell history.'
      )
    Object.assign(body, data)
  }
  // Keep only labels from the bundled operation. A failed request must
  // point to the input actually used, including JSON and file inputs.
  const labels = new Map<string, string>()
  const validation = { method: ep.method, template: ep.template, labels }
  for (const field of inputs(ep)) {
    if (owns(field.source === 'body' ? body : q, field.name))
      labels.set(field.name, field.name + (field.source === 'body' ? ' in --data' : ' in --query'))
    if (!named) continue
    const text = (opts as RecordData)[optionName(field.flag)]
    if (text === undefined) continue
    if (typeof text !== 'string') usage('Use a value for --' + field.flag + '.')
    set(field.name, coerce(text, field.schema, '--' + field.flag), field.source)
    labels.set(field.name, '--' + field.flag)
  }
  for (const [name, value] of Object.entries(defaults)) set(name, value, 'body')
  if (ep.template.endsWith('/assign') && ep.method === 'POST') {
    if (opts.unassign) {
      if (owns(body, 'assigneePrincipalId') || owns(body, 'assigneeTeamId'))
        usage('Use --unassign alone.')
      body.assigneePrincipalId = null
    }
    if (!owns(body, 'assigneePrincipalId') && !owns(body, 'assigneeTeamId'))
      usage('Select an assignee or explicitly unassign the item.')
  }
  const field = textField(ep)
  if (ep.binary) {
    if (!opts.file) usage('Supply the upload with --file <path>.')
    const name = ep.template === '/files' ? 'name' : 'fileName'
    if (opts.file === '-' && !q[name]) usage('Supply a file name for piped bytes.')
    q[name] ??= basename(opts.file)
  } else if (subscriberFile) {
    const { subscriberEmails } = await import('./subscriber-csv')
    set('emails', subscriberEmails(await reader.text(opts.file!)), 'body')
    set('consent', true, 'body')
    labels.set('emails', '--file')
    labels.set('consent', '--consent')
  } else if (opts.file !== undefined) {
    if (!field) usage('This operation does not accept a text file. Supply JSON with --data @file.')
    set(field, await reader.text(opts.file), 'body')
    labels.set(field, '--file')
  }
  const missing = params.filter((p) => p.required && !owns(q, p.name)).map((p) => p.name)
  if (missing.length) requiredError(ep, missing, named, opts)
  for (const [name, raw] of Object.entries(q)) {
    const p = params.find((p) => p.name === name)
    if (!p)
      usage(
        'Unrecognized query field. Check quackback api describe ' +
          ep.method +
          ' ' +
          ep.template +
          '.'
      )
    const label = labels.get(name) ?? (named ? '--' + flag(name) : 'query.' + name)
    const value = typeof raw === 'string' ? coerce(raw, p.schema, label) : raw
    const issue = validate(p.schema, value, label)
    if (issue) usage(issue)
    if (!['string', 'number', 'boolean'].includes(typeof value))
      usage(label + ' needs a scalar value.')
    validateFieldId(ep, name, value, label)
    query[name] = String(value)
  }
  if (
    ep.template.startsWith('/analytics/') &&
    (query.from !== undefined || query.to !== undefined)
  ) {
    if (!query.from || !query.to || query.period)
      usage('Choose --period or supply both --from and --to.')
    const width = Date.parse(query.to) - Date.parse(query.from)
    if (!Number.isFinite(width) || width <= 0 || width > 366 * 86400000)
      usage('Choose a positive report window up to 366 days.')
  }
  if (ep.binary) {
    const asset = assetPath(ep.template)
    // The local read cap also applies to offline previews and older servers.
    const cap = (asset ? 5 : ep.template === '/files' ? 100 : 50) * 1024 * 1024
    const binary = await reader.bytes(
      opts.file!,
      cap,
      asset ? async () => assetLimit(ep.template, query.fileName!, await limits?.()) : undefined
    )
    if (!binary.length) usage('Upload a non-empty file.')
    return { query, body: binary, validation }
  }
  if (!ep.body) return { query, body: undefined, validation }
  if (
    ep.command === 'email set-forwarding' &&
    body.add !== undefined &&
    (body.add !== true || body.previous !== undefined)
  )
    usage('Use --add true for a new address or --previous for a replacement.')
  if (ep.command === 'workflows update' && Object.keys(body).every((key) => key === 'revision'))
    usage('Supply a workflow change in addition to the revision.')
  if (
    (ep.command === 'email clear-forwarding' || ep.command === 'workflows restore') &&
    Object.keys(body).length === 0
  ) {
    if (opts.data !== undefined)
      usage('An empty request is ambiguous. Specify the intended field or omit --data.')
    return { query, body: undefined, validation }
  }
  if (
    ep.command === 'identity save-provider' &&
    typeof body.registrationId === 'string' &&
    !/^(?:sso|custom-oidc|oidc_[a-zA-Z0-9]+)$/.test(body.registrationId)
  )
    usage('Use an oidc_ registration ID followed by letters or digits.')
  if (
    ep.key === 'POST /status/maintenance-windows' &&
    body.postOnStatusPage !== false &&
    !(typeof body.message === 'string' && body.message.trim())
  )
    usage(
      named
        ? 'Add --message for visitors or use --post-on-status-page false for a private window.'
        : 'Supply a message for visitors or set postOnStatusPage to false.'
    )
  if (ep.key === 'POST /users/{principalId}/tags' && !!body.userTagId === !!body.name)
    usage('Choose an existing user tag by ID or supply a name to get or create one.')
  if (ep.key === 'POST /segments') {
    if (
      body.type === 'dynamic' &&
      (!object(body.rules) ||
        !Array.isArray(body.rules.conditions) ||
        body.rules.conditions.length === 0)
    )
      usage(
        'A dynamic segment needs at least one condition. Supply rules with --rules or --data @segment.json.'
      )
    if (body.type === 'manual' && (body.rules || body.evaluationSchedule))
      usage('Rules and schedules require a dynamic segment.')
  }
  if (
    ep.key === 'POST /sla-policies' &&
    ![
      'firstResponseTargetSecs',
      'nextResponseTargetSecs',
      'timeToCloseTargetSecs',
      'timeToResolveTargetSecs',
    ].some((k) => body[k] != null)
  )
    usage('Choose at least one SLA target in seconds. Try --first-response-target-secs 3600.')
  if (
    ep.command === 'posts set-voter-subscription' &&
    body.level &&
    body.level !== 'none' &&
    body.consent !== true
  )
    usage(
      'Use --consent true only if the voter requested these emails. Removing a subscription needs no consent flag.'
    )
  if (ep.command === 'users set-changelog' && body.subscribed === true && body.consent !== true)
    usage(
      'Restoring a subscription requires explicit permission. Include --consent true only if requested.'
    )
  const required = (ep.body.required ?? []).filter((n) => !owns(body, n))
  if (required.length) requiredError(ep, required, named, opts)
  if (postStatusChange(ep)) {
    if (body.statusId === undefined) {
      if (body.comment !== undefined || body.notifySubscribers !== undefined)
        usage(
          (profile) =>
            (named
              ? 'Use --comment and --notify only with --status.'
              : 'Set statusId when using comment or notifySubscribers.') +
            ' Run quackback statuses list' +
            profile +
            ' to find the ID.'
        )
    } else {
      if (!isId(body.statusId, 'post_status'))
        usage(
          (profile) =>
            'Use a post_status_… ID for the new status. Run quackback statuses list' +
            profile +
            ' to find it.'
        )
      if (typeof body.notifySubscribers !== 'boolean')
        usage(
          (profile) =>
            (named
              ? 'Choose --notify true or --notify false'
              : 'Set notifySubscribers to true or false in --data') +
            ' to decide whether to notify followers. Run quackback posts status-audience <post-id>' +
            profile +
            ' to check the audience.'
        )
    }
    if (Array.isArray(body.postIds) && new Set(body.postIds).size !== body.postIds.length)
      usage('Choose each post ID only once for a status change.')
  }
  if (ep.command === 'email set-sender' || ep.command === 'email set-support-sender') {
    if ((body.mode === 'address') !== (body.addressId !== undefined))
      usage('Supply --address-id only with --mode address.')
    if (ep.command === 'email set-sender' && body.mode === 'inbox' && body.surface !== 'support')
      usage('Only support replies can come from the inbox.')
  }
  if (
    ep.key === 'PATCH /help-center/articles/{articleId}' &&
    typeof body.publishedAt === 'string' &&
    Date.parse(body.publishedAt) > Date.now()
  )
    usage(
      (profile) =>
        'Articles cannot be scheduled. Save your edits without ' +
        (named ? '--published-at' : 'publishedAt') +
        '. To publish now, run quackback articles publish <article-id>' +
        profile +
        (profile ? ' with the article ID.' : '.')
    )
  if (ep.command === 'integration-sync recover') {
    if (
      body.action === 'link_existing'
        ? !(body.reference && body.expectedRemoteId)
        : body.reference !== undefined || body.expectedRemoteId !== undefined
    )
      usage(
        'Use --reference and --expected-remote-id together for link_existing only. Verify the reference first.'
      )
  }
  if (
    ep.command === 'integrations authorize' &&
    (body.provider === 'zendesk') !== (body.subdomain !== undefined)
  )
    usage('Supply --subdomain for Zendesk only.')
  if (ep.command === 'integrations update' && Object.keys(body).length < 2)
    usage('Supply a change with the revision from integrations get.')
  if (
    ep.method === 'PATCH' &&
    ['/ai/agent', '/ai/copilot'].includes(ep.template) &&
    Object.keys(body).length < 2
  )
    usage('Include a change with the current revision.')
  if (ep.method === 'POST' && ep.template === '/ai/websites') {
    if (
      !body.crawl &&
      [body.maxPages, body.includePaths, body.excludePaths].some((value) => value !== undefined)
    )
      usage('Choose --crawl true to set path filters or a page limit.')
    let site: URL
    try {
      site = new URL(String(body.url))
    } catch {
      usage('Supply a public HTTP or HTTPS page URL.')
    }
    if (!['http:', 'https:'].includes(site.protocol) || site.username || site.password)
      usage('Use a public HTTP or HTTPS URL without credentials.')
  }
  if (
    ep.method === 'POST' &&
    ep.template.startsWith('/status/') &&
    ep.body.properties?.notifySubscribers &&
    typeof body.notifySubscribers !== 'boolean'
  )
    usage('Choose whether to send subscriber emails with --notify true or --notify false.')
  if (ep.key === 'POST /changelog' || ep.key === 'PATCH /changelog/{entryId}') {
    if (body.publishedAt != null && typeof body.notify !== 'boolean')
      usage(
        'Set --notify true or --notify false when publishing or scheduling a changelog entry. Use changelog audience for recipient counts.'
      )
    if (body.notify !== undefined && body.publishedAt == null)
      usage('Set --notify together with a publication timestamp.')
  }
  if (ep.method === 'PATCH' && !Object.keys(body).length)
    usage('Choose at least one field to update.')
  const bodyLabel = (name: string) => {
    const source = labels.get(name)
    if (!source) return 'body.' + name
    return source.startsWith('--') ? source : '--data field ' + name
  }
  const problem = validate(ep.body, body, 'body', true, bodyLabel)
  if (problem) usage(problem)
  if (typeof body.content === 'string') {
    if (ep.command === 'articles create' || ep.command === 'articles update')
      checkMarkdownImages(body.content, 'article')
    if (ep.command?.startsWith('changelog ')) checkMarkdownImages(body.content, 'changelog')
  }
  for (const [name, value] of Object.entries(body)) {
    if (owns(ep.body.properties ?? {}, name)) validateFieldId(ep, name, value, bodyLabel(name))
  }
  if (
    (ep.command === 'tickets bulk' || ep.command === 'conversations bulk') &&
    object(body.action)
  ) {
    const ids = (body.ticketIds ?? body.conversationIds) as string[]
    if (new Set(ids).size !== ids.length) usage('Choose each ID just once in a bulk update.')
    const action = body.action
    if (typeof action.assignTo === 'string' && action.assignTo !== 'me')
      requireId(action.assignTo, 'principal', 'assignTo')
    if (typeof action.teamId === 'string') requireId(action.teamId, 'team', 'teamId')
    if (typeof action.tagId === 'string') requireId(action.tagId, 'conversation_tag', 'tagId')
    if (typeof action.macroId === 'string') requireId(action.macroId, 'macro', 'macroId')
    if (typeof action.statusId === 'string') requireId(action.statusId, 'ticket_status', 'statusId')
  }
  if (ep.template.startsWith('/workflows') && object(body.graph)) {
    const ids = new Set<string>()
    for (const step of body.graph.nodes as RecordData[]) {
      if (ids.has(step.id as string)) usage('Workflow step IDs must be unique.')
      ids.add(step.id as string)
      if (object(step.action) && step.action.type === 'apply_sla')
        requireId(step.action.policyId as string, 'sla_policy', 'SLA policy ID')
    }
    for (const edge of body.graph.edges as RecordData[])
      if (!ids.has(edge.from as string) || !ids.has(edge.to as string))
        usage('Workflow edges must connect existing steps.')
  }
  if (Buffer.byteLength(JSON.stringify(body)) > bodyLimit)
    usage('The JSON request is too large. Choose a smaller selection.')
  return { query, body, validation }
}
