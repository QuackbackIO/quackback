import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { digest, writeJson } from '../files'
import { confirm } from '../prompt'
import {
  failure,
  object,
  positive,
  Problem,
  sanitize,
  table,
  usage,
  type Options,
  type RecordData,
  type Result,
} from '../result'
import { protocolError, uncertain, type Client, type Reply } from './client'
import { postStatusChange, subscriberImport, type Endpoint } from './catalog'
import { connectForRead } from './identity'
import { prepareInputs } from './inputs'
import { target } from './plans'
import { configDir, privateDirectory } from './profiles'
import { roadmapPages, offsetHint } from './roadmap-pages'

type RequestInput = Awaited<ReturnType<typeof prepareInputs>>
const promptFor = (
  ep: Endpoint,
  path: string,
  origin: string,
  workspace: string,
  fields: string[],
  body: RequestInput['body']
) => {
  const lines = [origin + ' · ' + workspace, ep.method + ' /api/v1' + path, ep.summary]
  if (body instanceof Uint8Array)
    lines.push('Upload  ' + body.byteLength + ' bytes · SHA-256 ' + digest(body))
  else if (body) {
    // A prompt must be unambiguous about the scope of changes, even when
    // terminal output cannot safely contain their values (notes, tokens, etc.).
    if (fields.length) lines.push('Fields  ' + fields.join(', '))
    if (postStatusChange(ep) && body.statusId) {
      lines.push(
        body.notifySubscribers
          ? 'Followers can receive an email and a notification for each post.'
          : 'Followers will not receive a status notification. Webhooks and integrations still receive the change.'
      )
      if (body.comment) lines.push('The comment will be posted on each selected post.')
    }
    if (
      ep.template.endsWith('/updates') &&
      body.status === 'resolved' &&
      ep.template.startsWith('/status/incidents/')
    )
      lines.push(
        'Resolution can send planned replies to linked conversations even with subscriber emails off.'
      )
    if (ep.template.startsWith('/integrations') && typeof body.provider === 'string') {
      lines.push('Provider  ' + sanitize(body.provider))
      if (body.sendTest === true) lines.push('This sends a test message to the provider now.')
      if (body.revision) lines.push('This replaces the connection you reviewed.')
    }
    if (
      ep.command === 'integrations set-channel' &&
      Array.isArray(body.boardIds) &&
      body.boardIds.length === 0
    )
      lines.push('An empty list applies to every board.')
    if (ep.command === 'email test' || ep.command === 'email test-address')
      lines.push('This sends an email to your own account now.')
    if (ep.command === 'email set-spam-filter') {
      if (Array.isArray(body.trustedSenders))
        lines.push(
          'Replace the entire trust list with ' +
            body.trustedSenders.length +
            ' entries. Mail from these senders bypasses spam classification.'
        )
      if (typeof body.aiClassifier === 'boolean')
        lines.push(
          body.aiClassifier ? 'Enable AI spam classification.' : 'Disable AI spam classification.'
        )
    }
    if (
      (ep.command === 'tickets bulk' || ep.command === 'conversations bulk') &&
      object(body.action)
    ) {
      lines.push(
        'Apply ' +
          sanitize(JSON.stringify(body.action)) +
          ' to ' +
          ((body.ticketIds ?? body.conversationIds) as string[]).length +
          ' records.'
      )
      if (body.action.type === 'delete_forever')
        lines.push('This permanently deletes spam conversations and cannot be undone.')
      if (body.action.type === 'macro')
        lines.push('This immediately sends a reply to each customer and runs the macro actions.')
    }
    if (ep.command === 'messages edit')
      lines.push(
        'Plain text will replace the message body. The change may also update the linked external thread.'
      )
    if (ep.command === 'conversations add-participant')
      lines.push(
        'The added customer will receive every subsequent public reply by email. Check the recipient carefully.'
      )
    if (ep.command === 'email set-trust' && body.inboundTrust === 'lenient')
      lines.push('Lenient forwarding allows messages without strict sender authentication.')
    if (ep.command === 'websites add')
      lines.push(
        'This stores pages as recurring knowledge. Without --availability, every assistant you manage can use them.'
      )
    if (body.toolRules !== undefined)
      lines.push(
        'Replaces all built-in tool rules. An allow rule can run a write without a separate approval.'
      )
    if (subscriberImport(ep) && Array.isArray(body.emails))
      lines.push(
        'Subscribe up to ' +
          body.emails.length +
          ' existing accounts. Prior opt-outs are preserved.'
      )
    if (ep.command === 'users set-changelog' && body.subscribed === true)
      lines.push('This can restore an opt-out. Continue only at the person’s request.')
    for (const field of [
      'title',
      'name',
      'assignments',
      'availability',
      'expectedRevision',
      'expected',
      'respond',
      'qa',
      'handoff',
      'authMode',
      'toolPolicies',
      'toolRules',
      'knowledge',
      'targetId',
      'section',
      'hostname',
      'planId',
      'status',
      'statusId',
      'isPrivate',
      'publishedAt',
      'notify',
      'segmentIds',
      'categoryIds',
      'notifySubscribers',
      'role',
      'roleId',
      'canonicalPostId',
      'boardId',
      'assigneePrincipalId',
      'assigneeTeamId',
      'priority',
      'visibility',
      'on',
      'email',
      'enabled',
      'autoProvisionRole',
      'registrationId',
      'enforced',
      'twoFactor',
      'oauth',
      'openSignup',
      'autoCreateUsers',
      'acknowledgeAdminRules',
    ]) {
      if (!ep.privateInput && Object.hasOwn(body, field))
        lines.push(field + '  ' + sanitize(JSON.stringify(body[field])).slice(0, 250))
    }
    for (const name of ['postIds', 'principalIds', 'monitorIds', 'recipients', 'entries'])
      if (Array.isArray(body[name])) lines.push(name + '  ' + body[name].length + ' items')
  }
  if (ep.command === 'widget send-instructions' && object(body)) {
    lines.push(
      'This will enable Messenger and email the public install snippet to ' +
        sanitize(body.email) +
        '.'
    )
  }
  if (ep.command === 'portal set-access' && object(body)) {
    lines.push('This changes who can see existing portal content or participate.')
    if (body.visibility === 'public') lines.push('The portal will be public.')
    if (body.allowedDomains || body.allowedSegmentIds)
      lines.push('Each supplied audience list replaces the current list.')
  }
  if (ep.command === 'portal publish')
    lines.push('These design changes will become visible to portal visitors immediately.')
  if (ep.command === 'portal-invitations create' || ep.command === 'portal-invitations resend')
    lines.push('This can grant private portal access and send customer email.')
  if (ep.command === 'widget update' && object(body)) {
    if (Object.hasOwn(body, 'translations')) lines.push('The translations table will be replaced.')
    if (object(body.home) && Object.hasOwn(body.home, 'cards'))
      lines.push('All existing home cards will be replaced.')
    if (Object.hasOwn(body, 'visitorAnalytics') || Object.hasOwn(body, 'visitorDeviceTracking'))
      lines.push('This changes visitor tracking on sites using this widget.')
  }
  if (ep.command?.startsWith('languages draft-'))
    lines.push(
      'This sends the supplied text to the configured translation model and may use AI allowance. No settings will be saved.'
    )
  if (ep.command === 'tickets create-issue' && object(body)) {
    lines.push(
      'This queues a new issue on ' +
        sanitize(String(body.provider)) +
        '. Review ' +
        sanitize(String(body.revision)) +
        ' in tickets issue-preview.'
    )
    lines.push(
      body.message === 'include'
        ? 'The first customer-visible message may be sent to the tracker.'
        : 'Only the ticket title, number and a dashboard link will be sent.'
    )
  }
  if (ep.command === 'boards set-access' && object(body) && object(body.access)) {
    lines.push('Review the new board policy carefully. This can expose existing feedback.')
    lines.push(sanitize(JSON.stringify(body.access)))
  }
  if (ep.command?.endsWith(' restore') && ep.template.startsWith('/help-center'))
    lines.push('Restoring content may make it visible again.')
  if (ep.command?.startsWith('changelog-labels ') && ep.effect === 'write')
    lines.push('Changing a label can change who sees existing releases.')
  if (ep.command?.endsWith(' reply')) lines.push('A reply is visible to the customer.')
  if (ep.command === 'status clear-history')
    lines.push(
      'This permanently deletes resolved incidents and historical uptime events in the selected workspace.'
    )
  if (ep.command === 'invitations create' || ep.command === 'invitations resend')
    lines.push('This may send an email and reserve a team seat.')
  if (ep.command === 'users merge-lead')
    lines.push('This permanently moves activity to the identified portal user.')
  if (ep.command === 'domains set-section' || ep.command === 'domains verify-section')
    lines.push(
      'A verified section hostname can serve the portal and receive a portal sign-in session.'
    )
  if (ep.command === 'users qualify')
    lines.push('A name match updates the existing company for everyone who belongs to it.')
  if (ep.command === 'users block')
    lines.push('The customer will lose access and stop receiving automated email.')
  if (ep.template.startsWith('/segments') && ep.effect !== 'read')
    lines.push('Membership can change access to private boards and targeted content.')
  if (ep.template.startsWith('/identity/'))
    lines.push(
      'Sign-in changes may affect access to this workspace. Check the provider, recovery options and automatic role grants.'
    )
  if (ep.command === 'notifications set-preferences' && fields.includes('matrix'))
    lines.push('This replaces your entire notification matrix. Review all channels.')
  if (ep.command === 'keys set-policy')
    lines.push(
      'This affects new personal keys. Existing credentials keep working until revoked or expired.'
    )
  if (ep.command === 'widget rotate-secret')
    lines.push(
      'This invalidates existing widget signatures and pairing codes. Replace the secret on your application server.'
    )
  if (ep.command === 'widget pair')
    lines.push('Redeeming this code can enable the widget and reveal its signing secret.')
  if (ep.command === 'widget secret')
    lines.push('Keep the widget signing secret on your application server only.')
  if (ep.command === 'members update')
    lines.push('Changing a role can grant access to workspace data and take a seat.')
  if (ep.command === 'email set-forwarding' && object(body)) {
    lines.push(
      body.add === true
        ? 'This adds an inbound address.'
        : body.previous
          ? 'This replaces the specified inbound address.'
          : 'This sets the first inbound address. To select a different address, use --previous.'
    )
  }
  if (ep.command === 'email clear-forwarding')
    lines.push(
      object(body) && body.address
        ? 'This removes the selected forwarding address.'
        : 'This removes the first forwarding address. To select one by name, use --address.'
    )
  if (ep.command === 'workflows run')
    lines.push(
      'This live run skips audience and trigger filters. It can send messages or contact external services.'
    )
  if (ep.command === 'workflows status' && object(body) && body.status === 'live')
    lines.push('Future matching events will run these steps automatically.')
  if (ep.command === 'workflows update' || ep.command === 'workflows restore')
    lines.push('Editing a live workflow changes what runs on the next event.')
  if (ep.command === 'teams set-members')
    lines.push('This replaces every existing membership of this team.')
  if (ep.command === 'comments create' && object(body) && !body.isPrivate)
    lines.push('This comment will be public to people who can see the post.')
  if (ep.command === 'maintenance create' && object(body) && body.postOnStatusPage !== false)
    lines.push('The status page will announce this window to subscribers.')
  if (ep.command === 'posts merge')
    lines.push('The first post will be merged into the canonical post.')
  if (ep.method === 'DELETE' || ep.command?.includes('rotate'))
    lines.push('This action may be irreversible.')
  if (ep.command?.includes('draft-translation')) lines.push('This action can consume AI credits.')
  return lines.join('\n')
}

function selectedFields(ep: Endpoint, opts: Options) {
  if (opts.fields === undefined) return
  const fields = opts.fields.split(',').map((f) => f.trim())
  if (new Set(fields).size !== fields.length || fields.some((f) => !ep.fields.includes(f)))
    usage('Choose each field once from ' + ep.fields.join(', ') + '.')
  return fields
}

const columns = [
  'id',
  'name',
  'title',
  'slug',
  'displayName',
  'status',
  'subject',
  'priority',
  'email',
  'createdAt',
  'updatedAt',
  'label',
  'locale',
  'isPublic',
  'description',
  'content',
  'body',
]
function humanRecords(data: unknown, fields: string[] | undefined) {
  if (!Array.isArray(data)) return data === null ? 'Done.' : JSON.stringify(data, null, 2)
  if (!data.length) return 'No results.'
  const keys = Object.keys(data[0] ?? {})
  const defaults = columns.filter((k) => keys.includes(k))
  const shown = fields ?? (defaults.length ? defaults : keys).slice(0, 5)
  return shown.length ? table(data, shown) : JSON.stringify(data, null, 2)
}
function project(row: RecordData, fields: string[] | undefined) {
  if (!fields) return row
  return Object.fromEntries(fields.filter((f) => Object.hasOwn(row, f)).map((f) => [f, row[f]]))
}
function shape(ep: Endpoint, data: unknown): boolean {
  if (ep.result === 'empty') return data === null
  const valid = (row: unknown) =>
    object(row) && (ep.emptyObject || ep.fields.some((f) => Object.hasOwn(row, f)))
  return ep.result === 'array' ? Array.isArray(data) && data.every(valid) : !!valid(data)
}

function cursorPage(reply: Reply) {
  const p = reply.meta?.pagination
  if (!object(p) || typeof p.hasMore !== 'boolean') return null
  if (!p.hasMore) return { hasMore: false, cursor: null }
  if (
    typeof p.cursor !== 'string' ||
    !p.cursor ||
    p.cursor.length > 1024 ||
    /[\s\u0000-\u001f\u007f]/.test(p.cursor)
  )
    return null
  return { hasMore: true, cursor: p.cursor }
}
async function request(
  client: Client,
  ep: Endpoint,
  path: string,
  input: RequestInput,
  opts: Options
) {
  const { query, body } = input
  if (ep.pagination === 'offset') return roadmapPages(client, path, input, opts)
  if (ep.pagination === 'none') {
    const result = await client.request(path, {
      method: ep.method,
      body,
      query,
      validation: input.validation,
    })
    if (!shape(ep, result.data))
      throw ep.effect === 'read' ? protocolError() : uncertain(path, ep.method)
    return { data: result.data, meta: result.meta ?? {} } as Result
  }
  const max = positive(opts.maxPages, 100, 1000, 'max-pages')
  // Scrollback returns the newest page first, oldest first within a page.
  // Buffer pages and concatenate once to preserve order even on partial reads.
  const ticket = ep.key === 'GET /tickets/{ticketId}/messages'
  const backwards = ticket || ep.key === 'GET /conversations/{conversationId}/messages'
  const resume = ticket ? 'before' : 'cursor'
  const chunks: RecordData[][] = []
  const rows = () => (backwards ? [...chunks].reverse() : chunks).flat()
  // Sync history applies row-level visibility after scanning each page.
  // An advancing cursor can legitimately cross an entirely hidden page.
  const filteredPages = ep.key === 'GET /integration-sync'
  const seen = new Set<string>(query[resume] ? [query[resume]] : [])
  const ids = new Set<string>()
  // Directory rows and voters identify a person by principalId. Older
  // offset-based servers can repeat a row or skip one after a concurrent edit.
  const directory = ep.key === 'GET /users'
  const people = directory || ep.key === 'GET /posts/{postId}/voters'
  let directoryTotal: number | undefined
  let pages = 0,
    total = 0
  let last: RecordData = {}
  const partial = (message: string, err?: unknown): Result => ({
    data: rows(),
    meta: { ...last, pages, complete: false },
    exit: 11,
    error: err ? failure(err).toJSON() : { code: 'incomplete_results', message },
  })
  for (;;) {
    let reply: Reply
    try {
      if (query[resume] && ep.parameters.some((p) => p.name === 'strictCursor')) {
        query.strictCursor = 'true'
        input.validation.labels.delete('strictCursor')
      }
      reply = await client.request(path, { query, validation: input.validation })
      if (
        !shape(ep, reply.data) ||
        !Array.isArray(reply.data) ||
        (query.limit && reply.data.length > Number(query.limit))
      )
        throw protocolError()
      if (
        ep.key === 'GET /help-center/articles' &&
        query.status === 'draft' &&
        reply.data.some((row) => row.publishedAt !== null)
      )
        throw new Problem(
          'draft_access_required',
          'The server did not return a draft-only list. Check Help Center management access.'
        )
    } catch (error) {
      if (!pages) throw error
      return partial('A later page failed.', error)
    }
    const chunk = reply.data as RecordData[]
    if (!filteredPages && pages && !chunk.length)
      return partial('The server promised another page and returned no records. Restart the list.')
    total += Buffer.byteLength(JSON.stringify(chunk))
    if (total > 32 * 1024 * 1024)
      return partial('The result exceeds 32 MiB. Continue with a smaller selection.')
    const page = cursorPage(reply)
    const pagination = reply.meta?.pagination
    if (directory && object(pagination) && typeof pagination.total === 'number') {
      if (directoryTotal !== undefined && pagination.total !== directoryTotal) {
        return partial('The directory changed during this read. Restart the list.')
      }
      directoryTotal = pagination.total
    }
    // Keep a trusted resume point when a server repeats or truncates a page.
    for (const item of chunk) {
      const id = people && typeof item.principalId === 'string' ? item.principalId : item.id
      if (typeof id !== 'string') continue
      if (ids.has(id)) return partial('A record repeated. Restart the list and narrow the filters.')
      ids.add(id)
    }
    chunks.push(chunk)
    pages++
    last = { ...reply.meta }
    if (!page || (page.cursor && (seen.has(page.cursor) || (!filteredPages && !chunk.length))))
      return partial(
        'The server omitted or repeated a continuation cursor. Recheck this selection.'
      )
    if (
      ep.key === 'GET /help-center/articles' &&
      query.search &&
      !page.hasMore &&
      (!object(last.pagination) || last.pagination.searchMode !== 'keyword')
    ) {
      if (opts.all)
        return partial(
          'This server may cap article search results. List without a search filter or update the server.'
        )
      return { data: rows(), meta: { ...last, pages, complete: false, searchLimited: true } }
    }
    if (!page.cursor || !opts.all)
      return { data: rows(), meta: { ...last, pages, complete: !page.hasMore } } as Result
    if (pages >= max) return partial('Reached --max-pages. Continue with the last cursor.')
    seen.add(page.cursor)
    query[resume] = page.cursor
    // This cursor came from the server, even if the first page used --cursor.
    input.validation.labels.delete(resume)
  }
}

async function separateSecrets(ep: Endpoint, result: Result, opts: Options) {
  if (!ep.privateFields?.length || opts.showSecrets) return
  const secrets: RecordData[] = []
  for (const row of Array.isArray(result.data) ? result.data : [result.data]) {
    if (!object(row)) continue
    const privateValues: RecordData = {}
    for (const f of ep.privateFields)
      if (row[f] != null) {
        privateValues[f] = row[f]
        delete row[f]
      }
    if (Object.keys(privateValues).length)
      secrets.push({ ...(typeof row.id === 'string' ? { id: row.id } : {}), ...privateValues })
  }
  if (!secrets.length) return
  if (ep.effect === 'read') {
    result.meta = { ...result.meta, privateFieldsOmitted: true }
    return
  }
  const dir = join(configDir(), 'secrets')
  const file = join(dir, randomUUID() + '.json')
  try {
    await privateDirectory(configDir())
    await privateDirectory(dir)
    await writeJson(file, { operation: ep.key, secrets })
    result.meta = { ...result.meta, secretFile: file }
  } catch {
    result.exit = 11
    result.error = {
      code: 'secret_not_saved',
      message:
        'The server confirmed the change, but the one-time secret could not be saved. Check the destination before rotating it again.',
    }
  }
}

export async function call(
  ep: Endpoint,
  path: string,
  opts: Options,
  named = true,
  defaults?: RecordData
): Promise<Result> {
  if (ep.dedicated)
    usage(
      'Use quackback ' +
        ep.dedicated +
        ' to review this operation. This command requires its dedicated workflow.'
    )
  if (opts.maxPages !== undefined && !opts.all) usage('Use --max-pages with --all.')
  if (opts.maxPages !== undefined) positive(opts.maxPages, 100, 1000, 'max-pages')
  if (opts.showSecrets && !ep.privateFields?.length)
    usage('This operation has no private response fields to reveal.')
  if (opts.dryRun && (opts.yes || opts.showSecrets))
    usage('Use --dry-run alone without approval or private output.')
  if (ep.effect === 'read' && opts.yes) usage('This operation requires no confirmation.')
  if ((opts.all || opts.maxPages !== undefined) && ep.pagination === 'none')
    usage('Use --all only with a paginated list.')
  const fields = selectedFields(ep, opts)
  const input = await prepareInputs(ep, opts, named, defaults)
  const { query, body } = input
  const keys =
    body instanceof Uint8Array || !body
      ? []
      : Object.keys(body)
          .filter((name) => Object.hasOwn(ep.body?.properties ?? {}, name))
          .sort()
  if (opts.dryRun) {
    const data = {
      method: ep.method,
      path: '/api/v1' + path,
      ...(postStatusChange(ep) && object(body) && body.statusId
        ? {
            records: Array.isArray(body.postIds) ? body.postIds.length : 1,
            notifySubscribers: body.notifySubscribers,
          }
        : {}),
      ...((ep.command === 'tickets bulk' || ep.command === 'conversations bulk') &&
      object(body) &&
      object(body.action)
        ? {
            records: ((body.ticketIds ?? body.conversationIds) as string[]).length,
            action: body.action.type,
          }
        : {}),
      ...(subscriberImport(ep) && object(body) && Array.isArray(body.emails)
        ? {
            records: body.emails.length,
            uniqueAddresses: new Set(body.emails.map((v) => String(v).trim().toLowerCase())).size,
          }
        : {}),
      ...(Object.keys(query).length ? { queryFields: Object.keys(query).sort() } : {}),
      ...(body instanceof Uint8Array
        ? { uploadBytes: body.byteLength, sha256: digest(body) }
        : body
          ? { bodyFields: keys }
          : {}),
    }
    return {
      data,
      meta: {
        offline: true,
        sent: false,
        scope: ep.scope,
        permission: ep.permission,
        validation: 'local',
      },
    }
  }
  let client: Client, workspaceId: string | undefined
  if (ep.effect === 'read')
    client = await connectForRead(opts, {
      drafts: ep.key === 'GET /help-center/articles' && query.status === 'draft',
    })
  else {
    const verified = await target(opts)
    client = verified.client
    workspaceId = verified.destination.workspaceId
    // Older handlers can silently strip new request fields. Do not turn an
    // audience restriction into public content or an opt-out into email.
    const capabilities = verified.me.capabilities
    if (
      ep.template.startsWith('/workflows/') &&
      keys.includes('revision') &&
      capabilities.workflowRevisions !== true
    )
      throw new Problem(
        'workflow_revision_unavailable',
        'This server or key cannot confirm workflow revisions. Check workflow access and update the server.'
      )
    if (
      ep.template === '/settings/email/forwarding' &&
      keys.some((field) => ['address', 'add', 'previous'].includes(field)) &&
      capabilities.inboundAddresses !== true
    )
      throw new Problem(
        'inbound_addresses_unavailable',
        'This server or key cannot select a forwarding address. Check email access and update the server.'
      )
    if (
      (ep.key === 'POST /changelog' || ep.key === 'PATCH /changelog/{entryId}') &&
      keys.some((field) =>
        [
          'publishedAt',
          'notify',
          'categoryIds',
          'segmentIds',
          'displayDate',
          'featuredImageUrl',
        ].includes(field)
      ) &&
      !capabilities.changelogDelivery
    )
      throw new Problem(
        'delivery_unavailable',
        'This server or key cannot confirm these publication settings. Check changelog.manage and update the server before publishing.'
      )
    if (
      ep.template.startsWith('/help-center/') &&
      keys.includes('segmentIds') &&
      !capabilities.articleTargeting
    )
      throw new Problem(
        'targeting_unavailable',
        'This server or key cannot confirm audience restrictions. Check Help Center management access and update the server.'
      )
    await confirm(promptFor(ep, path, client.origin, workspaceId, keys, body), opts, client)
  }
  const result = await request(client, ep, path, input, opts)
  const statusBatch = ep.key === 'POST /posts/bulk-status'
  if (
    (statusBatch || ep.command === 'tickets bulk' || ep.command === 'conversations bulk') &&
    object(body)
  ) {
    const { data } = result
    if (!object(data) || !Array.isArray(data.succeeded) || !Array.isArray(data.failed))
      throw uncertain(path, ep.method)
    const expected = (
      statusBatch ? body.postIds : (body.ticketIds ?? body.conversationIds)
    ) as string[]
    const returned = [...data.succeeded, ...data.failed.map((row) => (object(row) ? row.id : null))]
    // Post status batches use only the two ID lists. Support batches also
    // carry a required complete flag which must agree with their results.
    const complete = data.failed.length === 0
    if (
      ((!statusBatch || data.complete !== undefined) && data.complete !== complete) ||
      returned.length !== expected.length ||
      new Set(returned).size !== expected.length ||
      returned.some((id) => !expected.includes(id))
    )
      throw uncertain(path, ep.method)
    result.meta = { ...result.meta, complete }
    if (data.failed.length) {
      result.exit = 11
      result.error = {
        code: 'partial_result',
        message: statusBatch
          ? data.failed.length +
            ' of ' +
            expected.length +
            ' posts were not confirmed. Check the status and comments on each failed post before trying again. Do not repeat the batch.'
          : data.failed.some((row) => row.code === 'CHECK_REPLY')
            ? 'Some replies or follow-up actions were not confirmed. Inspect each affected thread before sending again.'
            : 'Review failed IDs before retrying individual changes. Successful changes were kept.',
      }
    }
  }
  if (
    ep.command === 'macros apply' &&
    object(result.data) &&
    Array.isArray(result.data.actions) &&
    Array.isArray(result.data.applied) &&
    result.data.actions.length !== result.data.applied.length
  ) {
    result.exit = 11
    result.meta = { ...result.meta, complete: false }
    result.error = {
      code: 'partial_result',
      message: 'Some macro actions were not confirmed. Check the thread before trying again.',
    }
  }
  if (ep.effect === 'write' && ep.template.startsWith('/segments')) {
    const rows = Array.isArray(result.data) ? result.data : [result.data]
    const partial = rows.some(
      (row) =>
        object(row) &&
        (row.scheduleSynced === false ||
          row.error ||
          (Array.isArray(row.failed) && row.failed.length))
    )
    if (partial) {
      result.exit = 11
      result.error = {
        code: 'partial_result',
        message:
          'Some changes were saved. Review failed IDs and schedule status before retrying any individual item.',
      }
      result.meta = { ...result.meta, complete: false }
    }
  }
  if (ep.command?.startsWith('portal-invitations ') && object(result.data)) {
    const rows = Array.isArray(result.data.results) ? result.data.results : [result.data]
    // A held invitation is already queued, including in a batch with failures.
    const held = (row: unknown) => object(row) && row.held === true
    const hasHeld = rows.some(held)
    const heldNotice =
      'The workspace has reached its daily invitation limit. Do not resend held invitations. They are sent automatically if the limit allows before they expire.'
    if (
      rows.some(
        (row) =>
          object(row) &&
          (row.ok === false ||
            (row.emailSent === false && !held(row)) ||
            row.status === 'no_op_already_accepted')
      )
    ) {
      result.exit = 11
      result.error = {
        code: 'portal_invite_incomplete',
        message:
          'Some portal invitations could not be confirmed. Check the results, mail settings and pending invitations before trying again.' +
          (hasHeld ? ' ' + heldNotice : ''),
      }
      result.meta = { ...result.meta, complete: false }
    } else if (hasHeld) {
      result.exit = 11
      result.error = {
        code: 'portal_invite_held',
        message: heldNotice,
      }
      result.meta = { ...result.meta, complete: false }
    }
  }
  if (
    ep.command?.startsWith('languages draft-') &&
    object(result.data) &&
    result.data.kind !== 'draft'
  ) {
    result.exit = 11
    result.error = {
      code: 'translation_unavailable',
      message:
        result.data.kind === 'paused'
          ? 'The AI allowance is used up.'
          : 'Unable to draft this text. Check the selected language, translation provider and plan.',
    }
    result.meta = { ...result.meta, complete: false }
  }
  if (
    ep.command === 'connectors refresh' &&
    object(result.data) &&
    result.data.status === 'error'
  ) {
    result.exit = 11
    result.error = {
      code: 'refresh_failed',
      message:
        'The server recorded an unsuccessful refresh. Check connector authorization and availability.',
    }
    result.meta = { ...result.meta, complete: false }
  }
  if (
    ep.command === 'connectors create' &&
    object(result.data) &&
    result.data.authorizationRequired === true
  ) {
    result.meta = {
      ...result.meta,
      complete: false,
      next: 'quackback connectors authorize ' + result.data.id,
    }
  }
  if (
    (ep.command === 'tickets create-issue' || ep.command === 'tickets issue-status') &&
    object(result.data)
  ) {
    const state = String(result.data.state)
    const complete = state === 'succeeded'
    result.meta = {
      ...result.meta,
      complete,
      ...(!complete
        ? {
            next:
              'quackback tickets issue-status ' +
              path.split('/')[2] +
              ' ' +
              String(result.data.operationId),
          }
        : {}),
    }
    if (
      ['cancelled', 'superseded', 'failed', 'conflict', 'auth_required', 'uncertain'].includes(
        state
      )
    ) {
      result.exit = state === 'uncertain' ? 12 : 11
      result.error = {
        code: 'issue_incomplete',
        message:
          'The issue was not confirmed. Review the operation and its tracker before taking further action.',
      }
    }
  }
  await separateSecrets(ep, result, opts)
  if (Array.isArray(result.data)) result.data = result.data.map((row) => project(row, fields))
  else if (object(result.data)) result.data = project(result.data, fields)
  result.meta = {
    ...result.meta,
    ...client.destination,
    ...(workspaceId ? { workspaceId } : {}),
    operation: ep.key,
  }
  if (ep.pagination === 'offset' && result.error?.retryable && object(result.meta.pagination)) {
    const offset = result.meta.pagination.nextOffset
    if (typeof offset === 'number')
      result.error.hint = [result.error.hint, offsetHint(offset, named, true)]
        .filter(Boolean)
        .join(' ')
  }
  const data = result.data
  const info = result.meta
  const notes = [
    typeof info.secretFile === 'string'
      ? 'Private credentials saved to ' + sanitize(info.secretFile) + '. Keep the file private.'
      : '',
    info.privateFieldsOmitted
      ? 'Private fields omitted. Use --show-secrets only in a private terminal.'
      : '',
    info.complete === false && object(info.pagination) && info.pagination.hasMore && !result.error
      ? ep.pagination === 'offset'
        ? 'More results are available. ' + offsetHint(info.pagination.nextOffset, named)
        : 'More results are available. Run with --all or use a cursor.'
      : '',
    ep.result === 'empty' ? 'Confirmed ' + ep.method + ' ' + path : '',
  ].filter(Boolean)
  return {
    ...result,
    get human() {
      return [humanRecords(data, fields), ...notes].join('\n')
    },
  }
}
