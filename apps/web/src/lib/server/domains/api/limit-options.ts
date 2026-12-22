import type { z } from 'zod'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { countSeatUsage } from '../principals/seat-usage'
import { getTierLimits } from '../settings/tier-limits.service'
import { evaluate } from '../plan-limits/plan-limits.service'
import {
  choiceRevision,
  setKeptBoard,
  setSeatHolders,
  setVisibleStatusComponents,
  setKeptSendingDomains,
  type PlanLimitsChoiceResult,
} from '../plan-limits/plan-limits.choosers'
import { guaranteedSeatHolders } from '../plan-limits/plan-limits.order'
import { CHOOSERS, type PlanLimitsChooser } from '../plan-limits/plan-limits.page'
import { skippedBroadcastCount } from '../plan-limits/plan-limits.broadcasts'
import { apiScopeHeld, type ApiAuthContext } from './auth'
import type {
  chooseBoard,
  chooseComponents,
  chooseDomains,
  chooseMembers,
} from './limit-options-contract'

export async function seats() {
  const [usage, limits] = await Promise.all([countSeatUsage(), getTierLimits()])
  const limit = limits.maxTeamSeats
  return { ...usage, limit, available: limit === null ? null : Math.max(0, limit - usage.used) }
}

type Candidate = { id: string; label: string; disabled?: boolean }
type Choice = {
  key: PlanLimitsChooser
  revision: string
  cap: number
  selectedIds: string[]
  lockedIds: string[]
  candidates: Candidate[]
}

// Billing authority is separately opted in. Domain administrators can use
// the same choosers with a personal access grant and their own domain scope.
// Neither path grants a directory to a role without member.view.
async function limits(auth: ApiAuthContext, billing: boolean) {
  const evaluation = await evaluate({ now: new Date(), persist: true })
  const { view, snapshot } = evaluation
  const choices: Choice[] = []
  const allowed = (key: PlanLimitsChooser) => {
    if (!auth.permissions.has(PERMISSIONS.MEMBER_VIEW)) return false
    if (billing) return true
    if (!auth.permissions.has(CHOOSERS[key].permission)) return false
    return apiScopeHeld(
      auth,
      (
        {
          board: 'read:settings',
          seats: 'read:access',
          statusComponents: 'read:feedback',
          sendingDomains: 'read:chat',
        } as const
      )[key]
    )
  }
  function add(
    key: PlanLimitsChooser,
    selectedIds: string[] | null,
    candidates: Candidate[],
    lockedIds: string[] = []
  ) {
    const issue = view.issues.find((row) => row.key === CHOOSERS[key].cap)
    if (!issue || !allowed(key)) return
    choices.push({
      key,
      revision: choiceRevision(issue.key, evaluation),
      cap: issue.cap,
      selectedIds: selectedIds ?? [],
      lockedIds,
      candidates,
    })
  }
  add(
    'board',
    view.openBoardIds,
    (snapshot.boards ?? []).map((row) => ({
      id: row.id,
      label: row.name,
      disabled: !!row.readOnly,
    }))
  )
  add(
    'seats',
    view.seatHolderIds,
    (snapshot.members ?? []).map((row) => ({ id: row.id, label: row.name || row.email || row.id })),
    guaranteedSeatHolders(snapshot.members ?? [])
  )
  add(
    'statusComponents',
    view.visibleStatusComponentIds,
    (snapshot.statusComponents ?? []).map((row) => ({ id: row.id, label: row.name }))
  )
  add(
    'sendingDomains',
    view.sendingDomainIds,
    (snapshot.sendingDomains ?? []).map((row) => ({ id: row.id, label: row.domain }))
  )
  const info = await Promise.all(
    view.infoRows.map(async (row) =>
      row.key === 'emailsPerMonth' ? { ...row, skipped: await skippedBroadcastCount() } : row
    )
  )
  return {
    enabled: view.enabled,
    phase: view.phase,
    plan: view.plan,
    fromPlan: view.fromPlan,
    graceEndsAt: view.graceEndsAt,
    deadlineDay: view.deadlineDay,
    issues: view.issues.map(({ key, used, cap, message }) => ({ key, used, cap, message })),
    fixed: view.fixedIssues ?? [],
    info,
    features: view.featureIssues,
    choices,
  }
}
export function billingLimits(auth: ApiAuthContext) {
  return limits(auth, true)
}
export function workspaceLimits(auth: ApiAuthContext) {
  return limits(auth, false)
}

function applied(
  result: PlanLimitsChoiceResult,
  tooMany = 'These choices exceed the plan limit. Select fewer items.'
) {
  if (result.ok) return result
  switch (result.reason) {
    case 'not_over':
      throw new ConflictError('LIMIT_INACTIVE', 'The workspace is within that limit.')
    case 'unknown':
      throw new ValidationError('LIMIT_UNKNOWN', 'Choose an ID from the current list.')
    case 'read_only':
      throw new ValidationError('LIMIT_READ_ONLY', 'This board was set read-only.')
    case 'too_many':
      throw new ValidationError('LIMIT_TOO_MANY', tooMany)
  }
}

export async function keepBoard({ boardId, revision }: z.infer<typeof chooseBoard>) {
  return applied(await setKeptBoard(boardId, revision))
}
export async function keepSeats({ principalIds, revision }: z.infer<typeof chooseMembers>) {
  return applied(
    await setSeatHolders(principalIds, revision),
    'These choices exceed the plan limit including reserved seats.'
  )
}
export async function keepComponents({ componentIds, revision }: z.infer<typeof chooseComponents>) {
  return applied(await setVisibleStatusComponents(componentIds, revision))
}
export async function keepDomains({ sendingDomainIds, revision }: z.infer<typeof chooseDomains>) {
  return applied(await setKeptSendingDomains(sendingDomainIds, revision))
}
