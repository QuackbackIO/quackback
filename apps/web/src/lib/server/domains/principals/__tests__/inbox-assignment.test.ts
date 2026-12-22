import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import type { Transaction } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import { isSeatPaused } from '../../plan-limits/plan-limits.service'
import { runWithLogContext } from '@/lib/server/log-context'
import { assertInboxAssignee, prepareConversationAssignee } from '../inbox-assignment'

vi.mock('@/lib/server/policy/permissions', () => ({ permissionsForPrincipal: vi.fn() }))
vi.mock('../../plan-limits/plan-limits.service', () => ({ isSeatPaused: vi.fn() }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: { select: () => transaction().select() },
}))

const id = 'principal_assignee' as PrincipalId
const member: Actor = {
  principalId: 'principal_sender' as PrincipalId,
  principalType: 'user',
  role: 'member',
  segmentIds: new Set(),
}
function transaction(row: Record<string, unknown> = {}) {
  const query = {
    from: () => query,
    where: () => query,
    limit: async () => [{ id, role: 'member', type: 'user', blockedAt: null, ...row }],
  }
  return { select: vi.fn(() => query) } as unknown as Transaction
}

describe('conversation assignment', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(isSeatPaused).mockResolvedValue(false)
    vi.mocked(permissionsForPrincipal).mockResolvedValue(new Set([PERMISSIONS.CONVERSATION_VIEW]))
  })

  it('evaluates seats before the write and uses the transaction for the target and their grants', async () => {
    const tx = transaction()
    const check = await prepareConversationAssignee(id, member)
    expect(isSeatPaused).toHaveBeenCalledWith(id)
    expect(tx.select).not.toHaveBeenCalled()
    await check(tx)
    expect(tx.select).toHaveBeenCalledOnce()
    expect(permissionsForPrincipal).toHaveBeenCalledWith(id, 'member', tx)
    expect(isSeatPaused).toHaveBeenCalledOnce()
  })

  it('shares one seat check across a batch for the same teammate in a request', async () => {
    await runWithLogContext({ request_id: 'bulk_assignment' }, async () => {
      await Promise.all([
        prepareConversationAssignee(id, member),
        prepareConversationAssignee(id, member),
      ])
      expect(isSeatPaused).toHaveBeenCalledOnce()
    })
  })

  it('rejects a ticket assignee with a paused seat even with ticket access', async () => {
    vi.mocked(isSeatPaused).mockResolvedValueOnce(true)
    vi.mocked(permissionsForPrincipal).mockResolvedValueOnce(new Set([PERMISSIONS.TICKET_VIEW]))
    await expect(assertInboxAssignee(id, 'ticket', member)).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    })
    expect(isSeatPaused).toHaveBeenCalledOnce()
    expect(permissionsForPrincipal).not.toHaveBeenCalled()
  })

  it('rejects a paused seat even when the role normally has access', async () => {
    vi.mocked(isSeatPaused).mockResolvedValueOnce(true)
    const check = await prepareConversationAssignee(id, member)
    await expect(check(transaction())).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
    expect(permissionsForPrincipal).not.toHaveBeenCalled()
  })

  it('requires conversation access, even when the target can see tickets', async () => {
    vi.mocked(permissionsForPrincipal).mockResolvedValueOnce(new Set([PERMISSIONS.TICKET_VIEW]))
    const check = await prepareConversationAssignee(id, member)
    await expect(check(transaction())).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' })
  })

  it('accepts a service teammate only for an interactive member', async () => {
    const interactive = await prepareConversationAssignee(id, member)
    await expect(interactive(transaction({ type: 'service' }))).resolves.toBeUndefined()
    const key = await prepareConversationAssignee(id, { ...member, apiKeyScopes: null })
    await expect(key(transaction({ type: 'service' }))).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    })
  })
})
