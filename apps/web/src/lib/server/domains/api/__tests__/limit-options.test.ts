import { describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext as context } from './personal-context'
import {
  billingLimits,
  workspaceLimits,
  keepSeats,
  keepDomains,
  keepComponents,
} from '../limit-options'
import { chooseMembers, chooseBoard } from '../limit-options-contract'

vi.mock('../../plan-limits/plan-limits.service', () => ({
  evaluate: async () => ({
    view: {
      enabled: true,
      phase: 'grace',
      issues: ['maxBoards', 'maxTeamSeats', 'maxStatusComponents', 'maxSendingDomains'].map(
        (key) => ({ key, cap: 1, used: 2, message: key })
      ),
      infoRows: [],
      featureIssues: [],
      openBoardIds: ['kept'],
    },
    snapshot: {
      boards: [
        { id: 'kept', name: 'Open' },
        { id: 'locked', name: 'Archive', readOnly: true },
      ],
      members: [],
      statusComponents: [{ id: 'status', name: 'Status component' }],
      sendingDomains: [{ id: 'mail', domain: 'mail.example.test' }],
    },
  }),
}))
vi.mock('../../plan-limits/plan-limits.choosers', () => ({
  choiceRevision: (key: string) => key,
  setSeatHolders: async () => ({ ok: false, reason: 'too_many' }),
  setKeptSendingDomains: async () => ({ ok: false, reason: 'too_many' }),
  setVisibleStatusComponents: async () => ({ ok: false, reason: 'too_many' }),
}))

describe('choices returned after the plan limits route gate', () => {
  it('requires both a resource permission and its read scope on the workspace route', async () => {
    const manager = [PERMISSIONS.MEMBER_VIEW, PERMISSIONS.SETTINGS_MANAGE] as const
    const summary = await workspaceLimits(context(['read:access'], ...manager))
    expect(summary.choices).toEqual([])
    expect(summary.issues).toHaveLength(4)
    const noGrant = await workspaceLimits(
      context(['read:access', 'read:settings'], PERMISSIONS.MEMBER_VIEW)
    )
    expect(noGrant.choices).toEqual([])
    const allowed = await workspaceLimits(context(['read:access', 'write:settings'], ...manager))
    expect(allowed.choices).toEqual([
      {
        key: 'board',
        cap: 1,
        revision: 'maxBoards',
        selectedIds: ['kept'],
        lockedIds: [],
        candidates: [
          { id: 'kept', label: 'Open', disabled: false },
          { id: 'locked', label: 'Archive', disabled: true },
        ],
      },
    ])
  })

  it('requires member visibility before exposing a billing choice', async () => {
    const limited = await billingLimits(context(['read:billing'], PERMISSIONS.BILLING_MANAGE))
    expect(limited.choices).toEqual([])
    const permitted = await billingLimits(
      context(['read:billing'], PERMISSIONS.BILLING_MANAGE, PERMISSIONS.MEMBER_VIEW)
    )
    expect(permitted.choices.map((row) => row.key)).toEqual([
      'board',
      'seats',
      'statusComponents',
      'sendingDomains',
    ])
  })

  it('only mentions reserved seats for a seat limit', async () => {
    const revision = 'b'.repeat(64)
    await expect(
      keepSeats({ revision, principalIds: [createId('principal')] })
    ).rejects.toMatchObject({
      code: 'LIMIT_TOO_MANY',
      message: expect.stringContaining('reserved seats'),
    })
    const problem = {
      code: 'LIMIT_TOO_MANY',
      message: expect.not.stringContaining('seats'),
    }
    await expect(
      keepDomains({ revision, sendingDomainIds: [createId('sending_domain')] })
    ).rejects.toMatchObject(problem)
    await expect(
      keepComponents({ revision, componentIds: [createId('status_component')] })
    ).rejects.toMatchObject(problem)
  })

  it('requires unique seat ids and a review revision', () => {
    const revision = 'a'.repeat(64)
    const id = createId('principal')
    expect(chooseMembers.safeParse({ revision, principalIds: [id, id] }).success).toBe(false)
    expect(chooseMembers.safeParse({ revision, principalIds: [id] }).success).toBe(true)
    expect(chooseBoard.safeParse({ boardId: createId('board') }).success).toBe(false)
    expect(chooseBoard.safeParse({ revision, boardId: createId('board') }).success).toBe(true)
  })
})
