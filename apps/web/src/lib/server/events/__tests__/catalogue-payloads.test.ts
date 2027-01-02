import { describe, it, expect } from 'vitest'
import { EVENT_TYPES } from '../types'
import { P } from '../catalogue/payloads'
import { getEventDefinition } from '../catalogue'

/**
 * WO-5 — the catalogue payloads are precise (not the WO-2 skeleton). Every
 * EVENT_TYPES member has a hardened schema, and representative fixtures parse
 * while malformed ones are rejected.
 */
describe('catalogue payloads (WO-5)', () => {
  it('has a precise schema for every EVENT_TYPES member (nothing left on the skeleton)', () => {
    const hardened = new Set(Object.keys(P))
    const missing = EVENT_TYPES.filter((t) => !hardened.has(t))
    expect(missing).toEqual([])
  })

  it('post.status_changed validates its fixture and rejects a bad one', () => {
    const def = getEventDefinition('post.status_changed')!
    const good = {
      post: { id: 'post_x', title: 'T', boardId: 'board_x', boardSlug: 'b' },
      previousStatus: 'open',
      newStatus: 'done',
    }
    expect(def.payload.parse(good)).toMatchObject({ newStatus: 'done' })
    expect(() => def.payload.parse({ post: { id: 'post_x' } })).toThrow()
  })

  it('ticket.replied validates attachments + senderType enum', () => {
    const def = getEventDefinition('ticket.replied')!
    const good = {
      ticket: { id: 'ticket_x', number: 12, type: 'customer', priority: 'high' },
      messageId: 'conversation_msg_x',
      content: 'hi',
      attachments: [{ name: 'a.png', url: 'https://x/a.png', contentType: 'image/png', size: 10 }],
      senderType: 'agent',
      title: 'Cannot log in',
      authorName: 'Sarah',
      requesterPrincipalId: 'principal_requester',
    }
    expect(def.payload.parse(good)).toMatchObject({ senderType: 'agent' })
    expect(() => def.payload.parse({ ...good, senderType: 'robot' })).toThrow()
  })

  it('keeps the attachments a post or a comment carries, and takes payloads from before they existed', () => {
    const attachments = [
      {
        fileId: 'file_x',
        name: 'a.txt',
        contentType: 'text/plain',
        size: 3,
        family: 'text',
        url: '/api/files/comment/post_comment_x/file_x',
      },
    ]
    const post = { id: 'post_x', title: 'T', boardId: 'board_x', boardSlug: 'b' }
    for (const type of ['comment.created', 'comment.updated'] as const) {
      const def = getEventDefinition(type)!
      const parsed = def.payload.parse({ comment: { id: 'c', content: 'hi', attachments }, post })
      expect(parsed, type).toMatchObject({ comment: { attachments } })
      expect(() => def.payload.parse({ comment: { id: 'c', content: 'hi' }, post })).not.toThrow()
    }
    // Both update events say what changed and carry the files.
    expect(
      getEventDefinition('comment.updated')!.payload.parse({
        comment: { id: 'c', content: 'hi', attachments },
        post,
        changedFields: ['attachments'],
      })
    ).toMatchObject({ changedFields: ['attachments'] })
    const updated = getEventDefinition('post.updated')!
    expect(
      updated.payload.parse({ post: { ...post, attachments }, changedFields: ['attachments'] })
    ).toMatchObject({ post: { attachments }, changedFields: ['attachments'] })
    expect(() => updated.payload.parse({ post, changedFields: ['title'] })).not.toThrow()
    const created = getEventDefinition('post.created')!
    const data = { ...post, content: 'c', voteCount: 1 }
    expect(created.payload.parse({ post: { ...data, attachments } })).toMatchObject({
      post: { attachments },
    })
    expect(() => created.payload.parse({ post: data })).not.toThrow()
    expect(() =>
      created.payload.parse({ post: { ...data, attachments: [{ name: 'no id' }] } })
    ).toThrow()
  })

  it('tolerates extra fields on a real event (loose top-level object)', () => {
    const def = getEventDefinition('conversation.created')!
    const withExtra = {
      conversation: { id: 'conversation_x', status: 'open', channel: 'email', priority: 'none' },
      subject: 'hello',
      visitorEmail: null,
      unexpectedFutureField: 42,
    }
    expect(() => def.payload.parse(withExtra)).not.toThrow()
  })
})

it('ticket.updated requires a ticket category and at least one change', () => {
  const schema = getEventDefinition('ticket.updated')!.payload
  const ticket = { id: 'ticket_x', number: 1, type: 'customer', ticketTypeId: null }
  const changedBy = { source: 'customer', principalId: 'principal_x' }
  const changes = {
    'workspace.tier': {
      source: 'workspace',
      key: 'tier',
      type: 'text',
      label: 'Tier',
      from: null,
      to: 'High',
    },
  }
  expect(schema.safeParse({ ticket, changedBy, changes }).success).toBe(true)
  expect(
    schema.safeParse({ ticket: { ...ticket, type: 'unknown' }, changedBy, changes }).success
  ).toBe(false)
  expect(schema.safeParse({ ticket, changedBy, changes: {} }).success).toBe(false)
})
