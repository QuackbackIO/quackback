/**
 * Map an MCP JSON-RPC request to the capability scope the current operation
 * needs. Used by the OAuth 403 interceptor so clients can step up; API keys
 * never consult this — they keep HTTP 200 + `isError`.
 */
import { getTypeIdPrefix } from '@quackback/ids'
import { hasApiScope } from '@/lib/shared/api-key-scopes'
import type { McpScope } from './types'

export const TOOL_SCOPES: Readonly<Record<string, McpScope>> = {
  triage_post: 'write:feedback',
  set_posts_status: 'write:feedback',
  vote_post: 'write:feedback',
  proxy_vote: 'write:feedback',
  create_post: 'write:feedback',
  merge_post: 'write:feedback',
  unmerge_post: 'write:feedback',
  delete_post: 'write:feedback',
  restore_post: 'write:feedback',
  get_post_activity: 'read:feedback',
  list_post_subscribers: 'read:feedback',
  subscribe_post: 'write:feedback',
  add_comment: 'write:feedback',
  update_comment: 'write:feedback',
  delete_comment: 'write:feedback',
  react_to_comment: 'write:feedback',
  create_changelog: 'write:changelog',
  update_changelog: 'write:changelog',
  delete_changelog: 'write:changelog',
  accept_suggestion: 'write:feedback',
  dismiss_suggestion: 'write:feedback',
  restore_suggestion: 'write:feedback',
  create_article: 'write:article',
  update_article: 'write:article',
  delete_article: 'write:article',
  manage_category: 'write:article',
  translate_article: 'write:article',
  translate_changelog: 'write:changelog',
  list_conversations: 'read:chat',
  get_conversation: 'read:chat',
  reply_to_conversation: 'write:chat',
  suggest_post: 'write:chat',
  share_post: 'write:chat',
  set_conversation_status: 'write:chat',
  set_person_language: 'write:feedback',
  list_tickets: 'read:chat',
  get_ticket: 'read:chat',
  create_ticket: 'write:chat',
  update_ticket: 'write:chat',
  reply_to_ticket: 'write:chat',
  add_ticket_note: 'write:chat',
  link_ticket: 'write:chat',
  unlink_ticket: 'write:chat',
  set_ticket_due_date: 'write:chat',
  list_ticket_watchers: 'read:chat',
  watch_ticket: 'write:chat',
  unwatch_ticket: 'write:chat',
  add_ticket_watcher: 'write:chat',
  remove_ticket_watcher: 'write:chat',
  list_ticket_participants: 'read:chat',
  add_ticket_participant: 'write:chat',
  remove_ticket_participant: 'write:chat',
  upload_file: 'write:chat',
  widget_install_status: 'read:feedback',
  get_settings: 'read:settings',
  update_settings: 'write:settings',
  get_email_switches: 'read:settings',
  set_email_switch: 'write:settings',
  get_email_footer: 'read:settings',
  set_email_footer: 'write:settings',
  list_knowledge_documents: 'read:feedback',
  get_knowledge_document: 'read:feedback',
  upload_knowledge_document: 'write:feedback',
  update_knowledge_document: 'write:feedback',
  delete_knowledge_document: 'write:feedback',
  list_knowledge_snippets: 'read:feedback',
  get_knowledge_snippet: 'read:feedback',
  create_knowledge_snippet: 'write:feedback',
  update_knowledge_snippet: 'write:feedback',
  delete_knowledge_snippet: 'write:feedback',
  list_monitors: 'read:feedback',
  get_monitor: 'read:feedback',
  list_status_incidents: 'read:feedback',
  post_status_incident: 'write:feedback',
  snooze_status_incident: 'write:feedback',
  dismiss_status_incident: 'write:feedback',
  add_status_incident_update: 'write:feedback',
  create_maintenance_window: 'write:feedback',
}

/**
 * Tools that any one of several scopes admits, because what they do serves
 * more than one area (a file can go on a reply or on a post). The tool's
 * TOOL_SCOPES entry is the one a caller holding none of them is asked for.
 */
export const ANY_OF_TOOL_SCOPES: Readonly<Record<string, readonly McpScope[]>> = {
  upload_file: ['write:chat', 'write:feedback'],
}

/** The scopes that admit a call to a fixed-scope tool: holding one is enough. */
export function acceptedToolScopes(name: string): readonly McpScope[] {
  const fixed = TOOL_SCOPES[name]
  return ANY_OF_TOOL_SCOPES[name] ?? (fixed ? [fixed] : [])
}

export const RESOURCE_SCOPES: Readonly<Record<string, McpScope>> = {
  'quackback://boards': 'read:feedback',
  'quackback://statuses': 'read:feedback',
  'quackback://tags': 'read:feedback',
  'quackback://roadmaps': 'read:feedback',
  'quackback://members': 'read:feedback',
  'quackback://help-center/categories': 'read:article',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function searchScope(args: unknown): McpScope {
  const entity = isRecord(args) ? args.entity : undefined
  return entity === 'articles' ? 'read:article' : 'read:feedback'
}

function getDetailsScope(args: unknown): McpScope {
  const id = isRecord(args) && typeof args.id === 'string' ? args.id : null
  if (!id) return 'read:feedback'
  try {
    const prefix = getTypeIdPrefix(id)
    if (prefix === 'article' || prefix === 'kb_article' || prefix === 'kb_category') {
      return 'read:article'
    }
    return 'read:feedback'
  } catch {
    return 'read:feedback'
  }
}

/** Tools that pick a scope from arguments instead of a single `scope:` on registerTool. */
export const MCP_ARGUMENT_DISPATCHED_TOOLS = [
  'search',
  'get_details',
  'navigate_workspace',
] as const

/**
 * Every scope an argument-dispatched tool can need, for the tool listing.
 * Each call needs only one of them (see requiredScopeForOne); the listing
 * names them all so a client planning its grant from the list can use every
 * branch.
 */
export const ARGUMENT_DISPATCHED_TOOL_SCOPES: Readonly<
  Record<(typeof MCP_ARGUMENT_DISPATCHED_TOOLS)[number], readonly McpScope[]>
> = {
  search: ['read:feedback', 'read:article'],
  get_details: ['read:feedback', 'read:article'],
  navigate_workspace: ['read:feedback', 'read:chat', 'read:article', 'read:settings'],
}

/**
 * The scopes a tool declares in its listing (`securitySchemes`): the scopes
 * that admit a fixed-scope tool, or every scope an argument-dispatched tool
 * can need.
 */
export function declaredToolScopes(name: string): readonly McpScope[] {
  const accepted = acceptedToolScopes(name)
  if (accepted.length > 0) return accepted
  return (ARGUMENT_DISPATCHED_TOOL_SCOPES as Record<string, readonly McpScope[]>)[name] ?? []
}

function requiredScopeForOne(body: unknown, held?: readonly string[]): McpScope | null {
  if (!isRecord(body) || typeof body.method !== 'string') return null
  const params = isRecord(body.params) ? body.params : {}

  if (body.method === 'tools/call') {
    const name = typeof params.name === 'string' ? params.name : ''
    if (name === 'search') return searchScope(params.arguments)
    if (name === 'get_details') return getDetailsScope(params.arguments)
    if (name === 'navigate_workspace') {
      const destination = isRecord(params.arguments) ? params.arguments.destination : undefined
      if (destination === 'conversations') return 'read:chat'
      if (destination === 'articles') return 'read:article'
      if (destination === 'feedback' || destination === 'boards' || destination === 'changelog')
        return 'read:feedback'
      return 'read:settings'
    }
    // A tool several scopes admit needs the one the caller holds, if any.
    const accepted = acceptedToolScopes(name)
    return accepted.find((scope) => held && hasApiScope(held, scope)) ?? accepted[0] ?? null
  }

  if (body.method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : ''
    return RESOURCE_SCOPES[uri] ?? null
  }

  return null
}

/**
 * Every capability scope this JSON-RPC body (or batch) needs. `held` is the
 * caller's scopes, which decide the one a tool several scopes admit needs.
 */
export function requiredScopesForMcpRpc(body: unknown, held?: readonly string[]): McpScope[] {
  if (Array.isArray(body)) {
    const scopes: McpScope[] = []
    for (const item of body) scopes.push(...requiredScopesForMcpRpc(item, held))
    return scopes
  }
  const one = requiredScopeForOne(body, held)
  return one ? [one] : []
}

export function requiredScopeForMcpRpc(body: unknown): McpScope | null {
  return requiredScopesForMcpRpc(body)[0] ?? null
}
