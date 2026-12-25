/**
 * Principal re-point registry: the single source of truth for what happens to
 * a principal's activity when one principal is merged into another.
 *
 * Merge direction is strictly anonymous-to-identified, and the attribute
 * conflict rule is USER WINS: the identified principal's data is never
 * overwritten; the anonymous side only fills gaps (see the contact_email
 * step). On unique-constraint collisions the anonymous row is dropped and the
 * identified principal's row survives.
 *
 * Every table with a principal reference must appear here as a step or in
 * REPOINT_EXEMPTIONS with a reason; the schema-walking completeness test
 * (principal-repoint-completeness.test.ts) enforces that, so a new
 * principal-referencing table cannot ship without a merge decision.
 *
 * REQUIREMENT for that audit to work: a soft principal reference (a column
 * with no FK) MUST be named `principal_id` or `*_principal_id`. A soft
 * reference under any other name and without a real FK to principal.id is
 * invisible to the completeness walk — the audit's one blind spot — and
 * would silently strand rows on merge.
 *
 * The three callers are mergeAnonymousToIdentified and absorbSignupIntoAnonymous
 * in auth/merge-anonymous.ts, and the admin action mergeLeadIntoUser in
 * users/user.merge.ts. Each calls deleteAnonymousIdentity after moving activity.
 */
import { toUuid, type PrincipalId, type UserId } from '@quackback/ids'
import { forgetRequestSegmentIds } from '@/lib/server/auth/request-session'
import { lockTeamRolesForMerge } from '../roles/role-write-lock'
import { withdrawThreadVotes } from '@/lib/server/domains/posts/post.merge-ids'
import {
  slackUserLinks,
  postVotes,
  postCommentReactions,
  postComments,
  posts,
  postEditHistory,
  postCommentEditHistory,
  postActivity,
  conversations,
  conversationMessages,
  files,
  conversationParticipants,
  conversationSummaries,
  postSubscriptions,
  inAppNotifications,
  emailLog,
  pageViews,
  visitorDevices,
  userSegments,
  userTagAssignments,
  helpCenterArticleFeedback,
  channelIdentities,
  tickets,
  ticketActivity,
  ticketSubscriptions,
  ticketSummaries,
  workflowRuns,
  workflowRunEvents,
  changelogSubscriptions,
  statusSubscriptions,
  statusIncidentSubscriptions,
  principal,
  eq,
  and,
  inArray,
  ne,
  isNull,
  sql,
  type Transaction,
} from '@/lib/server/db'

/**
 * Make this the first database call in every merge transaction. Removal
 * takes the team lock exclusively before touching people, votes and chats.
 * Lock both sides in the same order for every merge, before any activity
 * moves. A new signup may only have an account at this point.
 * NO KEY UPDATE excludes changes to the person but lets foreign key
 * checks finish when a post or comment already has a writer.
 */
export async function lockMergePrincipals(
  tx: Transaction,
  keys: { principalIds: PrincipalId[] } | { userIds: UserId[] }
) {
  await lockTeamRolesForMerge(tx)
  return tx
    .select({
      id: principal.id,
      userId: principal.userId,
      type: principal.type,
      role: principal.role,
      displayName: principal.displayName,
    })
    .from(principal)
    .where(
      'principalIds' in keys
        ? inArray(principal.id, keys.principalIds)
        : inArray(principal.userId, keys.userIds)
    )
    .orderBy(principal.id)
    .for('no key update')
}

export interface RepointOptions {
  /**
   * Display names for the in-app notification title fixup ("Curious Penguin
   * commented" becomes "Jane Doe commented"). Omitted on the signup-absorb
   * path, which has no meaningful source name; the fixup is skipped.
   */
  displayNames?: { from: string; to: string }
  /** Do not copy blocked_at / blocked_by onto a teammate target. */
  skipBlockTransfer?: boolean
}

interface RepointContext extends RepointOptions {
  from: PrincipalId
  to: PrincipalId
}

export interface RepointStep {
  /** SQL table name this step migrates (matches getTableName). */
  table: string
  /** SQL column names on that table this step handles. */
  columns: string[]
  /** Why/how the rows move, including any collision semantics. */
  description: string
  run(tx: Transaction, ctx: RepointContext): Promise<void>
}

// ============================================================================
// Step factories
// ============================================================================

/**
 * Loosely-typed drizzle table handle for the factories: the column set varies
 * per table, and the factories address columns by their TS key.
 */
// oxlint-disable-next-line @typescript-eslint/no-explicit-any
type RepointTable = any

/** `principal_id` -> `principalId`: derive the drizzle TS key from the SQL name. */
function columnKey(column: string): string {
  return column.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
}

/** A step that re-points one column with a single UPDATE (no unique constraint). */
function simpleRepoint(
  table: string,
  dbTable: RepointTable,
  column: string,
  description: string
): RepointStep {
  const key = columnKey(column)
  return {
    table,
    columns: [column],
    description,
    async run(tx, { from, to }) {
      await tx
        .update(dbTable)
        .set({ [key]: to })
        .where(eq(dbTable[key], from))
    },
  }
}

/**
 * A step for a table with a unique constraint over (column, ...uniqueCols):
 * anon rows that would collide with an existing identified row are dropped
 * (the identified row wins), then the survivors are re-pointed.
 */
function collisionRepoint(
  table: string,
  dbTable: RepointTable,
  column: string,
  uniqueCols: string[],
  description: string
): RepointStep {
  const key = columnKey(column)
  return {
    table,
    columns: [column],
    description,
    async run(tx, { from, to }) {
      // Raw fragments bypass the TypeID column mapper: embed uuids, not TypeIDs.
      let match = sql`t.${sql.raw(column)} = ${toUuid(to)}`
      for (const uniqueCol of uniqueCols) {
        match = sql`${match} AND t.${sql.raw(uniqueCol)} = ${dbTable[columnKey(uniqueCol)]}`
      }
      await tx
        .delete(dbTable)
        .where(
          and(
            eq(dbTable[key], from),
            sql`EXISTS (SELECT 1 FROM ${sql.raw(table)} t WHERE ${match})`
          )
        )
      await tx
        .update(dbTable)
        .set({ [key]: to })
        .where(eq(dbTable[key], from))
    },
  }
}

/**
 * Wraps the post_votes step: the source's and target's votes in one merge
 * thread become one voter's, so the thread's stored vote_count loses one
 * before the rows are dropped or re-pointed.
 */
function withdrawCollidingVotes(step: RepointStep): RepointStep {
  return {
    ...step,
    async run(tx, ctx) {
      await withdrawThreadVotes(tx, ctx.from, { keptBy: ctx.to })
      await step.run(tx, ctx)
    },
  }
}

/**
 * A fill-if-empty attribute consolidation on the principal itself (not a
 * re-point): the source value fills the target only when the target's own
 * column is still NULL (user wins, source fills gaps). A source with no value
 * writes NULL over the target's NULL — a no-op.
 */
function fillIfEmpty(
  column: string,
  description: string,
  opts?: { skipWhen?: (ctx: RepointContext) => boolean }
): RepointStep {
  const key = columnKey(column)
  const dbTable = principal as RepointTable
  return {
    table: 'principal',
    columns: [column],
    description,
    async run(tx, ctx) {
      if (opts?.skipWhen?.(ctx)) return
      const { from, to } = ctx
      // The SET pulls the source value via a correlated subquery (a raw uuid,
      // so no TypeID mapping); the IS NULL guard makes a populated target match
      // zero rows.
      await tx
        .update(dbTable)
        .set({
          [key]: sql`(SELECT source.${sql.raw(column)} FROM principal source WHERE source.id = ${toUuid(from)})`,
        })
        .where(and(eq(dbTable.id, to), isNull(dbTable[key])))
    },
  }
}

/**
 * Ordered re-point steps. Ordering constraints:
 * - in_app_notifications must run before post_comments (it finds the anon
 *   user's comments by principal_id).
 * - Everything here runs before identity teardown; conversation tables are
 *   ON DELETE RESTRICT, so a missed re-point would abort the merge, while
 *   CASCADE tables would silently lose rows.
 */
export const REPOINT_STEPS: RepointStep[] = [
  simpleRepoint(
    'slack_user_links',
    slackUserLinks,
    'principal_id',
    'Preserve Slack identity links when a principal is absorbed; uniqueness is on Slack team and user, not principal.'
  ),
  withdrawCollidingVotes(
    collisionRepoint(
      'post_votes',
      postVotes,
      'principal_id',
      ['post_id'],
      'Votes; unique (post_id, principal_id). The identified vote wins: colliding anon votes are dropped. Where both voted in one merge thread, the stored vote_count loses the vote first.'
    )
  ),
  collisionRepoint(
    'post_comment_reactions',
    postCommentReactions,
    'principal_id',
    ['comment_id', 'emoji'],
    'Comment reactions; unique (comment_id, principal_id, emoji). Colliding anon reactions are dropped.'
  ),
  {
    table: 'in_app_notifications',
    columns: ['principal_id'],
    description:
      'Recipient re-point, plus fixups for the anon comments about to transfer: notifications the target received about them become self-notifications (deleted), and titles swap the anon display name for the real one. Must run before the post_comments step.',
    async run(tx, { from, to, displayNames }) {
      const aboutAnonComment = sql`EXISTS (SELECT 1 FROM post_comments c WHERE c.id = ${inAppNotifications.commentId} AND c.principal_id = ${toUuid(from)})`
      await tx
        .delete(inAppNotifications)
        .where(and(eq(inAppNotifications.principalId, to), aboutAnonComment))
      if (displayNames) {
        await tx
          .update(inAppNotifications)
          .set({
            title: sql`REPLACE(${inAppNotifications.title}, ${displayNames.from}, ${displayNames.to})`,
          })
          .where(aboutAnonComment)
      }
      await tx
        .update(inAppNotifications)
        .set({ principalId: to })
        .where(eq(inAppNotifications.principalId, from))
    },
  },
  simpleRepoint('post_comments', postComments, 'principal_id', 'Comment authorship.'),
  simpleRepoint('posts', posts, 'principal_id', 'Post authorship.'),
  simpleRepoint(
    'email_log',
    emailLog,
    'principal_id',
    'Who the logged email concerned. A visitor is emailable before they identify (auto-ack, cold inbound), so anonymous rows exist and the ledger has to follow the surviving identity rather than point at a torn-down one.'
  ),
  simpleRepoint(
    'post_edit_history',
    postEditHistory,
    'editor_principal_id',
    'Edit attribution. Authors can edit their own posts, so anonymous editors exist; re-pointing keeps the trail and avoids FK trouble on teardown.'
  ),
  simpleRepoint(
    'post_comment_edit_history',
    postCommentEditHistory,
    'editor_principal_id',
    'Comment edit attribution (same reasoning as post_edit_history).'
  ),
  simpleRepoint(
    'post_activity',
    postActivity,
    'principal_id',
    'Activity-feed attribution. Anon actors write entries (e.g. deleting their own comment); without a re-point the teardown nulls the actor.'
  ),
  simpleRepoint(
    'conversations',
    conversations,
    'visitor_principal_id',
    'Conversation ownership. ON DELETE RESTRICT: a missed re-point aborts the merge at teardown.'
  ),
  simpleRepoint(
    'conversation_messages',
    conversationMessages,
    'principal_id',
    'Message authorship. ON DELETE RESTRICT, same as conversations.'
  ),
  simpleRepoint(
    'files',
    files,
    'uploaded_by_id',
    'File uploader. A visitor who identifies mid-compose can still send the files they uploaded anonymously, and sent files keep their sender.'
  ),
  collisionRepoint(
    'conversation_participants',
    conversationParticipants,
    'principal_id',
    ['conversation_id'],
    'Added customers on a group thread (§4.8), and the customers a ticket was shared with (thread_access). An anonymous lead an agent added by email keeps receiving replies, and keeps the shared thread, after identifying; unique (conversation_id, principal_id), so a collision (the identified principal is already a participant) drops the anon row and the identified participation wins. ON DELETE CASCADE: a missed re-point would silently drop the row at teardown.'
  ),
  simpleRepoint(
    'conversation_summaries',
    conversationSummaries,
    'visitor_principal_id',
    'Denormalized from conversations.visitor_principal_id for Quinn past-conversation grounding (P2-A.4) scoping. ON DELETE RESTRICT, same as conversations: a missed re-point would both strand the summary under the old identity (breaking the customer-scoped retrieval it exists for) and abort the merge at teardown.'
  ),
  simpleRepoint(
    'workflow_runs',
    workflowRuns,
    'subject_principal_id',
    'The person a workflow run acted on — usually the conversation visitor, so it follows them on merge like their conversations do (ON DELETE SET NULL would otherwise strand the run).'
  ),
  simpleRepoint(
    'workflow_run_events',
    workflowRunEvents,
    'subject_principal_id',
    'Freq-cap ledger subject: re-pointing keeps a once-per-person workflow capped after the visitor identifies (else the merge nulls the history and the cap resets).'
  ),
  collisionRepoint(
    'post_subscriptions',
    postSubscriptions,
    'principal_id',
    ['post_id'],
    'Subscriptions; unique (post_id, principal_id). The identified subscription wins: colliding anon rows are dropped.'
  ),
  simpleRepoint(
    'page_views',
    pageViews,
    'principal_id',
    'Visitor analytics soft link (no FK): the lead page-view history follows the identified principal.'
  ),
  simpleRepoint(
    'visitor_devices',
    visitorDevices,
    'principal_id',
    'Durable device mapping soft link (no FK): devices follow the person.'
  ),
  {
    table: 'user_segments',
    columns: ['principal_id'],
    description:
      'Segment memberships; unique (principal_id, segment_id). Explicit rows (manual/sso/widget/api) transfer, collisions drop the anon row, and dynamic rows are deleted because the evaluator rebuilds them from the surviving principal.',
    async run(tx, { from, to }) {
      await tx
        .delete(userSegments)
        .where(
          and(
            eq(userSegments.principalId, from),
            sql`EXISTS (SELECT 1 FROM user_segments t WHERE t.principal_id = ${toUuid(to)} AND t.segment_id = ${userSegments.segmentId})`
          )
        )
      await tx
        .update(userSegments)
        .set({ principalId: to })
        .where(and(eq(userSegments.principalId, from), ne(userSegments.addedBy, 'dynamic')))
      await tx.delete(userSegments).where(eq(userSegments.principalId, from))
      forgetRequestSegmentIds()
    },
  },
  collisionRepoint(
    'user_tag_assignments',
    userTagAssignments,
    'principal_id',
    ['tag_id'],
    'User tag assignments; unique (principal_id, tag_id). A tag on the anonymous visitor follows the person on merge; when the identified user already has the tag, the colliding anon row is dropped.'
  ),
  collisionRepoint(
    'kb_article_feedback',
    helpCenterArticleFeedback,
    'principal_id',
    ['article_id'],
    'Help-center article feedback; unique (article_id, principal_id). The identified vote wins: colliding anon rows are dropped.'
  ),
  collisionRepoint(
    'channel_identities',
    channelIdentities,
    'principal_id',
    ['channel', 'external_id'],
    'Per-channel identities (email, ...); unique (channel, external_id). An address maps to one principal, so the identified owner wins: a colliding anon identity is dropped, the rest follow the person.'
  ),
  simpleRepoint(
    'tickets',
    tickets,
    'requester_principal_id',
    'Ticket requester. A ticket filed while anonymous (portal/Messenger) follows the person on merge. Unlike conversations.visitor_principal_id (ON DELETE RESTRICT), this FK is ON DELETE SET NULL, so this re-point step (not the constraint) is what keeps the ticket attributed when the anonymous principal is torn down.'
  ),
  simpleRepoint(
    'ticket_summaries',
    ticketSummaries,
    'requester_principal_id',
    'Denormalized tickets.requester_principal_id on the resolution-grounding snapshot: follows the person for the same reason the ticket itself does.'
  ),
  collisionRepoint(
    'ticket_subscriptions',
    ticketSubscriptions,
    'principal_id',
    ['ticket_id'],
    'Ticket watchers; unique (ticket_id, principal_id). An anonymous requester keeps watching after identifying; the identified subscription wins on collision, mirroring post_subscriptions.'
  ),
  simpleRepoint(
    'ticket_activity',
    ticketActivity,
    'principal_id',
    'Ticket activity-log attribution (mirrors post_activity). Anon actors write entries — a requester reply reopening their own ticket records them as the actor — so without a re-point the teardown nulls the actor.'
  ),
  fillIfEmpty(
    'contact_email',
    'Attribute consolidation, not a re-point: contact_email fills the target only when the target has none (user wins, lead fills gaps).'
  ),
  fillIfEmpty(
    'company_id',
    'Attribute consolidation, not a re-point: company_id fills the target only when the target has none (user wins, source fills gaps), mirroring contact_email.'
  ),
  // A block follows the person: if a blocked anonymous visitor identifies, the
  // block must transfer so they cannot escape it by signing in. Fill-if-empty
  // (user wins) — an already-blocked target keeps its own record; an unblocked
  // target inherits the source's. `blocked_at` and `blocked_by` move together so
  // the "who blocked them" trail survives. Both live on the `principal` table,
  // which the completeness walk skips, so they are steps (like contact_email /
  // company_id), never REPOINT_EXEMPTIONS entries.
  fillIfEmpty(
    'blocked_at',
    'Attribute consolidation, not a re-point: a blocked source blocks the target when the target is not already blocked (user wins). Stops a merged visitor from shedding a block by identifying. Skipped when the target is a teammate (team members cannot be blocked).',
    { skipWhen: (ctx) => ctx.skipBlockTransfer === true }
  ),
  fillIfEmpty(
    'blocked_by_principal_id',
    'Attribute consolidation, not a re-point: the blocking team actor moves with blocked_at so the audit trail survives the merge (only filled when the target was not itself blocked). Skipped when the target is a teammate.',
    { skipWhen: (ctx) => ctx.skipBlockTransfer === true }
  ),
  collisionRepoint(
    'changelog_subscriptions',
    changelogSubscriptions,
    'principal_id',
    [],
    'Changelog subscriber state; unique on principal_id alone. An anon visitor auto-subscribed via contact capture should not lose that on merge, so it transfers to the target — but only when the target has no row of its own (the identified subscription/unsubscribe state wins).'
  ),
  collisionRepoint(
    'status_subscriptions',
    statusSubscriptions,
    'principal_id',
    [],
    'Status page subscriber state; unique on principal_id alone, same shape as changelog_subscriptions. A contact who subscribed by confirming an email address is an anonymous principal, so this row can be the merge source. Transfers to the target, but only when the target has no row of its own (the identified subscription/unsubscribe state wins).'
  ),
  collisionRepoint(
    'status_incident_subscriptions',
    statusIncidentSubscriptions,
    'principal_id',
    ['incident_id'],
    'Follows of one incident ("Get updates for this incident"); unique on (principal_id, incident_id). A contact who followed by email is an anonymous principal, so it can be the merge source. Each follow transfers to the target unless the target already follows the same incident (its own row wins).'
  ),
]

/**
 * Tables/columns that reference principals but deliberately have no re-point
 * step. Keyed `table.column`; the completeness test fails on any reference
 * that is neither here nor covered by a step, and on stale entries.
 *
 * The recurring rationale: merge direction is strictly anonymous-to-identified,
 * so columns only team, agent, or service principals can occupy never hold the
 * merge source.
 */
export const REPOINT_EXEMPTIONS: Record<string, string> = {
  'workspace_assistant_threads.owner_principal_id':
    'Private Copilot threads belong to authenticated team users with copilot.use; anonymous visitor merges cannot own them.',
  'integration_sync_actions.principal_id':
    'Integration recovery requires INTEGRATION_MANAGE; anonymous principals cannot own these immutable action receipts.',
  'onboarding_emails.principal_id':
    'Setup emails go only to teammates; an anonymous merge source never received one.',
  // Team/agent actor columns (anonymous principals can never occupy them)
  'tickets.assignee_principal_id':
    'ticket assignees are team members; the merge source is anonymous',
  'ticket_conversations.linked_by_principal_id':
    'the actor who links a conversation to a ticket is a team member',
  'ticket_links.linked_by_principal_id':
    'the actor who links a tracker to a ticket is a team member',
  'posts.owner_principal_id': 'post owners are team members; the merge source is always anonymous',
  'posts.tracked_by_principal_id': 'tracking actor is a team member',
  'posts.deleted_by_principal_id': 'moderation actor is a team member',
  'posts.merged_by_principal_id': 'post-merge actor is a team member',
  'post_votes.added_by_principal_id': 'proxy-vote actor is a team member',
  'post_comments.deleted_by_principal_id': 'moderation actor is a team member',
  'post_notes.principal_id': 'internal staff notes; authors are team members',
  'post_mentions.principal_id': 'mention targets are team members',
  'conversations.assigned_agent_principal_id': 'agents are never anonymous',
  'conversation_participants.added_by_principal_id':
    'the actor who adds a customer to a group thread is a team member, or (ticket sharing) an identified requester sharing with a colleague; never anonymous, which is all a merge source can be. ON DELETE SET NULL, so teardown detaches attribution rather than blocking the merge',
  'team_members.principal_id': 'team members are teammates; the merge source is always anonymous',
  'teams.rr_cursor_principal_id':
    'round-robin cursor points at an online teammate, never anonymous',
  'conversation_messages.deleted_by_principal_id': 'message moderation is agent-only',
  'conversation_message_mentions.principal_id': 'conversation mentions target agents',
  'conversation_message_reactions.principal_id':
    'conversation reactions are agent-only (requireAgent)',
  'conversation_message_flags.principal_id': 'message flags are agent-only',
  'kb_articles.principal_id': 'help-center authors are team members',
  'changelog_entries.principal_id': 'changelog authors are team members',
  'status_incidents.created_by':
    'incidents/maintenance windows are authored by team members with status_page.publish; the merge source is always anonymous',
  'status_maintenance_windows.created_by':
    'maintenance windows are scheduled by team members with status_page.publish (same reasoning as status_incidents.created_by)',
  'status_incident_updates.created_by':
    'incident updates are posted by team members with status_page.publish (same reasoning as status_incidents.created_by)',
  'status_monitor_downtimes.snoozed_by':
    'a Not posted incident is snoozed by a team member with status_page.publish (same reasoning as status_incidents.created_by)',
  'status_monitor_downtimes.dismissed_by':
    'a Not posted incident is dismissed by a team member with status_page.publish (same reasoning as status_incidents.created_by)',
  'status_monitor_downtimes.posted_by':
    'a Not posted incident is posted by a team member with status_page.publish, or by no one (null) when posted unattended (same reasoning as status_incidents.created_by)',
  'status_group_drafts.snoozed_by':
    'a group draft (a Not posted shared incident) is snoozed by a team member with status_page.publish (same reasoning as status_monitor_downtimes.snoozed_by)',
  'status_incident_conversations.linked_by':
    'a conversation is linked to an incident by a team member (same reasoning as status_incidents.created_by)',
  'status_incidents.conversation_reply_by':
    'the reply to linked conversations is set by a team member with status_page.publish (same reasoning as status_incidents.created_by)',
  'status_monitor_downtimes.conversation_reply_by':
    'the reply to linked conversations is set by a team member with status_page.publish (same reasoning as status_incidents.created_by)',
  'workflow_versions.created_by':
    'workflow versions are saved by authenticated team members; anonymous principals cannot author them',
  'assistant_events.principal_id':
    'assistant event attribution is the acting teammate; customer subjects are carried by conversation or ticket instead',
  'assistant_documents.created_by_id':
    'knowledge documents are ingested by team members with ai.customer.manage or ai.teammate.manage; ON DELETE SET NULL, so teardown detaches the uploader (same reasoning as assistant_snippets.created_by_id)',
  'assistant_web_sources.created_by_id':
    'web sources are added by team members with ai.customer.manage or ai.teammate.manage; ON DELETE SET NULL, so teardown detaches the author (same reasoning as assistant_snippets.created_by_id)',
  'assistant_websites.created_by_id':
    'websites are added by team members with ai.customer.manage or ai.teammate.manage; ON DELETE SET NULL, so teardown detaches the author (same reasoning as assistant_web_sources.created_by_id)',
  'post_merge_suggestions.resolved_by_principal_id': 'suggestion resolution is a team action',
  'principal_role_assignments.principal_id':
    'role assignments are team-only; anonymous principals hold none',
  'principal_role_assignments.granted_by_principal_id': 'grant actor is a team member',
  'push_devices.principal_id': 'push devices belong to agents',
  // Service-principal identity columns
  'api_keys.principal_id': 'API keys are backed by service principals',
  'api_keys.created_by_id': 'key creator is a team member',
  'webhooks.created_by_id': 'webhook creator is a team member',
  'integrations.principal_id': 'integration identity is a service principal',
  'integrations.connected_by_principal_id': 'integration connector is a team member',
  'integration_user_mappings.principal_id':
    'a GitHub account is matched only to a teammate (the service refuses any other role); the merge source is always anonymous',
  'integration_user_mappings.created_by_principal_id':
    'matching accounts requires integration.manage, a team permission; ON DELETE SET NULL keeps the mapping when its author goes',
  'integration_platform_credentials.configured_by_principal_id':
    'credential configurator is a team member',
  'post_external_links.created_by_principal_id':
    'external links are created by team members or service integrations, never anonymous visitors',
  'ticket_external_links.created_by_principal_id':
    'external links are created by team members or service integrations, never anonymous visitors',
  // Derived state that is recreated on demand; deleting with the anon identity is intended
  'notification_preferences.principal_id':
    'derived preference state; cascades with the anon principal by design (target keeps its own)',
  'unsubscribe_tokens.principal_id':
    'derived token state; cascades with the anon principal by design',
  'presence_stream.principal_id':
    'one row per live SSE stream, not a fact about the principal row (hence text, not an FK). Re-pointing it would be incoherent: the stream is a live request still authenticated as the source principal, so its next heartbeat (20s) would simply re-insert the row under the old id. Nothing is stranded either — rows are swept by heartbeat age (PRESENCE_TTL_SECONDS), never by principal. The whole cost of skipping it is that isPrincipalOnline() reads false for the target for up to 45s, whose only effect is an offline-reply notification the visitor may not have needed; that is the direction presence already fails in deliberately.',
  'conversation_views.created_by_principal_id':
    'saved views are created by team members; the merge source is always anonymous',
  'post_views.created_by_principal_id':
    'saved views are created by team members; the merge source is always anonymous',
  'conversation_view_pins.principal_id':
    'view pins belong to team members; the merge source is always anonymous',
  'macros.created_by_principal_id': 'macro authors are team members, never anonymous',
  'workflows.created_by': 'workflow authors are team members, never anonymous',
  'assistant_guidance_rules.created_by_id':
    'guidance rule authors are team members, never anonymous',
  'assistant_snippets.created_by_id':
    'snippet authors are team members with ai.customer.manage or ai.teammate.manage, never anonymous',
  'connectors.created_by_principal_id':
    'connector authors are team members with ai.customer.manage or ai.teammate.manage, never anonymous',
  'agent_skills.created_by_principal_id':
    'skill authors are team members with ai.customer.manage or ai.teammate.manage, never anonymous',
  'assistant_pending_actions.decided_by_id':
    'the agent who approves/rejects a pending action is a team member, never anonymous',
  'assistant_pending_actions.requested_by_id':
    'who filed an approval request: an API key service principal, the assistant or a signed-in teammate with the permission to ask, never the anonymous merge source; the row records history and is never rewritten',
  'assistant_pending_actions.on_behalf_of_principal_id':
    'the person whose authority the request borrows: a key creator, an OAuth grant holder or a teammate, never the anonymous merge source; the row records history and is never rewritten',
  'assistant_tool_calls.principal_id':
    'the actor attributed to a tool call is a team member or the assistant itself, never the anonymous merge source',
  'import_runs.initiated_by_principal_id':
    'import runs are launched by admins (route requires the admin role); the merge source is always anonymous',
  'export_runs.initiated_by_principal_id':
    'export runs are launched by admins (route requires the admin role); the merge source is always anonymous',
  'audit_log.on_behalf_of_principal_id':
    'the person a credential or the assistant acted for: an API key creator, an OAuth grant holder or a teammate, never the anonymous merge source; audit rows record history and are never rewritten',
}

/**
 * Move every piece of activity owned by `from` onto `to`, inside the caller's
 * transaction. Runs the ordered registry; does NOT delete the source identity
 * (that is the factory's deleteAnonymousIdentity, called by the orchestrators
 * after this returns).
 */
export async function repointPrincipalActivity(
  tx: Transaction,
  from: PrincipalId,
  to: PrincipalId,
  options: RepointOptions = {}
): Promise<void> {
  const ctx: RepointContext = { from, to, ...options }
  for (const step of REPOINT_STEPS) {
    await step.run(tx, ctx)
  }
}
