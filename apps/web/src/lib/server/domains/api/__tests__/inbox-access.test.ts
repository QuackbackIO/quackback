import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { deletePostView, listInbox } from '../inbox'
import { createPostView } from '../inbox-contract'

const calls = vi.hoisted(() => ({ listInboxItems: vi.fn(), deleteView: vi.fn() }))
vi.mock('../../inbox/inbox.query', () => calls)
vi.mock('../../post-views/post-views.service', () => calls)

const auth = personalContext(['read:chat'], P.CONVERSATION_VIEW, P.TICKET_VIEW)
const url = (query: string) => new URL('https://workspace.example.org/api/v1/inbox?' + query)
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
beforeEach(() => {
  vi.resetAllMocks()
  calls.listInboxItems.mockResolvedValue({ items: [], cursor: null })
})
describe('inbox selection', () => {
  it('returns only the documented parts of a linked ticket', async () => {
    const linkedTicket = {
      id: createId('ticket'),
      number: 7,
      title: 'Linked',
      statusName: 'New',
      statusCategory: 'open',
    }
    calls.listInboxItems.mockResolvedValue({
      items: [
        {
          kind: 'conversation',
          conversation: { id: createId('conversation') },
          linkedTicket: { ...linkedTicket, ticketTypeId: createId('ticket_type') },
        },
      ],
      cursor: null,
    })
    const page = await listInbox(auth, url(''))
    expect(JSON.stringify(page)).toContain(JSON.stringify(linkedTicket))
    expect(JSON.stringify(page)).not.toContain('ticketTypeId')
  })
  it('forwards a valid cursor without changing its two positions', async () => {
    const cursor = encode({ c: createId('conversation'), t: createId('ticket'), cm: 1, tm: 2 })
    await listInbox(auth, url('cursor=' + cursor))
    expect(calls.listInboxItems).toHaveBeenCalledWith(
      expect.objectContaining({
        principalId: auth.principalId,
        scopePrincipalId: auth.scopePrincipalId,
      }),
      expect.objectContaining({ cursor })
    )
  })
  it.each([
    'not_a_cursor',
    encode({ c: null, t: null }),
    encode({ c: createId('ticket'), t: null }),
    encode({ c: null, t: createId('ticket'), tm: -1 }),
  ])('rejects invalid cursor %# before fetching rows', async (cursor) => {
    await expect(listInbox(auth, url('cursor=' + cursor))).rejects.toMatchObject({
      code: 'INVALID_CURSOR',
    })
    expect(calls.listInboxItems).not.toHaveBeenCalled()
  })
  it.each(['assignee=me', 'mentions=true'])(
    'resolves %s only for a personal key',
    async (query) => {
      const workspace = {
        ...auth,
        scopePrincipalId: undefined,
        apiKey: { ...auth.apiKey, kind: 'workspace' as const },
      }
      await expect(listInbox(workspace, url(query))).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect(calls.listInboxItems).not.toHaveBeenCalled()
      await listInbox(auth, url(query))
      expect(calls.listInboxItems).toHaveBeenCalledWith(
        expect.objectContaining({ scopePrincipalId: auth.scopePrincipalId }),
        expect.objectContaining(
          query === 'mentions=true'
            ? { mentionedPrincipalId: auth.scopePrincipalId }
            : { assignee: 'me' }
        )
      )
    }
  )
  const selections = [
    ['kind=conversation', P.TICKET_VIEW],
    ['kind=ticket', P.CONVERSATION_VIEW],
    ['ticketTypeId=' + createId('ticket_type'), P.CONVERSATION_VIEW],
    ['linkedPairsOnly=true', P.CONVERSATION_VIEW],
    ['linkedPairsOnly=true', P.TICKET_VIEW],
  ] as const
  for (const [filter, held] of selections) {
    it(
      'requires permission for the selected records with ' + filter + ' and only ' + held,
      async () => {
        await expect(
          listInbox(personalContext(['read:chat'], held), url(filter))
        ).rejects.toMatchObject({ statusCode: 403 })
        expect(calls.listInboxItems).not.toHaveBeenCalled()
      }
    )
  }
})

describe('saved post views', () => {
  it('declines unknown filters instead of saving a broader view', () => {
    const view = { name: 'Unanswered', filters: { responded: 'unresponded' } }
    expect(createPostView.parse(view)).toEqual(view)
    expect(
      createPostView.safeParse({ ...view, filters: { ...view.filters, wrongField: true } }).success
    ).toBe(false)
  })
  it.each(['admin', 'member'] as const)(
    'checks deletion as the %s behind the key',
    async (role) => {
      const viewId = createId('post_view')
      const owner = personalContext(['write:feedback'], P.POST_EDIT)
      await deletePostView({ ...owner, role }, viewId)
      expect(calls.deleteView).toHaveBeenCalledExactlyOnceWith(viewId, {
        principalId: owner.scopePrincipalId,
        isAdmin: role === 'admin',
      })
    }
  )
})

it('keeps the legacy cursor length limit for ordinary sorts', async () => {
  await expect(listInbox(auth, url('cursor=' + 'x'.repeat(1025)))).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  })
})
