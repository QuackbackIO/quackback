import { writeNew } from '../files'
import { filters, outOption, searchOption, yesOption, type Spec } from '../registry'
import {
  labelled,
  object,
  Problem,
  sanitize,
  usage,
  type Options,
  type RecordData,
  type Result,
} from '../result'
import { type Operation } from './contract'
import {
  catalog,
  findEndpoint,
  formatPath,
  inputs,
  kebab,
  kinds,
  longFlag,
  methods,
  pathNames,
  postStatusChange,
  subscriberImport,
  textField,
  threadMessage,
  type Endpoint,
  type Input,
  type Method,
} from './catalog'
import { macroWarning } from './notices'
import { previewNotice, previewTarget } from './preview'
import { call } from './call'
import { target } from './plans'
import { connectForRead } from './identity'
import { isId } from './types'
import { protocolError } from './client'

type Flags = NonNullable<Spec['options']>
const dry: Flags[number] = [
  '--dry-run',
  'Preview the target and request values without sending data',
]
const secret: Flags[number] = [
  '--show-secrets',
  'Include one-time credentials in output. Keep the result private',
]
const data: Flags[number] = [
  '--data <json>',
  'JSON body, @file or - for stdin. Use a private file for sensitive values',
]
const retryKey: Flags[number] = [
  '--retry-key <key>',
  'Ticket and conversation replies and notes get a new key by default. On supported servers, reply keys last 24 hours. Changing the text or files sends a new reply. Notes can be sent again.',
]
const query: Flags[number] = [
  '--query <json>',
  'Query fields in a JSON object, @file or - for stdin',
]
const all: Flags = [
  ['--all', 'Read all pages up to the page and memory limits'],
  ['--max-pages <n>', 'Page budget with --all, 1 to 1000 (default 100)'],
]
const stdin = 'One JSON object with --data - or --query -, or file contents with --file -'
const writes: Flags = [dry, yesOption]
const idExample = (name: string) => '"$' + kebab(name).toUpperCase().replaceAll('-', '_') + '"'
const argsFor = (ep: Endpoint) =>
  pathNames(ep)
    .map((name) => '<' + kebab(name) + '>')
    .join(' ')

const arrayExamples: Record<string, unknown> = {
  visibleSegmentIds: 'segment_01h455vb4pex5vsknk084sn02q',
  columns: {
    statusId: 'post_status_01h455vb4pex5vsknk084sn02q',
    name: 'Planned',
    icon: null,
    color: '#059669',
    position: 0,
  },
  attachments: { fileId: 'file_01h455vb4pex5vsknk084sn02q' },
  affectedComponents: {
    componentId: 'status_component_01h455vb4pex5vsknk084sn02q',
    componentStatus: 'partial_outage',
  },
  fields: {
    key: 'region',
    label: 'Region',
    type: 'text',
    required: false,
    visibleToCustomer: true,
    order: 0,
  },
  actions: { type: 'set_priority', priority: 'high' },
  operations: { op: 'setProfileSync', syncOnSignIn: true },
  options: { label: 'North' },
  events: { eventType: 'post.created', enabled: true },
}

function arrayHelp({ name, schema }: Input) {
  if (kinds(schema).includes('string'))
    return 'Plain text. Use --data for arrays, numbers or booleans'
  if (kinds(schema.items ?? {}).includes('string')) return 'Comma-separated values or a JSON array'
  return Object.hasOwn(arrayExamples, name)
    ? "JSON array, for example '" + JSON.stringify([arrayExamples[name]]) + "'"
    : 'JSON array'
}

function describeInput(input: Input, ep: Endpoint) {
  if (input.name === 'publishedAt') {
    if (ep.key === 'PATCH /help-center/articles/{articleId}')
      return 'Publish immediately with a current or past timestamp. Articles cannot be scheduled. Use null to unpublish.'
    if (ep.key === 'POST /changelog' || ep.key === 'PATCH /changelog/{entryId}')
      return (
        'A future time schedules the release. A current or past time publishes it now. Choose --notify true or --notify false.' +
        (ep.method === 'PATCH' ? ' Use null to unpublish.' : ' Omit to save a draft.')
      )
  }
  if (postStatusChange(ep)) {
    if (input.name === 'statusId')
      return (
        (input.required ? 'Required. ' : '') +
        'Use a post_status_… ID from quackback statuses list. Choose --notify true or --notify false.'
      )
    if (input.name === 'notifySubscribers')
      return 'Required with --status. Choose true to notify followers or false to skip follower notifications. Webhooks and integrations still receive the change.'
  }
  const { schema, required } = input
  const detail = schema.enum
    ? 'Choose ' + schema.enum.join(' | ')
    : schema.description
        ?.replace(/\s+/g, ' ')
        .trim()
        .replace(/^(TypeID.*|[A-Z][a-z]+ ID)$/, '') ||
      (kinds(schema).includes('array') ? arrayHelp(input) : kebab(input.name).replaceAll('-', ' '))
  return (
    (required ? 'Required. ' : '') +
    detail +
    (kinds(schema).includes('null') ? ' · null clears' : '')
  )
}
function requestFlags(ep: Endpoint) {
  const options: Flags = []
  for (const i of inputs(ep)) options.push([longFlag(i), describeInput(i, ep)])
  if (ep.binary)
    options.push(['--file <path>', 'Upload raw bytes. Use - with an explicit filename for stdin'])
  else if (ep.body) {
    if (subscriberImport(ep))
      options.push(
        ['--file <path>', 'Read a UTF-8 CSV with an Email header or - for stdin'],
        ['--consent', 'Confirm each person agreed to receive these emails']
      )
    const content = textField(ep)
    if (content)
      options.push(['--file <path>', 'Read ' + content + ' as UTF-8 from a file or - for stdin'])
    options.push(
      ep.privateInput ? ['--data <source>', 'Private JSON from @file or - for stdin'] : data
    )
  }
  if (threadMessage(ep)) options.push(retryKey)
  if (ep.template.endsWith('/assign')) options.push(['--unassign', 'Remove the current assignment'])
  if (ep.pagination !== 'none') options.push(...all)
  if (ep.privateFields?.length) options.push(secret)
  if (ep.template.endsWith('/transcript')) options.push(outOption)
  else if (ep.effect === 'read' && ep.fields.length) options.push(...filters)
  options.push(...(ep.effect === 'read' ? [dry] : writes))
  return options
}
const examples: Record<string, string> = {
  'labels create': '--name "Returns" --color "#059669"',
  'labels update': '--name "Returns and refunds"',
  'tickets link': '--tracker "$TRACKER_TICKET_ID"',
  'tickets unlink': '--tracker "$TRACKER_TICKET_ID"',
  'tickets due': '--due-at 2030-01-15T09:00:00Z',
  'tickets link-conversation': '--conversation-id "$CONVERSATION_ID"',
  'conversations end': '--reason resolved',
  'conversations snooze': '--until 2030-01-01T12:00:00Z',
  'conversations share-post': '--post-id "$POST_ID"',
  'conversations suggest-post': '--board "$BOARD_ID" --title "Keyboard shortcuts"',
  'conversations create-post':
    '--board "$BOARD_ID" --title "Keyboard shortcuts" --file public-summary.md',
  'conversations track': '--post-id "$POST_ID"',
  'ticket-types create': '--name Escalation --category back_office',
  'ticket-types update': '--name "Escalation request"',
  'ticket-statuses create': '--name Investigating --category open --color "#3872ad"',
  'ticket-statuses update': '--name Reviewing',
  'ticket-statuses reorder': '--statuses "$TICKET_STATUS_IDS"',
  'ticket-statuses set-stages': '--data @stages.json',
  'macros create': '--name Greeting --body "Hello {firstName}"',
  'macros update': '--file updated-reply.md',
  'macros apply': '--conversation-id "$CONVERSATION_ID"',
  'macros preview': '--conversation-id "$CONVERSATION_ID"',
  'sla create': '--name "Business hours" --first-response-target-secs 3600',
  'sla update': '--time-to-close-target-secs 86400',
  'workflows create': '--name "Triage" --class background --trigger-type conversation.created',
  'workflows status': '--status paused',
  'workflows update': '--name "Mail triage"',
  'workflows restore': '--data @restore.json',
  'workflows webhook-secret': '--data @destination.json',
  'workflows run': '--conversation-id "$CONVERSATION_ID"',
  'companies create': '--name "Example" --domain example.test',
  'companies update': '--plan enterprise',
  'users set-company': '--company "$COMPANY_ID"',
  'users qualify': '--name "Example" --industry Travel',
  'company-attributes create': '--key sector --label Sector --type string',
  'company-attributes update': '--label "Business sector"',
  'user-attributes create': '--key active --label Active --type boolean',
  'user-attributes update': '--label "Active customer"',
  'users tag': '--name VIP',
  'users merge-lead': '--into "$PRINCIPAL_ID"',
  'segments create': '--type manual --name "Beta testers" --slug beta',
  'segments update': '--color "#3b5ace"',
  'segments values': '--attribute country --prefix UK',
  'boards set-access': '--data @board-access.json',
  'analytics feedback': '--period 7d',
  'analytics visitors': '--surface portal --period 30d',
  'analytics support': '--period 90d',
  'analytics attributes': '--key region --period 30d',
  'articles translation-status': '--status published',
  'changelog translation-status': '--status draft',
  'changelog-labels create': '--name Improvements --color "#059669"',
  'changelog-labels update': '--name Fixes',
  'changelog-labels reorder': '--ids "$RELEASE_LABEL_IDS"',
  'changelog shipped': '--search search',
  'domains add': '--name example.com',
  'domains verify': '--name example.com',
  'domains get': '--name example.com',
  'domains set-section': '--section help --hostname help.example.com',
  'domains verify-section': '--section help',
  'identity update': '--open-signup false',
  'identity save-provider': '--data @provider.json',
  'identity set-secret': '--data @private.json',
  'identity mapping': '--data @mapping.json',
  'identity add-domain': '--name example.com',
  'identity enforce-domain': '--enforced false',
  'identity redirect-style': '--style current',
  'developers update': '--allow-registration false',
  'keys set-policy': '--enabled false',
  'identity remove-oauth': '--provider github',
  'identity set-oauth': '--data @private.json',
  'profile update': '--language fr',
  'notifications set-preferences': '--email-muted true',
  'notifications list': '--unread-only true',
  'inbox-views create':
    '--name Urgent --filters \'{"rules":[{"field":"priority","value":"urgent"}]}\' --is-shared false',
  'post-views create': '--name Popular --filters \'{"minVotes":5}\' --is-shared false',
  'conversation-attributes create':
    '--key region --label Region --field-type select --options \'[{"label":"EMEA"},{"label":"APAC"}]\'',
  'conversations set-attribute': '--data \'{"key":"follow_up","value":true}\'',
  'tickets set-attribute': '--data \'{"key":"follow_up","value":null}\'',
  'status-subscribers import': '--file subscribers.csv --consent',
  'changelog import-subscribers': '--file subscribers.csv --consent',
  'users set-changelog': '--subscribed false',
  'incident-templates create':
    '--name Partial --title "Reduced availability" --body "We are investigating."',
  'incidents edit': '--title "Delayed delivery"',
  'monitor-groups create': '--name Platform',
  'conversations link-incident': '--target-id "$INCIDENT_ID"',
  'incidents set-reply': '--body "All fixed. Thanks for your patience."',
  'downtimes set-reply': '--body "Service is back to normal."',
  'guidance create': '--name Style --instruction "Use short sentences"',
  'skills create': '--name Shipping --when-to-use "Shipping questions" --file shipping.md',
  'guidance reorder': '--rules "$RULE_IDS"',
  'websites add': '--url https://docs.example.test/help --crawl true --page-limit 20',
  'websites share': '--availability \'{"agent":true,"copilot":false}\'',
  'web-pages share': '--availability \'{"agent":false,"copilot":true}\'',
  'web-pages toggle': '--enabled false',
  'agent update': '--revision 1 --tone professional --response-length brief',
  'copilot update': '--revision 1 --qa true',
  'agent deploy': '--expected \'{"enabled":false,"respond":false}\' --enabled true --respond false',
  'connectors create': '--data @private.json',
  'connectors update': '--enabled false',
  'connectors set-token': '--data @private.json',
  'integration-sync list': '--provider github --filter attention --all',
  'integration-sync recover':
    '--action cancel --revision 1 --action-id 3d3a6449-40b2-4fa9-827e-40c5a87fc550',
  'integrations authorize': '--provider github',
  'integrations destinations': '--kind repo',
  'integrations update': '--revision "$REVISION" --enabled false',
  'integrations set-channel':
    '--revision "$REVISION" --channel C123 --events \'[{"eventType":"post.created","enabled":true}]\' --boards "$BOARD_ID"',
  'integrations set-destination': '--revision "$REVISION" --kind repo --destination org/repo',
  'integrations connect': '--data @connection.json',
  'integrations set-credentials': '--data @provider.json',
  'email add-address': '--address replies@example.test --sender-name "Support"',
  'email set-forwarding': '--target support@example.test',
  'email clear-forwarding': '--address support@example.test',
  'email set-trust': '--trust strict',
  'email sender': '--surface feedback',
  'email set-sender': '--surface feedback --mode default',
  'email test': '--purpose feedback.new_comment',
  'email preview': '--purpose feedback.new_comment --locale fr',
  'tickets link-issue': '--provider github --reference "org/repo#23"',
  'tickets issue-preview': '--provider github --message omit',
  'tickets create-issue': '--provider github --message omit --revision "$REVISION"',
  'integrations search-issues': '--provider github --query "Import history"',
  'integrations issue-statuses': '--provider github',
  'widget update': '--revision "$REVISION" --launcher-label "Talk to us"',
  'languages preview': '--language fr',
  'languages draft-help': '--language fr --texts \'{"homepageTitle":"How can we help?"}\'',
  'languages draft-messenger': '--language fr --texts \'{"welcomeMessage":"Hello!"}\'',
  'portal set-access': '--revision "$REVISION" --visibility private',
  'portal publish': '--revision "$REVISION" --header-name "Product feedback"',
  'portal-invitations create': '--data @customers.json',
  'moderation set-default': '--require-approval anonymous --hold-links true',
  'integrations map-statuses': '--revision "$REVISION" --status-mappings \'{"Done":null}\'',
  'assets icon': '--file image.png',
  'assets favicon': '--file image.png',
  'assets header-logo': '--file image.png',
  'assets font': '--file body.woff2',
  'assets agent-avatar': '--file image.png',
  'assets article-image': '--file image.png',
  'assets changelog-image': '--file image.png',
  'assets post-image': '--file image.png',
  'profile set-avatar': '--file image.png',
  'widget set-hero': '--file image.png',
  'widget send-instructions': '--email developer@example.org',
  'tickets unread': '--message-id "$MESSAGE_ID"',
  'tickets add-watcher': '--principal-id "$PRINCIPAL_ID"',
  'tickets remove-watcher': '--principal-id "$PRINCIPAL_ID"',
  'tickets add-participant': '--email customer@example.com',
  'posts add-subscriber': '--principal-id "$PRINCIPAL_ID"',
  'tickets mute': '--days 7',
  'tickets transcript': '--out ticket.md',
  'conversations transcript': '--out conversation.md',
  'conversations unread': '--message-id "$MESSAGE_ID"',
  'conversations add-participant': '--email teammate@example.com',
  'conversations remove-participant': '--principal-id "$PRINCIPAL_ID"',
  'inbox set-availability': '--availability away',
  'messages edit': '--file correction.txt',
  'messages react': '--emoji 👍',
  'messages unreact': '--emoji 👍',
  'tickets bulk': '--ids "$TICKET_ID" --action \'{"type":"priority","priority":"high"}\'',
  'conversations bulk': '--ids "$CONVERSATION_ID" --action \'{"type":"close"}\'',
  'posts merge-preview': '--into "$CANONICAL_POST_ID"',
  'posts set-subscription': '--level status_only',
  'posts set-voter-subscription': '--principal-id "$PRINCIPAL_ID" --level none',
  'suggestions list': '--status pending --all',
  'billing keep-board': '--board "$BOARD_ID" --revision "$REVISION"',
  'billing keep-seats': '--members "$PRINCIPAL_IDS" --revision "$REVISION"',
  'billing keep-components': '--components "$COMPONENT_IDS" --revision "$REVISION"',
  'billing keep-domains': '--domains "$SENDING_DOMAIN_IDS" --revision "$REVISION"',
  'workspace keep-board': '--board "$BOARD_ID" --revision "$REVISION"',
  'workspace keep-seats': '--members "$PRINCIPAL_IDS" --revision "$REVISION"',
  'workspace keep-components': '--components "$COMPONENT_IDS" --revision "$REVISION"',
  'workspace keep-domains': '--domains "$SENDING_DOMAIN_IDS" --revision "$REVISION"',
  'boards create': '--name "Product ideas" --slug product-ideas',
  'posts create': '--board "$BOARD_ID" --title "Keyboard navigation" --file feedback.md',
  'posts update': '--status "$POST_STATUS_ID" --notify false',
  'keys create': '--name "Feedback bot" --role-id "$ROLE_ID" --scopes read:feedback',
  'keys rename': '--name "Product bot"',
  'keys role': '--role-id "$ROLE_ID"',
  'invitations create': '--email teammate@example.test --role member',
  'roles create': '--name "Feedback lead" --permissions post.view_private,post.set_status',
  'roles update': '--description "Feedback triage team"',
  'roles delete': '',
  'teams create': '--name "Support" --assignment-method manual',
  'teams update': '--name "Customer support"',
  'teams set-members': '--members "$PRINCIPAL_IDS"',
  'members update': '--role member --role-id "$ROLE_ID"',
  'maintenance create':
    '--title "Database work" --monitors "$MONITOR_ID" --duration-minutes 30 --starts-on 2030-05-20 --start-time 12:00 --post-on-status-page false',
  'posts move': '--board "$BOARD_ID"',
  'posts eta': '--eta 2030-06',
  'posts comments-lock': '--locked true',
  'comments react': '--action add --emoji "👍"',
  'roadmaps reorder': '--roadmaps "$ROADMAP_IDS"',
  'posts merge': '--into "$CANONICAL_POST_ID"',
  'posts vote-for': '--voter "$PRINCIPAL_ID"',
  'posts unvote-for': '--voter "$PRINCIPAL_ID"',
  'posts bulk-status': '--posts "$POST_IDS" --status "$POST_STATUS_ID" --notify false',
  'comments create': '--content "Follow up with support" --is-private true',
  'articles create':
    '--title "Getting started" --category "$CATEGORY_ID" --author "$PRINCIPAL_ID" --file guide.md',
  'articles update': '--file guide.md',
  'articles rate': '--helpful true',
  'categories create': '--name "Tutorials" --is-public false',
  'changelog create': '--title "Keyboard shortcuts" --file notes.md',
  'users identify': '--email reader@example.test --name "A Reader"',
  'users update': '--name "A Reader"',
  'tickets create': '--title "Unable to export" --requester "$PRINCIPAL_ID"',
  'tickets status': '--status "$TICKET_STATUS_ID"',
  'tickets assign': '--to "$PRINCIPAL_ID"',
  'conversations assign': '--to "$PRINCIPAL_ID"',
  'conversations status': '--status closed',
  'conversations add-tag': '--tag "$CONVERSATION_TAG_ID"',
  'conversations remove-tag': '--tag "$CONVERSATION_TAG_ID"',
  'incidents update': '--status monitoring --body "The service has recovered." --notify false',
  'files upload': '--file attachment.pdf',
  'documents create': '--file handbook.pdf --title Handbook',
  'documents replace': '--file handbook.pdf',
  'webhooks create': '--data @webhook.json',
  'tags create': '--name "Accessibility" --color "#64748b"',
  'roadmaps create': '--name "Next releases" --slug next',
  'snippets create': '--title "Refund process" --file refunds.md',
  'email switch': '--on false',
  'email set-footer': '--file footer.txt',
  'segments add-members': '--members "$PRINCIPAL_IDS"',
  'segments remove-members': '--members "$PRINCIPAL_IDS"',
}
function example(ep: Endpoint) {
  const command = ep.command!
  const tail =
    examples[command] ??
    (command.endsWith(' reply')
      ? '--file reply.md'
      : command.endsWith(' note')
        ? '--file note.md'
        : ep.body
          ? '--data @' + command.replace(' ', '-') + '.json'
          : inputs(ep)
              .filter((i) => i.required)
              .map((i) => '--' + i.flag + ' ' + idExample(i.name))
              .join(' '))
  return [
    'quackback',
    command,
    ...pathNames(ep).map((n) =>
      n === 'locale'
        ? 'fr'
        : n === 'slug'
          ? 'beta'
          : n === 'purposeId'
            ? 'feedback.new_comment'
            : idExample(n)
    ),
    tail,
    ep.effect === 'read' ? '--json' : '--dry-run',
  ]
    .filter(Boolean)
    .join(' ')
}
function detail(ep: Endpoint) {
  const command = ep.dedicated ?? ep.via ?? ep.command ?? 'api ' + ep.method.toLowerCase()
  const human = [
    ep.key + ' · ' + command,
    ep.summary,
    ep.description ? labelled('', ep.description) : '',
    'Effect      ' + ep.effect,
    ...(ep.scope ? ['Scope       ' + ep.scope] : []),
    ...(ep.permission ? ['Permission  ' + ep.permission] : []),
    ...(ep.dedicated ? ['Use quackback ' + command + ' for this reviewed workflow.'] : []),
    ...(ep.alias ? ['Prefer      ' + ep.alias] : []),
    ...pathNames(ep).map((name) =>
      labelled(
        'Path',
        name + ' · ' + (ep.parameters.find((p) => p.name === name)?.description ?? 'required'),
        12
      )
    ),
    ...inputs(ep).map((i) =>
      labelled(i.source + ' ' + i.name, longFlag(i) + '  ' + describeInput(i, ep), 30)
    ),
    ep.binary ? 'Body        Raw bytes from --file' : '',
    ep.fields.length ? labelled('Fields', ep.fields.join(', '), 12) : '',
    ep.command ? example(ep) : '',
    'Use --json for the full input schema.',
  ]
    .filter(Boolean)
    .join('\n')
  // Keep the server schema intact. The CLI requires an explicit choice even
  // when the server has a default for older clients.
  const cliBodyRules = postStatusChange(ep)
    ? {
        dependentRequired: {
          statusId: ['notifySubscribers'],
          notifySubscribers: ['statusId'],
          comment: ['statusId'],
        },
      }
    : undefined
  return { data: { ...ep, command, acceptsDirectCall: !ep.dedicated, cliBodyRules }, human }
}
function list(opts: Options): Result {
  const method = opts.method?.toUpperCase()
  if (method !== undefined && !methods.includes(method as Method))
    usage('Choose GET, POST, PATCH, PUT or DELETE.')
  const words = opts.search?.toLowerCase().split(/\s+/) ?? []
  const results = [...catalog.values()]
    .filter((ep) => !method || ep.method === method)
    .map((ep) => ({
      method: ep.method,
      path: ep.template,
      command: ep.command ?? ep.via ?? ep.dedicated ?? 'api ' + ep.method.toLowerCase(),
      description: ep.summary,
      scope: ep.scope,
      permission: ep.permission,
      effect: ep.effect,
      dedicated: !!ep.dedicated,
      alias: ep.alias ?? null,
    }))
    .filter((item) =>
      words.every((word) => Object.values(item).join(' ').toLowerCase().includes(word))
    )
  return {
    data: results,
    meta: { offline: true, count: results.length },
    get human() {
      return results.length
        ? results
            .map((r) =>
              [
                r.method.padEnd(7) + ' ' + r.path,
                '        ' +
                  r.command +
                  (r.dedicated ? ' · dedicated workflow' : '') +
                  (r.scope ? ' · ' + r.scope : ''),
              ].join('\n')
            )
            .join('\n')
        : 'No matching operations.'
    },
  }
}
function apiCommands(): Spec[] {
  return [
    {
      path: 'api list',
      effect: 'offline',
      description: 'Find supported REST methods, paths, commands and access requirements offline',
      options: [searchOption, ['--method <verb>', 'Filter by HTTP method']],
      example: 'quackback api list --search tickets',
      run: (_, opts) => list(opts),
    },
    {
      path: 'api describe',
      args: '<method> <path>',
      effect: 'offline',
      description: 'Inspect an endpoint and its input schema without contacting a workspace',
      example: 'quackback api describe POST /posts',
      run: ([method, path]) =>
        detail(findEndpoint(method!.toUpperCase() as Method, path!, true).ep),
    },
    ...methods.map((method): Spec => {
      const read = method === 'GET'
      const options: Flags = read
        ? [query, ...all, ...filters, dry]
        : [
            data,
            query,
            ['--file <path>', 'Raw upload or UTF-8 text for supported requests'],
            ...writes,
          ]
      if (method === 'POST') options.push(retryKey)
      options.push(secret)
      const samples = {
        GET: '/roadmaps',
        POST: '/boards --data @board.json --dry-run',
        PUT: '/ai/documents/"$DOCUMENT_ID"/file --file handbook.pdf --dry-run',
        PATCH: '/posts/"$POST_ID" --data @edit.json --dry-run',
        DELETE: '/tags/"$TAG_ID" --dry-run',
      }
      return {
        path: 'api ' + method.toLowerCase(),
        args: '<path>',
        effect: read ? 'read' : 'write',
        description:
          method + ' a supported workspace path. Use api describe for fields and permissions',
        keywords: 'rest http request endpoint schema',
        options,
        stdin: read ? 'JSON with --query -' : stdin,
        example: 'quackback api ' + method.toLowerCase() + ' ' + samples[method],
        run: ([value], opts) => {
          const { ep, path } = findEndpoint(method, value!)
          return call(ep, path, opts, false)
        },
      }
    }),
  ]
}

// Discovery only. The live catalog determines availability for each workspace.
const providers =
  'slack discord linear jira github intercom teams zendesk hubspot asana clickup shortcut zapier azure-devops notion trello gitlab stripe monday freshdesk salesforce n8n make segment ntfy'

// Task vocabulary that is absent from the generated API summaries.
const taskKeywords: Partial<Record<Operation, string>> = {
  'GET /ai/agent': 'assistant',
  'GET /inbox': 'support unread tickets conversations',
  'GET /integrations': 'connections disconnect ' + providers,
  'GET /integrations/catalog': 'connect ' + providers,
  'GET /suggestions': 'find duplicate feedback',
  'GET /ticket-statuses': 'ticket-statuses list',
  'GET /users': 'find search customer email name',
  'GET /workflows/{workflowId}/preview/{conversationId}': 'test',
  'PATCH /ai/agent': 'configure',
  'PATCH /changelog/{entryId}': 'publish draft release',
  'PATCH /help-center/articles/{articleId}': 'edit docs',
  'PATCH /posts/{postId}': 'edit feedback',
  'POST /conversations/{conversationId}/note': 'private',
  'POST /conversations/{conversationId}/tags': 'label add-label',
  'DELETE /inbox-views/{inboxViewId}/pin': 'remove pin',
  'DELETE /messages/{messageId}/saved': 'remove saved',
  'DELETE /posts/{postId}/vote/proxy': 'remove vote',
  'DELETE /principals/{principalId}': 'teammate',
  'DELETE /users/{principalId}': 'customer',
  'DELETE /users/{principalId}/company': 'remove',
  'DELETE /users/{principalId}/tags/{userTagId}': 'remove tag',
  'DELETE /macros/{macroId}': 'saved reply',
  'DELETE /integrations/{integrationId}': 'installation',
  'POST /invitations': 'add teammate',
  'POST /posts': 'add feedback feature request',
  'POST /messages/{messageId}/reaction/remove': 'remove reaction',
  'POST /posts/{postId}/unmerge': 'undo',
  'POST /posts/{postId}/unpin': 'remove pin',
  'POST /tickets': 'open',
  'POST /tickets/{ticketId}/note': 'private',
  'POST /users/identify': 'add customer',
  'POST /users/{principalId}/block': 'ban',
  'DELETE /users/{principalId}/block': 'unban',
  'PUT /workflows/{workflowId}/status': 'disable',
}

function named(ep: Endpoint): Spec {
  const options = requestFlags(ep)
  return {
    path: ep.command!,
    keywords: taskKeywords[ep.key],
    args: argsFor(ep) || undefined,
    operation: ep.key,
    description:
      ep.command === 'conversations bulk' ? ep.summary + '. ' + macroWarning : ep.summary,
    scope: ep.scope ?? undefined,
    permission: ep.permission ?? undefined,
    effect: ep.effect,
    options,
    fields: [...ep.fields],
    example: example(ep),
    ...(ep.body
      ? {
          stdin: ep.binary
            ? 'Upload with --file -'
            : subscriberImport(ep)
              ? 'CSV with --file - --consent, or private JSON with --data -'
              : textField(ep)
                ? 'JSON with --data - or text with --file -'
                : 'JSON with --data -',
        }
      : {}),
    async run(args, opts) {
      const transcript = ep.template.endsWith('/transcript')
      if (transcript && !opts.out && !opts.dryRun)
        usage('Choose a new private file with --out transcript.md.')
      const result = await call(ep, formatPath(ep, args), opts)
      if (!transcript || opts.dryRun || result.error) return result
      if (
        !object(result.data) ||
        typeof result.data.content !== 'string' ||
        typeof result.data.count !== 'number'
      )
        throw protocolError()
      await writeNew(opts.out!, result.data.content)
      return {
        data: { file: opts.out, count: result.data.count },
        meta: result.meta,
        human:
          'Saved ' + result.data.count + ' messages to ' + opts.out + '. Keep the file private.',
      }
    },
  }
}

function shortcut(
  name: string,
  description: string,
  key: Operation,
  fields: () => RecordData,
  extra: Flags = []
): Spec {
  const ep = catalog.get(key)!
  return {
    ...named(ep),
    path: name,
    keywords: undefined,
    description,
    options: [...extra, ...writes],
    stdin: undefined,
    example: [
      'quackback',
      name,
      ...pathNames(ep).map(idExample),
      ...extra.map(([flag]) => flag.split(' ')[0] + ' @value'),
      '--dry-run',
    ].join(' '),
    run: (args, opts) => call(ep, formatPath(ep, args), opts, true, fields()),
  }
}

function ticketStatus(kind: 'resolve' | 'reopen'): Spec {
  const ep = catalog.get('POST /tickets/{ticketId}/status')!
  const category = kind === 'resolve' ? 'closed' : 'open'
  return {
    ...named(ep),
    path: 'tickets ' + kind,
    keywords: kind === 'resolve' ? 'close' : undefined,
    description:
      kind === 'resolve'
        ? 'Resolve a ticket using the workspace’s resolved status'
        : 'Reopen a ticket using the workspace’s default open status',
    scope: 'read:chat + write:chat',
    permission: 'ticket.view + ticket.set_status',
    options: writes,
    stdin: undefined,
    example: 'quackback tickets ' + kind + ' "$TICKET_ID" --dry-run',
    run: async (args, opts) => {
      const path = formatPath(ep, args)
      if (opts.dryRun) {
        if (opts.yes) usage('Choose --dry-run or --yes.')
        const data = {
          method: 'POST',
          path: '/api/v1' + path,
          ...(await previewTarget(ep, path, opts)),
          resolveFrom: '/api/v1/ticket-statuses',
          category,
          selector: kind === 'resolve' ? { slug: 'resolved' } : { isDefault: true },
        }
        return {
          data,
          human: JSON.stringify(data, null, 2) + '\n' + previewNotice,
          meta: { offline: true, sent: false, notice: previewNotice },
        }
      }
      const verified = await target(opts)
      const { data } = await verified.client.request('/ticket-statuses')
      if (!Array.isArray(data) || !data.every((s) => object(s) && isId(s.id, 'ticket_status')))
        throw protocolError()
      const matches = data.filter(
        (s) =>
          s.category === category &&
          (kind === 'resolve' ? s.slug === 'resolved' : s.isDefault === true)
      )
      if (matches.length !== 1)
        throw new Problem(
          'status_unavailable',
          'Could not identify a single ' +
            (kind === 'resolve' ? 'closed status with slug resolved' : 'default open status') +
            `. Run quackback tickets statuses${verified.client.profileFlag} to choose a status. Set TICKET_ID and STATUS_ID to the ticket and status IDs. Run quackback tickets status "$TICKET_ID" --status "$STATUS_ID"${verified.client.profileFlag} to change the status.`
        )
      const chosen = matches[0]
      if (
        typeof chosen.name !== 'string' ||
        !chosen.name.trim() ||
        data.filter((s) => s.id === chosen.id).length !== 1
      )
        throw protocolError()
      verified.client.confirmation = [
        verified.client.confirmation,
        'Ticket status  ' + sanitize(chosen.name),
      ]
        .filter(Boolean)
        .join('\n')
      return call(ep, path, opts, true, { statusId: chosen.id }, verified)
    },
  }
}

function accessCheck(): Spec {
  return {
    path: 'access check',
    args: '<permission>',
    effect: 'read',
    description:
      'Check a permission for the current role and key, before record-specific and plan restrictions',
    example: 'quackback access check billing.manage',
    keywords: 'rbac permissions role key grant scope can i do',
    async run([permission], opts) {
      if (!permission || !/^[a-z_]+(?:\.[a-z_]+)+$/.test(permission))
        usage(
          (flag) =>
            'Specify a permission such as billing.manage. Run quackback access permissions' +
            flag +
            ' to list permissions.'
        )
      const ep = catalog.get('GET /me/permissions')!
      const client = await connectForRead(opts)
      const result = await client.request(ep.template)
      if (
        !Array.isArray(result.data) ||
        !result.data.every((item) => object(item) && typeof item.permission === 'string')
      )
        throw protocolError()
      const row = result.data.find((item) => item.permission === permission)
      if (!row)
        usage(
          `Unknown permission. Run quackback access permissions${client.profileFlag} to see supported names.`
        )
      if (
        typeof row.allowed !== 'boolean' ||
        typeof row.scope !== 'string' ||
        !/^(read|write):[a-z_]+$/.test(row.scope)
      )
        throw protocolError()
      const note = 'Individual records, plan restrictions and feature switches still apply.'
      const missing = [
        row.permissionHeld === false
          ? 'The current role and permissions granted at key creation must both include ' +
            permission +
            '. If an upgrade introduced this permission, review it before issuing a new key.'
          : '',
        row.scopeHeld === false ? 'Choose a key with ' + row.scope + '.' : '',
      ]
        .filter(Boolean)
        .join(' ')
      const human =
        (row.allowed ? 'Allowed' : 'Denied') + '  ' + permission + ' · ' + row.scope + '\n' + note
      return {
        data: row,
        meta: { ...result.meta, ...client.destination, operation: ep.key, note },
        human,
        ...(row.allowed
          ? {}
          : {
              exit: 3,
              error: {
                code: 'access_denied',
                message: 'The role and key together do not grant ' + permission + '.',
                hint:
                  missing ||
                  `Ask a workspace administrator to check the ${permission} permission and the ${row.scope} scope for this key.`,
              },
            }),
      }
    },
  }
}
export function operationCommands(): Spec[] {
  const commands = [...catalog.values()].filter((ep) => ep.command).map(named)
  const resolve = shortcut(
    'incidents resolve',
    'Publish a final incident update',
    'POST /status/incidents/{incidentId}/updates',
    () => ({ status: 'resolved' }),
    [
      ['--body <text>', 'Final update message'],
      ['--file <path>', 'Read the final update from a file'],
      ['--notify <true|false>', 'Notify subscribers'],
    ]
  )
  resolve.example =
    'quackback incidents resolve "$INCIDENT_ID" --body "Service restored" --notify false --dry-run'
  resolve.stdin = 'Text with --file -'
  return [
    ...commands,
    accessCheck(),
    shortcut(
      'conversations close',
      'Close an inbox conversation',
      'POST /conversations/{conversationId}/status',
      () => ({ status: 'closed' })
    ),
    shortcut(
      'conversations reopen',
      'Reopen an inbox conversation',
      'POST /conversations/{conversationId}/status',
      () => ({ status: 'open' })
    ),
    shortcut(
      'articles publish',
      'Publish a draft article',
      'PATCH /help-center/articles/{articleId}',
      () => ({ publishedAt: new Date().toISOString() })
    ),
    shortcut(
      'articles unpublish',
      'Return an article to draft',
      'PATCH /help-center/articles/{articleId}',
      () => ({ publishedAt: null })
    ),
    shortcut(
      'changelog unpublish',
      'Return an announcement to draft',
      'PATCH /changelog/{entryId}',
      () => ({ publishedAt: null })
    ),
    resolve,
    ticketStatus('resolve'),
    ticketStatus('reopen'),
    ...apiCommands(),
  ]
}
