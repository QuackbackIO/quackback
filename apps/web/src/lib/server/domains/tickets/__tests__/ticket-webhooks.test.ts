import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ConversationMessage, Ticket } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { ConversationMessageDTO } from '@/lib/shared/conversation/types'
import type { PrincipalId, TicketId } from '@quackback/ids'

const loadAuthors = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/principals/principal-display', () => ({ loadAuthors }))

const dispatch = vi.hoisted(() => ({
  dispatchTicketCreated: vi.fn().mockResolvedValue(undefined),
  dispatchTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
  dispatchTicketAssigned: vi.fn().mockResolvedValue(undefined),
  dispatchTicketReplied: vi.fn().mockResolvedValue(undefined),
  dispatchTicketNoteAdded: vi.fn().mockResolvedValue(undefined),
  dispatchTicketDueChanged: vi.fn().mockResolvedValue(undefined),
  dispatchTicketUpdated: vi.fn().mockResolvedValue(undefined),
  dispatchTicketPriorityChanged: vi.fn().mockResolvedValue(undefined),
  dispatchTicketReplyUpdated: vi.fn().mockResolvedValue(undefined),
  dispatchTicketReplyDeleted: vi.fn().mockResolvedValue(undefined),
  dispatchTicketAttachmentChanged: vi.fn().mockResolvedValue(undefined),
}))

// The reply emitters load the live ticket row; serve it from a settable stub.
const ticketRows = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => ticketRows.rows }) }),
    }),
  },
}))
vi.mock('@/lib/server/events/dispatch', () => dispatch)

// The external status sync (applySyncedTicketStatus) writes through the outbox.
const emit = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/server/events/emit', () => ({ emit }))
const emitTicketSystemMessage = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('../ticket-message.service', () => ({ emitTicketSystemMessage }))
vi.mock('@/lib/server/integrations', () => ({
  getIntegration: (type: string) =>
    type === 'github' ? { catalog: { name: 'GitHub' } } : undefined,
}))

import {
  emitTicketCreated,
  emitTicketStatusChanged,
  emitTicketAssigned,
  emitTicketReplied,
  emitTicketNoteAdded,
  emitTicketDueChanged,
  ticketRef,
  emitTicketUpdated,
  emitTicketPriorityChanged,
  emitTicketReplyUpdated,
  emitTicketReplyDeleted,
  emitTicketAttachmentChanged,
} from '../ticket.webhooks'
import { applySyncedTicketStatus } from '../ticket-status-sync'
import { ticketExternalStatusChanged } from '@/lib/server/events/catalogue/ticket'

const now = new Date('2026-07-04T00:00:00.000Z')
const baseTicket = {
  id: 'ticket_1',
  number: 42,
  type: 'customer',
  title: 'Cannot log in',
  statusId: 'ticket_status_1',
  priority: 'high',
  requesterPrincipalId: 'principal_r',
  assigneePrincipalId: null,
  assigneeTeamId: null,
  companyId: 'company_1',
  firstResponseAt: null,
  dueAt: null,
  resolvedAt: null,
  reopenedCount: 0,
  customAttributes: {},
  deletedAt: null,
  createdAt: now,
  updatedAt: now,
} as unknown as Ticket

const agentActor: Actor = {
  principalId: 'principal_a',
  role: 'member',
  principalType: 'user',
  segmentIds: new Set(),
} as unknown as Actor

/** A ticket-thread message DTO as returned by insertTicketMessage. */
const baseMessage = {
  id: 'conversation_message_1',
  conversationId: null,
  ticketId: 'ticket_1',
  senderType: 'agent',
  content: 'Thanks for the report, we are on it.',
  createdAt: now.toISOString(),
  author: null,
  attachments: [],
  citations: [],
  isAssistant: false,
  isInternal: false,
  contentJson: null,
  viaEmail: false,
  systemEvent: null,
} as unknown as ConversationMessageDTO

beforeEach(() => {
  Object.values(dispatch).forEach((m) => m.mockClear())
  loadAuthors.mockReset().mockResolvedValue(new Map())
})

describe('ticket.webhooks emit helpers', () => {
  it('emitTicketCreated sends EventTicketData with a user actor + status category + stage', async () => {
    await emitTicketCreated(agentActor, baseTicket, { category: 'open', stage: 'received' })
    expect(dispatch.dispatchTicketCreated).toHaveBeenCalledTimes(1)
    const [actorArg, dataArg] = dispatch.dispatchTicketCreated.mock.calls[0]
    expect(actorArg).toMatchObject({ type: 'user', principalId: 'principal_a' })
    expect(dataArg).toMatchObject({
      id: 'ticket_1',
      number: 42,
      type: 'customer',
      title: 'Cannot log in',
      status: 'open',
      stage: 'received',
      priority: 'high',
      requesterPrincipalId: 'principal_r',
      companyId: 'company_1',
      createdAt: '2026-07-04T00:00:00.000Z',
      resolvedAt: null,
    })
  })

  it('emitTicketCreated with a service actor carries a service actor type', async () => {
    const serviceActor = { ...agentActor, principalType: 'service' } as unknown as Actor
    await emitTicketCreated(serviceActor, baseTicket, { category: 'open', stage: null })
    const [actorArg, dataArg] = dispatch.dispatchTicketCreated.mock.calls[0]
    expect(actorArg).toMatchObject({ type: 'service', principalId: 'principal_a' })
    expect(dataArg.stage).toBeNull()
  })

  it('emitTicketStatusChanged passes previous/new category, both stages, requester, and title', async () => {
    await emitTicketStatusChanged(
      agentActor,
      baseTicket,
      'open',
      'closed',
      'resolved',
      'received',
      'principal_r'
    )
    expect(dispatch.dispatchTicketStatusChanged).toHaveBeenCalledTimes(1)
    const [, ref, previousStatus, newStatus, stage, previousStage, requesterPrincipalId, title] =
      dispatch.dispatchTicketStatusChanged.mock.calls[0]
    expect(ref).toEqual({
      id: 'ticket_1',
      number: 42,
      type: 'customer',
      // Phase 4: the registry type rides every ticket ref; null on typeless rows.
      ticketTypeId: null,
      priority: 'high',
      assignedPrincipalId: null,
      assignedTeamId: null,
      dueAt: null,
    })
    expect(previousStatus).toBe('open')
    expect(newStatus).toBe('closed')
    expect(stage).toBe('resolved')
    expect(previousStage).toBe('received')
    expect(requesterPrincipalId).toBe('principal_r')
    expect(title).toBe('Cannot log in')
  })

  it('emitTicketAssigned reports the ticket assignee as new and passes the previous', async () => {
    const assigned = {
      ...baseTicket,
      assigneePrincipalId: 'principal_a',
      assigneeTeamId: 'team_1',
    } as unknown as Ticket
    await emitTicketAssigned(agentActor, assigned, null, null)
    const [, ref, assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId] =
      dispatch.dispatchTicketAssigned.mock.calls[0]
    expect(ref).toMatchObject({ assignedPrincipalId: 'principal_a', assignedTeamId: 'team_1' })
    expect(assignedPrincipalId).toBe('principal_a')
    expect(previousPrincipalId).toBeNull()
    expect(assignedTeamId).toBe('team_1')
    expect(previousTeamId).toBeNull()
  })
})

describe('ticket.webhooks rename + priority emit helpers', () => {
  beforeEach(() => Object.values(dispatch).forEach((m) => m.mockClear()))

  it('emitTicketUpdated carries the new and previous title and the changed field', async () => {
    await emitTicketUpdated(agentActor, baseTicket, 'Login broken')
    const [actor, ref, title, previousTitle, changedKeys] =
      dispatch.dispatchTicketUpdated.mock.calls[0]
    expect(actor).toEqual({ type: 'user', principalId: 'principal_a' })
    expect(ref).toMatchObject({ id: 'ticket_1', number: 42 })
    expect(title).toBe('Cannot log in')
    expect(previousTitle).toBe('Login broken')
    expect(changedKeys).toEqual(['title'])
  })

  it('emitTicketPriorityChanged reports the ticket priority as new and passes the previous', async () => {
    await emitTicketPriorityChanged(agentActor, baseTicket, 'low')
    const [, ref, title, previousPriority, newPriority] =
      dispatch.dispatchTicketPriorityChanged.mock.calls[0]
    expect(ref).toMatchObject({ priority: 'high' })
    expect(title).toBe('Cannot log in')
    expect(previousPriority).toBe('low')
    expect(newPriority).toBe('high')
  })

  it('swallows a dispatch failure so the write it reports never breaks', async () => {
    dispatch.dispatchTicketUpdated.mockRejectedValueOnce(new Error('bus down'))
    await expect(emitTicketUpdated(agentActor, baseTicket, 'Old')).resolves.toBeUndefined()
  })
})

describe('ticket.webhooks reply + note emit helpers', () => {
  it.each(['Anonymous', null])(
    'keeps the account name in agent alerts for a requester with public name %s',
    async (publicName) => {
      const principalId = 'principal_r' as PrincipalId
      loadAuthors.mockResolvedValue(
        new Map([[principalId, { principalId, displayName: publicName, avatarUrl: null }]])
      )
      const requester = { ...agentActor, principalId, role: 'user' } as Actor
      const message = {
        ...baseMessage,
        senderType: 'visitor' as const,
        author: { principalId, displayName: 'Avery Requester', avatarUrl: null },
      }

      await emitTicketReplied(requester, baseTicket, message)

      expect(dispatch.dispatchTicketReplied).toHaveBeenCalledTimes(1)
      expect(dispatch.dispatchTicketReplied.mock.calls[0][7]).toBe('Avery Requester')
      expect(loadAuthors).not.toHaveBeenCalled()
    }
  )

  it.each(['Support Ada', null])(
    'uses the public author name (%s) for requester reply notifications',
    async (publicName) => {
      const principalId = 'principal_a' as PrincipalId
      loadAuthors.mockResolvedValue(
        new Map([[principalId, { principalId, displayName: publicName, avatarUrl: null }]])
      )
      const message = {
        ...baseMessage,
        author: { principalId, displayName: 'Private Agent Name', avatarUrl: null },
      }

      await emitTicketReplied(agentActor, baseTicket, message)

      expect(dispatch.dispatchTicketReplied).toHaveBeenCalledTimes(1)
      expect(dispatch.dispatchTicketReplied.mock.calls[0][7]).toBe(publicName)
      expect(loadAuthors).toHaveBeenCalledExactlyOnceWith([principalId])
      expect(message.author.displayName).toBe('Private Agent Name')
    }
  )

  it('emitTicketReplied fires ticket.replied with the ref, message id, markdown content, and senderType', async () => {
    await emitTicketReplied(agentActor, baseTicket, baseMessage)
    expect(dispatch.dispatchTicketReplied).toHaveBeenCalledTimes(1)
    const [actorArg, ref, messageId, content, attachments, senderType] =
      dispatch.dispatchTicketReplied.mock.calls[0]
    expect(actorArg).toMatchObject({ type: 'user', principalId: 'principal_a' })
    expect(ref).toEqual({
      id: 'ticket_1',
      number: 42,
      type: 'customer',
      ticketTypeId: null,
      priority: 'high',
      assignedPrincipalId: null,
      assignedTeamId: null,
      dueAt: null,
    })
    expect(messageId).toBe('conversation_message_1')
    expect(content).toBe('Thanks for the report, we are on it.')
    expect(attachments).toBeNull()
    expect(senderType).toBe('agent')
  })

  it('emitTicketReplied carries senderType visitor for a requester reply', async () => {
    const requesterReply = {
      ...baseMessage,
      senderType: 'visitor',
    } as unknown as ConversationMessageDTO
    await emitTicketReplied(agentActor, baseTicket, requesterReply)
    const [, , , , , senderType] = dispatch.dispatchTicketReplied.mock.calls[0]
    expect(senderType).toBe('visitor')
  })

  it('emitTicketReplied maps attachments to {name,url,contentType,size}', async () => {
    const withAttachment = {
      ...baseMessage,
      attachments: [
        {
          url: 'https://cdn.example.com/log.txt',
          name: 'log.txt',
          contentType: 'text/plain',
          size: 1234,
        },
      ],
    } as unknown as ConversationMessageDTO
    await emitTicketReplied(agentActor, baseTicket, withAttachment)
    const [, , , , attachments] = dispatch.dispatchTicketReplied.mock.calls[0]
    expect(attachments).toEqual([
      {
        name: 'log.txt',
        url: 'https://cdn.example.com/log.txt',
        contentType: 'text/plain',
        size: 1234,
      },
    ])
  })

  it('emitTicketReplied derives image markdown from a rich contentJson', async () => {
    const richReply = {
      ...baseMessage,
      content: 'See attached screenshot.',
      contentJson: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'See attached screenshot.' }] },
          {
            type: 'image',
            attrs: { src: 'https://cdn.example.com/shot.png', alt: 'Screenshot', title: null },
          },
        ],
      },
    } as unknown as ConversationMessageDTO
    await emitTicketReplied(agentActor, baseTicket, richReply)
    const [, , , content] = dispatch.dispatchTicketReplied.mock.calls[0]
    expect(content).toContain('![Screenshot](https://cdn.example.com/shot.png)')
  })

  it('emitTicketNoteAdded fires ticket.note_added with the full note content and senderType agent', async () => {
    const note = {
      ...baseMessage,
      isInternal: true,
      content: 'Customer is a VIP; escalate to tier 2.',
    } as unknown as ConversationMessageDTO
    await emitTicketNoteAdded(agentActor, baseTicket, note)
    expect(dispatch.dispatchTicketNoteAdded).toHaveBeenCalledTimes(1)
    const [actorArg, ref, messageId, content, attachments, senderType] =
      dispatch.dispatchTicketNoteAdded.mock.calls[0]
    expect(actorArg).toMatchObject({ type: 'user', principalId: 'principal_a' })
    expect(ref).toMatchObject({ id: 'ticket_1', number: 42 })
    expect(messageId).toBe('conversation_message_1')
    expect(content).toBe('Customer is a VIP; escalate to tier 2.')
    expect(attachments).toBeNull()
    expect(senderType).toBe('agent')
  })

  it('writes a teammate mention in note and reply content as @Label, never its principal id', async () => {
    const message = {
      ...baseMessage,
      content: 'Over to [@ id="principal_01m98exay6e8h9qgfsgckp2crm" label="Quinn Johnson"].',
    } as unknown as ConversationMessageDTO
    await emitTicketNoteAdded(agentActor, baseTicket, { ...message, isInternal: true })
    await emitTicketReplied(agentActor, baseTicket, message)
    expect(dispatch.dispatchTicketNoteAdded.mock.calls[0][3]).toBe('Over to @Quinn Johnson.')
    expect(dispatch.dispatchTicketReplied.mock.calls[0][3]).toBe('Over to @Quinn Johnson.')
  })

  it('a dispatch failure never propagates from the reply/note helpers (fire-and-forget)', async () => {
    dispatch.dispatchTicketReplied.mockRejectedValueOnce(new Error('bus down'))
    dispatch.dispatchTicketNoteAdded.mockRejectedValueOnce(new Error('bus down'))
    await expect(emitTicketReplied(agentActor, baseTicket, baseMessage)).resolves.toBeUndefined()
    await expect(emitTicketNoteAdded(agentActor, baseTicket, baseMessage)).resolves.toBeUndefined()
  })

  it('emitTicketCreated does not also fire a reply or note event (creation is not a reply)', async () => {
    await emitTicketCreated(agentActor, baseTicket, { category: 'open', stage: 'received' })
    expect(dispatch.dispatchTicketReplied).not.toHaveBeenCalled()
    expect(dispatch.dispatchTicketNoteAdded).not.toHaveBeenCalled()
  })

  it('carries the registry ticketTypeId on created + status_changed payloads (Phase 4)', async () => {
    const typed = { ...baseTicket, ticketTypeId: 'ticket_type_bug' } as unknown as Ticket

    await emitTicketCreated(agentActor, typed, { category: 'open', stage: 'received' })
    const [, createdData] = dispatch.dispatchTicketCreated.mock.calls[0]
    expect(createdData.ticketTypeId).toBe('ticket_type_bug')

    await emitTicketStatusChanged(agentActor, typed, 'open', 'closed', 'resolved', 'received', null)
    const [, ref] = dispatch.dispatchTicketStatusChanged.mock.calls[0]
    expect(ref).toMatchObject({ ticketTypeId: 'ticket_type_bug' })
  })
})

describe('ticket.webhooks due date', () => {
  const due = new Date('2026-07-10T21:59:00.000Z')
  const previous = new Date('2026-07-08T21:59:00.000Z')

  it('ticketRef carries the due date as ISO, null when there is none', () => {
    expect(ticketRef(baseTicket).dueAt).toBeNull()
    const dated = { ...baseTicket, dueAt: due } as unknown as Ticket
    expect(ticketRef(dated).dueAt).toBe('2026-07-10T21:59:00.000Z')
  })

  it('emitTicketDueChanged sends the ref, title, new and previous due dates', async () => {
    const dated = { ...baseTicket, dueAt: due } as unknown as Ticket
    await emitTicketDueChanged(agentActor, dated, previous)
    expect(dispatch.dispatchTicketDueChanged).toHaveBeenCalledTimes(1)
    const [actorArg, ref, title, dueAt, previousDueAt] =
      dispatch.dispatchTicketDueChanged.mock.calls[0]
    expect(actorArg).toMatchObject({ type: 'user', principalId: 'principal_a' })
    expect(ref).toMatchObject({ id: 'ticket_1', dueAt: '2026-07-10T21:59:00.000Z' })
    expect(title).toBe('Cannot log in')
    expect(dueAt).toBe('2026-07-10T21:59:00.000Z')
    expect(previousDueAt).toBe('2026-07-08T21:59:00.000Z')
  })

  it('emitTicketDueChanged reports a cleared date as null, with the date it replaced', async () => {
    await emitTicketDueChanged(agentActor, baseTicket, previous)
    const [, ref, , dueAt, previousDueAt] = dispatch.dispatchTicketDueChanged.mock.calls[0]
    expect(ref.dueAt).toBeNull()
    expect(dueAt).toBeNull()
    expect(previousDueAt).toBe('2026-07-08T21:59:00.000Z')
  })

  it('emitTicketDueChanged swallows a dispatch failure (fire-and-forget)', async () => {
    dispatch.dispatchTicketDueChanged.mockRejectedValueOnce(new Error('bus down'))
    await expect(emitTicketDueChanged(agentActor, baseTicket, null)).resolves.toBeUndefined()
  })
})

describe('ticket.webhooks reply edit + delete emit helpers', () => {
  beforeEach(() => {
    Object.values(dispatch).forEach((m) => m.mockClear())
    ticketRows.rows = [baseTicket]
  })

  it('emitTicketReplyUpdated carries the new body in the ticket.replied shape plus editedAt', async () => {
    const edited = { ...baseMessage, content: 'Updated text' }
    await emitTicketReplyUpdated(
      agentActor,
      'ticket_1' as TicketId,
      edited,
      new Date('2026-07-05T00:00:00.000Z')
    )
    const [, ref, messageId, content, , senderType, title, , editedAt] =
      dispatch.dispatchTicketReplyUpdated.mock.calls[0]
    expect(ref).toMatchObject({ id: 'ticket_1' })
    expect(messageId).toBe('conversation_message_1')
    expect(content).toBe('Updated text')
    expect(senderType).toBe('agent')
    expect(title).toBe('Cannot log in')
    expect(editedAt).toBe('2026-07-05T00:00:00.000Z')
  })

  it('emitTicketReplyUpdated writes a teammate mention as @Label, never its principal id', async () => {
    const edited = {
      ...baseMessage,
      content: 'Over to [@ id="principal_01m98exay6e8h9qgfsgckp2crm" label="Quinn Johnson"].',
    } as unknown as ConversationMessageDTO
    await emitTicketReplyUpdated(agentActor, 'ticket_1' as TicketId, edited, new Date())
    expect(dispatch.dispatchTicketReplyUpdated.mock.calls[0][3]).toBe('Over to @Quinn Johnson.')
  })

  it('emitTicketReplyDeleted names the deleted reply and its side', async () => {
    await emitTicketReplyDeleted(
      agentActor,
      'ticket_1' as TicketId,
      'conversation_message_1',
      'visitor'
    )
    expect(dispatch.dispatchTicketReplyDeleted).toHaveBeenCalledWith(
      { type: 'user', principalId: 'principal_a' },
      expect.objectContaining({ id: 'ticket_1' }),
      'conversation_message_1',
      'visitor',
      'Cannot log in'
    )
  })

  it('announces nothing for a ticket that is gone', async () => {
    ticketRows.rows = []
    await emitTicketReplyUpdated(agentActor, 'ticket_1' as TicketId, baseMessage, new Date())
    await emitTicketReplyDeleted(
      agentActor,
      'ticket_1' as TicketId,
      'conversation_message_1',
      'agent'
    )
    expect(dispatch.dispatchTicketReplyUpdated).not.toHaveBeenCalled()
    expect(dispatch.dispatchTicketReplyDeleted).not.toHaveBeenCalled()
  })
})

describe('ticket.webhooks attachment emit helper', () => {
  beforeEach(() => {
    Object.values(dispatch).forEach((m) => m.mockClear())
    ticketRows.rows = [baseTicket]
  })

  it.each([
    ['added', 'ticket.attachment_added'],
    ['removed', 'ticket.attachment_removed'],
  ] as const)('a file %s on a sent reply fires %s with the file', async (change, type) => {
    const message = {
      id: 'conversation_message_1',
      senderType: 'visitor',
    } as unknown as ConversationMessage
    await emitTicketAttachmentChanged(change, agentActor, 'ticket_1' as TicketId, message, {
      url: 'https://cdn.example/report.pdf',
      name: 'report.pdf',
      contentType: 'application/pdf',
      size: 120,
    })
    const [firedType, , ref, messageId, senderType, title, attachment] =
      dispatch.dispatchTicketAttachmentChanged.mock.calls[0]
    expect(firedType).toBe(type)
    expect(ref).toMatchObject({ id: 'ticket_1' })
    expect(messageId).toBe('conversation_message_1')
    expect(senderType).toBe('visitor')
    expect(title).toBe('Cannot log in')
    expect(attachment).toMatchObject({
      name: 'report.pdf',
      contentType: 'application/pdf',
      size: 120,
    })
  })
})

describe('ticket.external_status_changed (API-91)', () => {
  /** A transaction that returns `ticket` for the row lock and nothing else. */
  function txFor(ticket: Ticket) {
    return {
      select: () => ({ from: () => ({ where: () => ({ for: async () => [ticket] }) }) }),
    } as never
  }

  beforeEach(() => {
    emit.mockClear()
    emitTicketSystemMessage.mockClear()
  })

  it.each([
    ['closed' as const, 'Done'],
    ['reopened' as const, 'Todo'],
  ])(
    'the external status sync emits it with integration, display id, URL, status and the %s transition',
    async (transition, externalStatus) => {
      await applySyncedTicketStatus(
        txFor(baseTicket),
        baseTicket.id as never,
        null,
        'principal_sync' as PrincipalId,
        {
          integrationType: 'github',
          externalDisplayId: '#77',
          externalUrl: 'https://github.com/acme/app/issues/77',
          externalStatus,
          transition,
          deliveryKey: `delivery-${transition}`,
        }
      )
      expect(emit).toHaveBeenCalledTimes(1)
      const [, definition, input] = emit.mock.calls[0]
      expect(definition).toBe(ticketExternalStatusChanged)
      expect(input).toMatchObject({
        entityId: 'ticket_1',
        actor: { type: 'service', id: 'principal_sync' },
        payload: {
          ticket: { id: 'ticket_1', number: 42, type: 'customer' },
          title: 'Cannot log in',
          integrationType: 'github',
          externalDisplayId: '#77',
          externalUrl: 'https://github.com/acme/app/issues/77',
          externalStatus,
          transition,
        },
      })
      // The thread notice names the integration and the transition.
      expect(emitTicketSystemMessage.mock.calls[0][2]).toBe(`GitHub issue #77 was ${transition}`)
    }
  )

  it('a status move with no closed or reopened transition emits a null transition', async () => {
    await applySyncedTicketStatus(
      txFor(baseTicket),
      baseTicket.id as never,
      null,
      'principal_sync' as PrincipalId,
      {
        integrationType: 'github',
        externalDisplayId: '#78',
        externalUrl: null,
        externalStatus: 'In review',
        transition: null,
        deliveryKey: 'delivery-move',
      }
    )
    expect(emit.mock.calls[0][2].payload).toMatchObject({
      externalStatus: 'In review',
      transition: null,
    })
    expect(emitTicketSystemMessage.mock.calls[0][2]).toBe('GitHub issue #78 moved to "In review"')
  })

  it('a sync with no external change emits nothing', async () => {
    await applySyncedTicketStatus(
      txFor(baseTicket),
      baseTicket.id as never,
      null,
      'principal_sync' as PrincipalId
    )
    expect(emit).not.toHaveBeenCalled()
  })
})
