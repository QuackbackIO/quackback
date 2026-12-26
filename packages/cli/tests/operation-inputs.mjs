// Synthetic values for CLI parsing tests and the disposable HTTP workspace
// suite. Deliberately contains no credentials or data from a real workspace.
const id = (prefix) => prefix + '_01h455vb4pex5vsknk084sn02q'
const prefixes = {
  labelId: 'conversation_tag',
  trackerTicketId: 'ticket',
  ticketTypeId: 'ticket_type',
  ticketStatusId: 'ticket_status',
  macroId: 'macro',
  policyId: 'sla_policy',
  workflowId: 'workflow',
  versionId: 'workflow_version',
  companyAttributeId: 'company_attr',
  userAttributeId: 'user_attr',
  userTagId: 'user_tag',
  targetPrincipalId: 'principal',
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
  workspaceId: 'workspace',
  groupId: 'status_group',
  templateId: 'status_tmpl',
  incidentLinkId: 'status_link',
  guidanceId: 'assistant_guidance',
  skillId: 'skill',
  ruleId: 'assistant_guidance',
  websiteId: 'assistant_website',
  webPageId: 'assistant_web_source',
  connectorId: 'connector',
  integrationId: 'integration',
  addressId: 'channel_account',
  sendingDomainId: 'sending_domain',
  issueLinkId: 'ticket_external_link',
  messageId: 'conversation_msg',
  keyId: 'api_key',
  invitationId: 'invite',
  roleId: 'role',
  teamId: 'team',
  postId: 'post',
  boardId: 'board',
  principalId: 'principal',
  commentId: 'post_comment',
  companyId: 'company',
  tagId: 'post_tag',
  statusId: 'post_status',
  roadmapId: 'roadmap',
  columnId: 'roadmap_col',
  entryId: 'changelog',
  conversationId: 'conversation',
  ticketId: 'ticket',
  monitorId: 'status_component',
  componentId: 'status_component',
  serviceId: 'status_component',
  incidentId: 'status_incident',
  downtimeId: 'status_downtime',
  windowId: 'status_window',
  webhookId: 'webhook',
  categoryId: 'kb_category',
  articleId: 'article',
  suggestionId: 'post_merge_sug',
  planId: 'import_run',
  runId: 'import_run',
  receiptId: 'audit',
  documentId: 'assistant_document',
  snippetId: 'assistant_snippet',
  authorId: 'principal',
  voterPrincipalId: 'principal',
  canonicalPostId: 'post',
}
const examples = {
  key: 'region',
  revision: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  registrationId: 'oidc_example',
  expectedClaimMapping: {},
  clientSecret: 'synthetic-only',
  emails: ['reader@example.test'],
  subscribed: false,
  targetId: 'status_incident_01hbcacc000000000000000000',
  ruleIds: ['assistant_guidance_01h455vb4pex5vsknk084sn02q'],
  instruction: 'Be concise.',
  instructions: 'Be concise.',
  whenToUse: 'Shipping questions',
  notice: '3333333333333333333333333333333333333333333333333333333333333333',
  expectedRevision: 1,
  bearerToken: 'synthetic-bearer-token',
  operationId: 'f9475dfa-f2d6-48df-a995-7aadae67b0d6',
  actionId: '3d3a6449-40b2-4fa9-827e-40c5a87fc550',
  provider: 'github',
  reference: 'ORG/repo#23',
  destinationId: 'org/repo',
  channelId: 'C123',
  address: 'support@example.test',
  senderName: 'Help desk',
  forwardingTarget: 'inbox@example.test',
  reviewId: 'da71bfaa-71da-461f-93a4-d987225b2cda',
  purposeId: 'feedback.new_comment',
  locale: 'fr',
  slug: 'new',
  area: 'portal',
  name: 'Sample',
  text: 'Sample input',
  title: 'Example title',
  content: 'Markdown text',
  fileName: 'test.pdf',
  email: 'test@example.test',
  url: 'https://example.test',
  integrationType: 'github',
  externalId: '1234',
  emoji: '👍',
  eta: '2030-06',
  color: '#ff0000',
  icon: 'circle',
  position: 3,
  startsOn: '2030-10-10',
  startTime: '14:00',
  durationMinutes: 30,
  until: '2030-11-10T10:15:00Z',
  dueAt: '2030-11-10T10:15:00Z',
}
function exampleValue(name, schema, ep) {
  if (ep.template.endsWith('/bulk')) {
    if (name === 'action') return { type: 'priority', priority: 'low' }
    if (name === 'ticketIds') return [id('ticket')]
    if (name === 'conversationIds') return [id('conversation')]
  }
  if (name === 'revision' && schema.type === 'integer') return 1
  if (name === 'statusId' && ep.template.startsWith('/tickets')) return id('ticket_status')
  if (name === 'tagId' && ep.template.startsWith('/conversations')) return id('conversation_tag')
  if (prefixes[name]) return id(prefixes[name])
  if (Object.hasOwn(examples, name)) return examples[name]
  const branch = schema.oneOf?.[0] ?? schema.anyOf?.[0]
  if (branch) return exampleValue(name, branch, ep)
  if (schema.enum?.length) return schema.enum[0]
  if (schema.const !== undefined) return schema.const
  if (schema.type === 'array') {
    if (name === 'ids' && ep.template === '/changelog/labels/order')
      return [id('changelog_category')]
    if (name === 'ids' && ep.template === '/workflows/order') return [id('workflow')]
    if (name === 'orderedIds') return [id('ticket_status')]
    if (name === 'boardIds') return [id('board')]
    if (name === 'roadmapIds') return [id('roadmap')]
    if (name === 'postIds') return [id('post')]
    if (name === 'sendingDomainIds') return [id('sending_domain')]
    if (name === 'groupIds') return [id('status_group')]
    if (name === 'monitorIds' || name === 'componentIds') return [id('status_component')]
    if (name === 'principalIds') return [id('principal')]
    return [exampleValue('item', schema.items, ep)]
  }
  if (schema.type === 'object')
    return Object.fromEntries(
      (schema.required ?? []).map((k) => [k, exampleValue(k, schema.properties[k], ep)])
    )
  if (schema.type === 'boolean') return true
  if (schema.type === 'integer' || schema.type === 'number') return schema.minimum ?? 1
  return 'example'
}
function request(ep) {
  const args = [...ep.template.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .map((n) => exampleValue(n, ep.parameters.find((p) => p.name === n)?.schema ?? {}, ep))
  let i = 0
  const path = ep.template.replace(/\{\w+\}/g, () => args[i++])
  const query = Object.fromEntries(
    ep.parameters
      .filter((p) => p.in === 'query' && p.required)
      .map((p) => [p.name, exampleValue(p.name, p.schema, ep)])
  )
  const fields = [...(ep.body?.required ?? [])]
  if (ep.method === 'PATCH' && !fields.length && ep.body?.properties)
    fields.push(Object.keys(ep.body.properties)[0])
  const body = Object.fromEntries(
    fields.map((n) => [n, exampleValue(n, ep.body.properties[n], ep)])
  )
  if (
    ep.method === 'POST' &&
    ep.template.startsWith('/status/') &&
    ep.body?.properties?.notifySubscribers
  )
    body.notifySubscribers = false
  if (ep.command === 'posts bulk-status' || (ep.command === 'posts update' && body.statusId))
    body.notifySubscribers = false
  if (ep.command === 'posts set-voter-subscription') body.level = 'none'
  if (ep.command === 'integrations connect')
    Object.assign(body, { provider: 'freshdesk', apiKey: 'synthetic-only', subdomain: 'sample' })
  if (ep.command === 'integrations set-credentials')
    body.credentials = { clientId: 'synthetic-id', clientSecret: 'synthetic-only' }
  if (ep.command === 'integrations update') body.enabled = false
  if (ep.command === 'workflows update') body.name = 'Mail triage'
  if (['workflows update', 'workflows status', 'workflows restore'].includes(ep.command))
    body.revision = { updatedAt: '2026-01-01T00:00:00.000Z', status: 'draft' }
  if (ep.command === 'email clear-forwarding') body.address = 'support@example.test'
  if (ep.command === 'agent update') body.tone = 'balanced'
  if (ep.command === 'copilot update') body.qa = false
  if (ep.command === 'identity mapping') body.operations = [{ op: 'resetSources' }]
  if (ep.template.endsWith('/assign') && ep.method === 'POST')
    body.assigneePrincipalId = id('principal')
  if (ep.key === 'POST /users/{principalId}/tags') body.name = 'Customer'
  if (ep.key === 'POST /sla-policies') body.firstResponseTargetSecs = 120
  if (ep.key === 'POST /status/maintenance-windows') body.postOnStatusPage = false
  return { args, path, query, body }
}

export { id, prefixes, examples, request }
