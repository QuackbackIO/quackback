/**
 * MCP Tools for Quackback
 *
 * Tools calling domain services directly (no HTTP self-loop), grouped by
 * resource module. Each tool declares its authorization contract — `{ scope,
 * teamOnly, feature, permissions }` — on `registerTool` (see ./helpers); the
 * two cross-entity lookup tools (search, get_details) gate scope per-branch.
 * Every tool also declares which result fields hold text from outside the
 * team in ../untrusted (UNTRUSTED_TOOL_FIELDS); registration fails typecheck
 * and the coverage test without it.
 *
 * - search.ts        search, get_details
 * - posts.ts         triage_post, set_posts_status, vote_post, proxy_vote,
 *                    create_post, merge_post, unmerge_post, delete_post,
 *                    restore_post, get_post_activity, list_post_subscribers,
 *                    subscribe_post
 * - comments.ts      add_comment, update_comment, delete_comment,
 *                    react_to_comment
 * - changelog.ts     create_changelog, update_changelog, delete_changelog
 * - suggestions.ts   accept_suggestion, dismiss_suggestion, restore_suggestion
 * - help-center.ts   create_article, update_article, delete_article,
 *                    manage_category
 * - help-center-translations.ts translate_article
 * - changelog-translations.ts translate_changelog
 * - conversations.ts list_conversations, get_conversation,
 *                    reply_to_conversation, suggest_post, share_post,
 *                    set_conversation_status
 * - people.ts        set_person_language
 * - tickets.ts       list_tickets, get_ticket, create_ticket,
 *                    update_ticket, reply_to_ticket, add_ticket_note,
 *                    link_ticket, unlink_ticket, set_ticket_due_date,
 *                    list_ticket_watchers, watch_ticket,
 *                    unwatch_ticket, add_ticket_watcher,
 *                    remove_ticket_watcher, list_ticket_participants,
 *                    add_ticket_participant, remove_ticket_participant
 * - files.ts         upload_file
 * - widget.ts        widget_install_status
 * - settings.ts      get_settings, update_settings, get_email_switches,
 *                    set_email_switch, get_email_footer,
 *                    set_email_footer
 * - ai-knowledge.ts  list_knowledge_documents, get_knowledge_document,
 *                    upload_knowledge_document, update_knowledge_document,
 *                    delete_knowledge_document, list_knowledge_snippets,
 *                    get_knowledge_snippet, create_knowledge_snippet,
 *                    update_knowledge_snippet, delete_knowledge_snippet
 * - status.ts        list_monitors, get_monitor, list_status_incidents,
 *                    post_status_incident, snooze_status_incident,
 *                    dismiss_status_incident, add_status_incident_update,
 *                    create_maintenance_window
 * - navigation.ts    navigate_workspace
 */

import type { McpServer } from '@modelcontextprotocol/server'
import type { McpAuthContext } from '../types'
import { registerSearchTools } from './search'
import { registerPostTools } from './posts'
import { registerCommentTools } from './comments'
import { registerChangelogTools } from './changelog'
import { registerSuggestionTools } from './suggestions'
import { registerHelpCenterTools } from './help-center'
import { registerHelpCenterTranslationTools } from './help-center-translations'
import { registerChangelogTranslationTools } from './changelog-translations'
import { registerConversationTools } from './conversations'
import { registerPeopleTools } from './people'
import { registerTicketTools } from './tickets'
import { registerFileTools } from './files'
import { registerWidgetTools } from './widget'
import { registerSettingsTools } from './settings'
import { registerAiKnowledgeTools } from './ai-knowledge'
import { registerNavigationTools } from './navigation'
import { registerStatusTools } from './status'

export function registerTools(server: McpServer, auth: McpAuthContext) {
  registerSearchTools(server, auth)
  registerPostTools(server, auth)
  registerCommentTools(server, auth)
  registerChangelogTools(server, auth)
  registerSuggestionTools(server, auth)
  registerHelpCenterTools(server, auth)
  registerHelpCenterTranslationTools(server, auth)
  registerChangelogTranslationTools(server, auth)
  registerConversationTools(server, auth)
  registerPeopleTools(server, auth)
  registerTicketTools(server, auth)
  registerFileTools(server, auth)
  registerWidgetTools(server, auth)
  registerSettingsTools(server, auth)
  registerAiKnowledgeTools(server, auth)
  registerStatusTools(server, auth)
  registerNavigationTools(server, auth)
}
