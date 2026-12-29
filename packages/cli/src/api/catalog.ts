import pinned from './catalog.generated.json'
import manifest from './manifest.json'
import { operation, type Operation } from './contract'
import { responseFields } from './wire.generated'
import { requireId } from './types'
import { usage } from '../result'

// Only the fixed release manifest can extend the transport. The projected
// schema supplies descriptions and local validation, never authority.
export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
export const methods: Method[] = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']
export interface Schema {
  $ref?: string
  $defs?: Record<string, Schema>
  title?: string
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  additionalProperties?: Schema | boolean
  anyOf?: Schema[]
  oneOf?: Schema[]
  const?: unknown
  enum?: unknown[]
  description?: string
  format?: string
  minItems?: number
  maxItems?: number
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  pattern?: string
  example?: unknown
}
export interface Parameter {
  name: string
  in: 'path' | 'query' | 'header'
  required?: boolean
  schema: Schema
  description?: string
}
interface Definition {
  summary: string
  description: string
  parameters: Parameter[]
  body?: Schema
  result: 'empty' | 'array' | 'object' | 'archive'
  success: number[]
  deprecated?: boolean
}
interface Policy {
  command?: string
  dedicated?: string
  via?: string
  alias?: string
  binary?: boolean
  download?: 'application/zip'
  emptyObject?: boolean
  privateInput?: boolean
  privateFields?: string[]
  effect: 'read' | 'write' | 'stage'
  scope: string | null
  permission: string | null
  pagination: 'cursor' | 'offset' | 'none'
}
export interface Endpoint extends Policy, Definition {
  key: Operation
  method: Method
  template: string
  fields: readonly string[]
}
export const catalog = new Map<Operation, Endpoint>()
for (const key of Object.keys(manifest) as Operation[]) {
  const [method, template] = key.split(' ') as [Method, string]
  const definition = pinned[key] as Definition
  const policy = manifest[key] as Policy
  catalog.set(key, { key, method, template, ...definition, ...policy, fields: responseFields[key] })
}

const prefixes: Record<string, string> = {
  keyId: 'api_key',
  invitationId: 'invite',
  roleId: 'role',
  teamId: 'team',
  labelId: 'conversation_tag',
  ticketTypeId: 'ticket_type',
  ticketStatusId: 'ticket_status',
  macroId: 'macro',
  policyId: 'sla_policy',
  workflowId: 'workflow',
  versionId: 'workflow_version',
  companyAttributeId: 'company_attr',
  userAttributeId: 'user_attr',
  userTagId: 'user_tag',
  releaseLabelId: 'changelog_category',
  exportId: 'export_run',
  identityProviderId: 'idp',
  domainId: 'domain',
  notificationId: 'notification',
  inboxViewId: 'conversation_view',
  postViewId: 'post_view',
  supportAttributeId: 'conv_attr',
  subscriptionRequestId: 'status_sub_req',
  monitorGroupId: 'status_group',
  incidentTemplateId: 'status_tmpl',
  incidentLinkId: 'status_link',
  guidanceId: 'assistant_guidance',
  skillId: 'skill',
  websiteId: 'assistant_website',
  webPageId: 'assistant_web_source',
  connectorId: 'connector',
  integrationId: 'integration',
  addressId: 'channel_account',
  sendingDomainId: 'sending_domain',
  issueLinkId: 'ticket_external_link',
  messageId: 'conversation_msg',
  articleId: 'article',
  boardId: 'board',
  categoryId: 'kb_category',
  columnId: 'roadmap_col',
  commentId: 'post_comment',
  companyId: 'company',
  componentId: 'status_component',
  conversationId: 'conversation',
  documentId: 'assistant_document',
  downtimeId: 'status_downtime',
  entryId: 'changelog',
  incidentId: 'status_incident',
  monitorId: 'status_component',
  planId: 'import_run',
  postId: 'post',
  principalId: 'principal',
  receiptId: 'audit',
  roadmapId: 'roadmap',
  runId: 'import_run',
  serviceId: 'status_component',
  snippetId: 'assistant_snippet',
  statusId: 'post_status',
  suggestionId: 'post_merge_sug',
  tagId: 'post_tag',
  ticketId: 'ticket',
  webhookId: 'webhook',
  windowId: 'status_window',
}

export function kebab(s: string) {
  return s
    .replaceAll('_', '-')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
}
export const optionName = (flag: string) =>
  flag.replace(/-([a-z])/g, (_, x: string) => x.toUpperCase())

export const pathNames = (ep: Endpoint) => [...ep.template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!)
export function isPathUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
}

function pathValue(ep: Endpoint, key: string, value: string) {
  if (value == null || value.length > 200) usage('Supply ' + kebab(key) + ' as a path argument.')
  const prefix = prefixes[key]
  if (prefix) return requireId(value, prefix, kebab(key))
  if (key === 'purposeId' && /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/.test(value)) return value
  if (key === 'locale' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(value)) return value
  if (key === 'slug' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value)) return value
  if ((key === 'reviewId' || key === 'operationId') && isPathUuid(value)) return value
  const param = ep.parameters.find((p) => p.in === 'path' && p.name === key)
  if (param?.schema.enum?.includes(value) && /^[A-Za-z0-9_-]+$/.test(value)) return value
  usage(
    'Invalid ' +
      kebab(key) +
      '. Run quackback api describe ' +
      ep.method +
      ' ' +
      ep.template +
      ' for the path requirements.'
  )
}

export function formatPath(ep: Endpoint, args: string[]) {
  const names = pathNames(ep)
  if (args.length !== names.length)
    usage('Supply exactly these path arguments in order: ' + names.map(kebab).join(', ') + '.')
  let i = 0
  const path = ep.template.replace(/\{(\w+)\}/g, (_, key: string) => pathValue(ep, key, args[i++]!))
  if (operation(ep.method, path) !== ep.key) usage('This path matches a different operation.')
  return path
}

export function findEndpoint(method: Method, value: string, allowTemplate = false) {
  const path = value.startsWith('/api/v1/') ? value.slice(7) : value
  if (allowTemplate) {
    const exact = catalog.get((method + ' ' + path) as Operation)
    if (exact) return { ep: exact, path }
  }
  let key: Operation
  try {
    key = operation(method, path)
  } catch {
    usage(
      'Choose a supported workspace path without host, query or fragment. Use quackback api list to find the method and path.'
    )
  }
  const ep = catalog.get(key)!
  const parts = path.split('/')
  const values = ep.template.split('/').flatMap((s, i) => (s.startsWith('{') ? [parts[i]!] : []))
  return { ep, path: formatPath(ep, values) }
}

// One spelling for both the argument shown in help and the flag accepted.
// The JSON form always accepts the original API field names.
const aliases: Record<string, string> = {
  trackerTicketId: 'tracker',
  fileIds: 'files',
  orderedIds: 'statuses',
  fields: 'form',
  publicStage: 'stage',
  userTagId: 'user-tag',
  targetPrincipalId: 'into',
  authorPrincipalId: 'author',
  oauthDynamicClientRegistrationEnabled: 'allow-registration',
  groupIds: 'groups',
  groupId: 'group',
  componentIds: 'components',
  templateId: 'template',
  ruleIds: 'rules',
  websiteId: 'website',
  maxPages: 'page-limit',
  expectedRevision: 'revision',
  destinationId: 'destination',
  channelId: 'channel',
  senderName: 'sender-name',
  forwardingTarget: 'target',
  inboundTrust: 'trust',
  purposeId: 'purpose',
  templateIndex: 'template-index',
  conversationIds: 'ids',
  ticketIds: 'ids',
  sendingDomainIds: 'domains',
  permissionKeys: 'permissions',
  duplicateFromRoleId: 'duplicate-from',
  reassignToRoleId: 'reassign-to',
  dryRun: 'validate-only',
  boardId: 'board',
  statusId: 'status',
  tagIds: 'tags',
  categoryId: 'category',
  tagId: 'tag',
  authorId: 'author',
  ownerPrincipalId: 'owner',
  parentId: 'parent',
  canonicalPostId: 'into',
  voterPrincipalId: 'voter',
  postIds: 'posts',
  assigneePrincipalId: 'to',
  assigneeTeamId: 'team',
  requesterPrincipalId: 'requester',
  companyId: 'company',
  ticketTypeId: 'ticket-type',
  principalIds: 'members',
  monitorIds: 'monitors',
  visibleSegmentIds: 'segments',
  linkedPostIds: 'linked-posts',
  roadmapIds: 'roadmaps',
  boardIds: 'boards',
  assignedAgentPrincipalId: 'assignee',
  visitorPrincipalId: 'visitor',
  dateFrom: 'from',
  dateTo: 'to',
  notifySubscribers: 'notify',
}
export function flag(name: string) {
  return Object.hasOwn(aliases, name) ? aliases[name]! : kebab(name)
}

export interface Input {
  name: string
  flag: string
  schema: Schema
  required: boolean
  source: 'query' | 'body'
}
export function inputs(ep: Endpoint) {
  const all: Input[] = []
  for (const p of ep.parameters) {
    if (p.in === 'query')
      all.push({
        name: p.name,
        flag: flag(p.name),
        schema: { ...p.schema, description: p.description ?? p.schema.description },
        required: !!p.required,
        source: 'query',
      })
  }
  for (const [name, schema] of Object.entries(ep.body?.properties ?? {})) {
    if (ep.privateInput || name === 'secretHeaders' || name === 'signingSecret') continue // read secrets via a private JSON file or stdin
    all.push({
      name,
      flag: flag(name),
      schema,
      required: !!ep.body?.required?.includes(name),
      source: 'body',
    })
  }
  return all
}
export function threadMessage(ep: Endpoint) {
  return (
    ep.key === 'POST /tickets/{ticketId}/reply' ||
    ep.key === 'POST /tickets/{ticketId}/note' ||
    ep.key === 'POST /conversations/{conversationId}/reply' ||
    ep.key === 'POST /conversations/{conversationId}/note'
  )
}
export function postStatusChange(ep: Endpoint) {
  return ep.key === 'PATCH /posts/{postId}' || ep.key === 'POST /posts/bulk-status'
}
export function subscriberImport(ep: Endpoint) {
  return (
    ep.key === 'POST /status/subscribers/import' || ep.key === 'POST /changelog/subscribers/import'
  )
}
export function textField(ep: Endpoint) {
  if (ep.privateInput) return undefined
  return [
    'content',
    'body',
    'instructions',
    'instruction',
    'description',
    'message',
    'footer',
  ].find((name) => ep.body?.properties?.[name]?.type === 'string')
}
export function kinds(schema: Schema): string[] {
  if (schema.anyOf || schema.oneOf)
    return [...new Set((schema.anyOf ?? schema.oneOf ?? []).flatMap(kinds))]
  return typeof schema.type === 'string' ? [schema.type] : (schema.type ?? [])
}
export function longFlag(input: Input) {
  const types = kinds(input.schema)
  if (types.includes('string') && types.includes('array')) return '--' + input.flag + ' <value>'
  const arg = input.schema.enum?.length
    ? 'value'
    : types.includes('boolean')
      ? 'true|false'
      : types.includes('integer')
        ? 'number'
        : types.includes('array') && kinds(input.schema.items ?? {}).includes('string')
          ? 'list'
          : types.includes('object') || types.includes('array')
            ? 'json'
            : input.name.endsWith('Id')
              ? 'id'
              : 'value'
  return '--' + input.flag + ' <' + arg + '>'
}
