/**
 * The Plan limits choosers: the admin's choice of the board that stays open,
 * who keeps a seat, the status components that stay public and the sending
 * domains that keep sending. Each validates against the current candidates
 * and stores the choice in the plan limits state.
 */
import { createHash } from 'node:crypto'
import { ConflictError } from '@/lib/shared/errors'
import type { StoredPlanLimitsState } from '@/lib/shared/db-types'
import { updatePlanLimitsState } from '@/lib/server/domains/settings/settings.plan-limits'
import { invalidatePlanLimits } from './plan-limits.cache'
import {
  guaranteedSeatHolders,
  parsePlanLimitsState,
  type PlanLimitIssueKey,
  type PlanLimitsState,
} from './plan-limits.rules'
import { evaluate, type Evaluation, type PlanLimitsSnapshot } from './plan-limits.service'

type SnapshotPart = keyof PlanLimitsSnapshot

export type PlanLimitsChoiceResult =
  { ok: true } | { ok: false; reason: 'not_over' | 'unknown' | 'too_many' | 'read_only' }

type ChoiceField =
  'keptBoardId' | 'seatHolderIds' | 'visibleStatusComponentIds' | 'sendingDomainIds'

/**
 * Bind a CLI edit to the plan, grace window, cap, candidates and selection.
 * Ignore live rankings based on new posts and sign-ins during grace. Keep
 * the frozen seat order used at enforcement and the explicit selections.
 */
export function choiceRevision(key: PlanLimitIssueKey, { view, snapshot, state }: Evaluation) {
  const ids = (values?: { id: string }[]) => values?.map((row) => row.id).sort()
  const choice =
    key === 'maxBoards'
      ? [
          state?.keptBoardId,
          ids(snapshot.boards),
          ids(snapshot.boards?.filter((row) => row.readOnly)),
        ]
      : key === 'maxTeamSeats'
        ? [
            state?.seatHolderIds,
            state?.seatActivityOrder,
            ids(snapshot.members),
            guaranteedSeatHolders(snapshot.members ?? []).sort(),
          ]
        : key === 'maxStatusComponents'
          ? [
              state?.visibleStatusComponentIds,
              view.visibleStatusComponentIds,
              ids(snapshot.statusComponents),
            ]
          : [state?.sendingDomainIds, view.sendingDomainIds, ids(snapshot.sendingDomains)]
  const issue = view.issues.find((row) => row.key === key)
  return createHash('sha256')
    .update(
      JSON.stringify([
        key,
        issue?.cap,
        view.plan,
        view.phase,
        state?.limitsKey,
        state?.since,
        state?.graceEndsAt,
        state?.basis?.cloudRevision,
        state?.basis?.authConfigVersion,
        choice,
      ])
    )
    .digest('hex')
}

function staleChoice(): never {
  throw new ConflictError(
    'STALE_LIMITS',
    'Plan limits changed. Refresh the choices and check them again.'
  )
}

async function choose(
  key: PlanLimitIssueKey,
  part: SnapshotPart,
  ids: readonly string[],
  write: (state: PlanLimitsState) => PlanLimitsState,
  revision?: string
): Promise<PlanLimitsChoiceResult> {
  await invalidatePlanLimits()
  const evaluation = await evaluate({ now: new Date(), persist: true })
  const { view, snapshot } = evaluation
  if (revision !== undefined && choiceRevision(key, evaluation) !== revision) staleChoice()
  const issue = view.issues.find((i) => i.key === key)
  if (!view.enabled || !issue) return { ok: false, reason: 'not_over' }
  const known = new Set((snapshot[part] as { id: string }[] | undefined)?.map((c) => c.id) ?? [])
  if (ids.some((id) => !known.has(id))) return { ok: false, reason: 'unknown' }
  // A board an admin set read-only takes no feedback whichever board is kept.
  if (part === 'boards' && snapshot.boards?.some((b) => ids.includes(b.id) && b.readOnly)) {
    return { ok: false, reason: 'read_only' }
  }
  // The owner and a billing manager always hold a seat and count toward it.
  const always = part === 'members' ? guaranteedSeatHolders(snapshot.members ?? []) : []
  if (new Set([...always, ...ids]).size > Math.max(issue.cap, always.length)) {
    return { ok: false, reason: 'too_many' }
  }
  const wrote = await updatePlanLimitsState((current) => {
    const state = parsePlanLimitsState(current)
    // This callback runs with the settings row locked. A competing edit
    // between evaluation and commit invalidates the submitted revision.
    if (revision !== undefined && choiceRevision(key, { ...evaluation, state }) !== revision)
      staleChoice()
    if (!state) return undefined
    return write(state) as unknown as StoredPlanLimitsState
  })
  if (!wrote) return { ok: false, reason: 'not_over' }
  await invalidatePlanLimits()
  return { ok: true }
}

function withChoice<K extends ChoiceField>(
  field: K,
  value: PlanLimitsState[K]
): (state: PlanLimitsState) => PlanLimitsState {
  return (state) => ({ ...state, [field]: value })
}

/** Keep `boardId` open after grace. */
export function setKeptBoard(boardId: string, revision?: string): Promise<PlanLimitsChoiceResult> {
  return choose('maxBoards', 'boards', [boardId], withChoice('keptBoardId', boardId), revision)
}

/**
 * Who keeps a seat after grace. The owner and one billing manager always keep
 * theirs and count toward the cap (see `guaranteedSeatHolders`), so the choice
 * plus them must fit it.
 */
export function setSeatHolders(
  principalIds: readonly string[],
  revision?: string
): Promise<PlanLimitsChoiceResult> {
  const ids = [...new Set(principalIds)]
  return choose('maxTeamSeats', 'members', ids, withChoice('seatHolderIds', ids), revision)
}

/** Status components that stay on the public page after grace, up to the cap. */
export function setVisibleStatusComponents(
  componentIds: readonly string[],
  revision?: string
): Promise<PlanLimitsChoiceResult> {
  const ids = [...new Set(componentIds)]
  return choose(
    'maxStatusComponents',
    'statusComponents',
    ids,
    withChoice('visibleStatusComponentIds', ids),
    revision
  )
}

/** Sending domains that keep sending after grace, up to the cap. */
export function setKeptSendingDomains(
  domainIds: readonly string[],
  revision?: string
): Promise<PlanLimitsChoiceResult> {
  const ids = [...new Set(domainIds)]
  return choose(
    'maxSendingDomains',
    'sendingDomains',
    ids,
    withChoice('sendingDomainIds', ids),
    revision
  )
}
