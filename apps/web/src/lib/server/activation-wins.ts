import type { BoardId, PrincipalId } from '@quackback/ids'
import {
  db,
  and,
  asc,
  boards,
  conversationMessages,
  conversations,
  eq,
  helpCenterArticleFeedback,
  helpCenterArticles,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  posts,
  postVotes,
  principal,
  sql,
  statusSubscriptions,
  type OnboardingOutcome,
  type SetupState,
} from '@/lib/server/db'
import type { LaunchWinModule } from '@/lib/shared/db-types'
import { notTestPrincipal } from '@/lib/server/test-data'
import { getExecuteRows } from '@/lib/server/utils'

/**
 * Evidence for a first win. Every win is something a person outside the
 * team did; what the team sets up itself (a service, an article, an idea of
 * the owner's own) never counts.
 */
export interface FirstWinFacts {
  customerOriginatedConversation?: boolean
  /** Someone outside the team subscribed to status updates themselves. */
  visitorSubscribed?: boolean
  /** Someone outside the team marked an article helpful. */
  visitorFoundHelpful?: boolean
  deleted?: boolean
  externalPost?: boolean
  externalVote?: boolean
  onInternalBoard?: boolean
  /** The idea is the owner's own. */
  byOwner?: boolean
  onboardingGenerated?: boolean
  testRecord?: boolean
}

/** Pure predicate used by tests and by the DB-query contract documentation. */
export function qualifiesAsFirstWin(outcome: OnboardingOutcome, facts: FirstWinFacts): boolean {
  if (facts.onboardingGenerated || facts.testRecord || facts.deleted) return false
  switch (outcome) {
    case 'customer_support':
      return facts.customerOriginatedConversation === true
    case 'status_page':
      return facts.visitorSubscribed === true
    case 'help_center':
      return facts.visitorFoundHelpful === true
    case 'internal':
      // A private board has no customers: its win is a teammate who is not the owner.
      return facts.onInternalBoard === true && facts.byOwner !== true
    case 'product_feedback':
    default:
      return facts.externalPost === true || facts.externalVote === true
  }
}

export interface FirstWinResult {
  reached: boolean
  reachedAt: string | null
}

const notGeneratedPost = and(
  sql`coalesce(${posts.widgetMetadata}->>'onboardingGenerated', 'false') <> 'true'`,
  notTestPrincipal(posts.principalId)
)!

/** A person outside the team: a customer or a signed-out visitor, never a test customer. */
const outsidePerson = and(
  or(eq(principal.role, 'user'), eq(principal.type, 'anonymous')),
  notTestPrincipal(principal.id)
)!

/**
 * The win rules, as where clauses. Home's celebration card names the record
 * with these same clauses, so the card and the win can never disagree.
 */
export const winRules = {
  outsidePerson,
  /**
   * A conversation the customer opened, by Messenger or email: its first
   * message is theirs. One a teammate starts does not count. Keyed on
   * `source` alone, deliberately: `channel` is current state (a thread
   * promotes to 'email' when the customer replies by mail) and this is
   * evaluated at read time, so filtering on it would un-reach a genuine win.
   */
  customerConversation: and(
    inArray(conversations.source, ['widget', 'email']),
    sql`(select ${conversationMessages.senderType} from ${conversationMessages}
      where ${conversationMessages.conversationId} = ${conversations.id}
      order by ${conversationMessages.createdAt} asc, ${conversationMessages.id} asc
      limit 1) = 'visitor'`,
    isNotNull(conversations.visitorPrincipalId),
    sql`coalesce(${conversations.customAttributes}->>'onboardingGenerated', 'false') <> 'true'`,
    sql`coalesce(${conversations.customAttributes}->>'test', 'false') <> 'true'`,
    notTestPrincipal(conversations.visitorPrincipalId)
  )!,
  /** A customer subscribing themselves; subscribers the team adds or imports do not count. Joins principal. */
  selfServeSubscriber: and(
    eq(statusSubscriptions.source, 'self_serve'),
    isNull(statusSubscriptions.unsubscribedAt),
    outsidePerson
  )!,
  /**
   * A visitor finding an article helpful; publishing one is the team's own
   * act. A signed-out visitor's vote carries no principal and still counts,
   * so principal must be LEFT joined.
   */
  helpfulVote: and(
    eq(helpCenterArticleFeedback.helpful, true),
    isNull(helpCenterArticles.deletedAt),
    or(isNull(helpCenterArticleFeedback.principalId), outsidePerson)
  )!,
  /** An idea by someone outside the team, never one onboarding wrote. Joins principal. */
  outsideIdea: and(isNull(posts.deletedAt), outsidePerson, notGeneratedPost)!,
  /** A vote by someone outside the team on a real idea. Joins the voter's principal and the post. */
  outsideVote: and(isNull(posts.deletedAt), outsidePerson, notGeneratedPost)!,
}

/** The outcome whose win counts: the primary goal, or the private team board. */
export function winOutcome(state: SetupState | null): OnboardingOutcome {
  const primary = state?.goals?.[0] ?? state?.useCase ?? 'product_feedback'
  return primary === 'product_feedback' && state?.feedbackPrivate ? 'internal' : primary
}

/** The private team board whose ideas count, and the owner whose own ideas do not. */
export interface InternalWinScope {
  boardId: BoardId
  ownerId: PrincipalId | null
}

/** Which board and owner a private-board win is judged on. Null with no team board. */
export async function internalWinScope(state: SetupState | null): Promise<InternalWinScope | null> {
  const resource = state?.steps.startingPoint
  const storedBoard =
    resource?.outcome === 'internal' && resource.resourceType === 'board' && resource.resourceId
      ? await db.query.boards.findFirst({
          where: and(eq(boards.id, resource.resourceId as BoardId), isNull(boards.deletedAt)),
          columns: { id: true },
        })
      : null
  const internalBoard =
    storedBoard ??
    (await db.query.boards.findFirst({
      where: and(isNull(boards.deletedAt), sql`${boards.access}->>'view' = 'team'`),
      columns: { id: true },
    }))
  if (!internalBoard) return null
  // The owner's own ideas do not count. The owner is who set the workspace
  // up, recorded once in setup state, so a later change of role does not move
  // it. Workspaces set up before that was recorded fall back to the earliest
  // human teammate, whatever role they hold now.
  const [owner] = state?.ownerPrincipalId
    ? [{ id: state.ownerPrincipalId as PrincipalId }]
    : await db
        .select({ id: principal.id })
        .from(principal)
        .where(and(inArray(principal.role, ['admin', 'member']), eq(principal.type, 'user')))
        .orderBy(asc(principal.createdAt))
        .limit(1)
  return { boardId: internalBoard.id as BoardId, ownerId: owner?.id ?? null }
}

/** A teammate's idea on the scope's board: never the owner's, never one onboarding wrote. */
export function internalWinPost(scope: InternalWinScope) {
  return and(
    eq(posts.boardId, scope.boardId),
    isNull(posts.deletedAt),
    notGeneratedPost,
    scope.ownerId ? ne(posts.principalId, scope.ownerId) : undefined
  )!
}

/** Query the first real outcome; onboarding-generated/test records never qualify. */
export async function detectFirstWin(state: SetupState | null): Promise<FirstWinResult> {
  return detectOutcomeWin(winOutcome(state), state)
}

/** The outcome whose rule decides a module's first customer: a team-only board's is a teammate's post. */
export function moduleWinOutcome(
  module: LaunchWinModule,
  state: SetupState | null
): OnboardingOutcome {
  if (module === 'feedback') return state?.feedbackPrivate ? 'internal' : 'product_feedback'
  if (module === 'support') return 'customer_support'
  if (module === 'helpCenter') return 'help_center'
  return 'status_page'
}

/** The earliest record each outcome's rule accepts, as a scalar subquery. */
function firstWinSubquery(outcome: Exclude<OnboardingOutcome, 'internal'>) {
  if (outcome === 'customer_support') {
    return sql`(${db
      .select({ at: conversations.createdAt })
      .from(conversations)
      .where(winRules.customerConversation)
      .orderBy(asc(conversations.createdAt))
      .limit(1)})`
  }
  if (outcome === 'status_page') {
    return sql`(${db
      .select({ at: statusSubscriptions.createdAt })
      .from(statusSubscriptions)
      .innerJoin(principal, eq(principal.id, statusSubscriptions.principalId))
      .where(winRules.selfServeSubscriber)
      .orderBy(asc(statusSubscriptions.createdAt))
      .limit(1)})`
  }
  if (outcome === 'help_center') {
    return sql`(${db
      .select({ at: helpCenterArticleFeedback.createdAt })
      .from(helpCenterArticleFeedback)
      .innerJoin(helpCenterArticles, eq(helpCenterArticles.id, helpCenterArticleFeedback.articleId))
      .leftJoin(principal, eq(principal.id, helpCenterArticleFeedback.principalId))
      .where(winRules.helpfulVote)
      .orderBy(asc(helpCenterArticleFeedback.createdAt))
      .limit(1)})`
  }
  // An outside idea or an outside vote, whichever came first; least() skips nulls.
  return sql`least((${db
    .select({ at: posts.createdAt })
    .from(posts)
    .innerJoin(principal, eq(principal.id, posts.principalId))
    .where(winRules.outsideIdea)
    .orderBy(asc(posts.createdAt))
    .limit(1)}), (${db
    .select({ at: postVotes.createdAt })
    .from(postVotes)
    .innerJoin(principal, eq(principal.id, postVotes.principalId))
    .innerJoin(posts, eq(posts.id, postVotes.postId))
    .where(winRules.outsideVote)
    .orderBy(asc(postVotes.createdAt))
    .limit(1)}))`
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * Each listed module's first customer, by that module's own rule: when it
 * happened, or null while the module is still waiting. Launch status asks on
 * every load until a module is won, so the modules share one query; only a
 * team-only board, which must first find its board, asks separately.
 */
export async function detectModuleWins(
  state: SetupState | null,
  modules: readonly LaunchWinModule[]
): Promise<Partial<Record<LaunchWinModule, string | null>>> {
  const result: Partial<Record<LaunchWinModule, string | null>> = {}
  const shared: { module: LaunchWinModule; outcome: Exclude<OnboardingOutcome, 'internal'> }[] = []
  for (const module of modules) {
    const outcome = moduleWinOutcome(module, state)
    if (outcome === 'internal') {
      result[module] = (await detectOutcomeWin('internal', state)).reachedAt
    } else {
      shared.push({ module, outcome })
    }
  }
  if (shared.length === 0) return result
  const columns = sql.join(
    shared.map(
      ({ module, outcome }) => sql`${firstWinSubquery(outcome)} as ${sql.identifier(module)}`
    ),
    sql`, `
  )
  const row =
    getExecuteRows<Record<string, unknown>>(await db.execute(sql`select ${columns}`))[0] ?? {}
  for (const { module } of shared) result[module] = toIso(row[module])
  return result
}

/** One outcome's first win, by its rule. */
export async function detectOutcomeWin(
  outcome: OnboardingOutcome,
  state: SetupState | null
): Promise<FirstWinResult> {
  if (outcome === 'customer_support') {
    const [row] = await db
      .select({ reachedAt: conversations.createdAt })
      .from(conversations)
      .where(winRules.customerConversation)
      .orderBy(asc(conversations.createdAt))
      .limit(1)
    return { reached: Boolean(row), reachedAt: row?.reachedAt.toISOString() ?? null }
  }

  if (outcome === 'status_page') {
    const [row] = await db
      .select({ reachedAt: statusSubscriptions.createdAt })
      .from(statusSubscriptions)
      .innerJoin(principal, eq(principal.id, statusSubscriptions.principalId))
      .where(winRules.selfServeSubscriber)
      .orderBy(asc(statusSubscriptions.createdAt))
      .limit(1)
    return { reached: Boolean(row), reachedAt: row?.reachedAt.toISOString() ?? null }
  }

  if (outcome === 'help_center') {
    const [row] = await db
      .select({ reachedAt: helpCenterArticleFeedback.createdAt })
      .from(helpCenterArticleFeedback)
      .innerJoin(helpCenterArticles, eq(helpCenterArticles.id, helpCenterArticleFeedback.articleId))
      .leftJoin(principal, eq(principal.id, helpCenterArticleFeedback.principalId))
      .where(winRules.helpfulVote)
      .orderBy(asc(helpCenterArticleFeedback.createdAt))
      .limit(1)
    return { reached: Boolean(row), reachedAt: row?.reachedAt.toISOString() ?? null }
  }

  if (outcome === 'internal') {
    const scope = await internalWinScope(state)
    if (!scope) return { reached: false, reachedAt: null }
    const [row] = await db
      .select({ reachedAt: posts.createdAt })
      .from(posts)
      .where(internalWinPost(scope))
      .orderBy(asc(posts.createdAt))
      .limit(1)
    return { reached: Boolean(row), reachedAt: row?.reachedAt.toISOString() ?? null }
  }

  const [externalPost, externalVote] = await Promise.all([
    db
      .select({ reachedAt: posts.createdAt })
      .from(posts)
      .innerJoin(principal, eq(principal.id, posts.principalId))
      .where(winRules.outsideIdea)
      .orderBy(asc(posts.createdAt))
      .limit(1),
    db
      .select({ reachedAt: postVotes.createdAt })
      .from(postVotes)
      .innerJoin(principal, eq(principal.id, postVotes.principalId))
      .innerJoin(posts, eq(posts.id, postVotes.postId))
      .where(winRules.outsideVote)
      .orderBy(asc(postVotes.createdAt))
      .limit(1),
  ])
  const dates = [externalPost[0]?.reachedAt, externalVote[0]?.reachedAt].filter(
    (date): date is Date => date instanceof Date
  )
  const reachedAt =
    dates.length > 0 ? new Date(Math.min(...dates.map((date) => date.getTime()))) : null
  return { reached: Boolean(reachedAt), reachedAt: reachedAt?.toISOString() ?? null }
}
