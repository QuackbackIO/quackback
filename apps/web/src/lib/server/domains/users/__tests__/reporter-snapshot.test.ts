/**
 * Reporter snapshot: user attributes copied onto a new conversation (as
 * workflow-sourced attribute envelopes) and onto a widget post's metadata
 * (server values only; the client cannot supply snapshot keys).
 */
import { describe, expect, it, vi } from 'vitest'

// The pure functions never touch the database; the module still imports it.
vi.mock('@/lib/server/db', () => ({ db: {} }))
vi.mock('@/lib/server/events/dispatch', () => ({
  dispatchConversationAttributeChanged: vi.fn(),
}))

import {
  conversationSnapshotAttributes,
  pickPostSnapshot,
  postSnapshotMetadata,
} from '../reporter-snapshot'

const TARGETS = [
  { key: 'ipc_cafe_id', fieldType: 'text', options: null },
  { key: 'ipc_cafe_name', fieldType: 'text', options: null },
  { key: 'ipc_station', fieldType: 'text', options: null },
  { key: 'ipc_seen_at', fieldType: 'date', options: null },
]
const AT = new Date('2026-11-30T03:00:00.000Z')
const METADATA = JSON.stringify({
  ipc_cafe_id: 'cafe_1',
  ipc_cafe_name: 'Branch One',
  ipc_station: 'PC-07',
  ipc_seen_at: '2026-11-30T02:59:00.000Z',
  plan: 'pro',
  _externalUserId: 'u_1',
})

describe('conversationSnapshotAttributes', () => {
  it('wraps each target value the person has in a workflow envelope', () => {
    expect(conversationSnapshotAttributes(METADATA, TARGETS, AT)).toEqual({
      ipc_cafe_id: { v: 'cafe_1', src: 'workflow', at: AT.toISOString() },
      ipc_cafe_name: { v: 'Branch One', src: 'workflow', at: AT.toISOString() },
      ipc_station: { v: 'PC-07', src: 'workflow', at: AT.toISOString() },
      ipc_seen_at: { v: '2026-11-30T02:59:00.000Z', src: 'workflow', at: AT.toISOString() },
    })
  })

  it('copies only target keys, and nothing without targets or metadata', () => {
    const out = conversationSnapshotAttributes(METADATA, TARGETS, AT)
    expect(out).not.toHaveProperty('plan')
    expect(out).not.toHaveProperty('_externalUserId')
    expect(conversationSnapshotAttributes(METADATA, [], AT)).toEqual({})
    expect(conversationSnapshotAttributes(null, TARGETS, AT)).toEqual({})
  })

  it('skips a value the conversation attribute cannot hold', () => {
    const out = conversationSnapshotAttributes(
      JSON.stringify({ ipc_seen_at: 'not a date', ipc_station: 'PC-07' }),
      TARGETS,
      AT
    )
    expect(Object.keys(out)).toEqual(['ipc_station'])
  })
})

describe('postSnapshotMetadata', () => {
  it("adds the author's values and keeps the client's other keys", () => {
    expect(postSnapshotMetadata({ page: '/help' }, METADATA, TARGETS)).toEqual({
      ipc_cafe_id: 'cafe_1',
      ipc_cafe_name: 'Branch One',
      ipc_station: 'PC-07',
      ipc_seen_at: '2026-11-30T02:59:00.000Z',
      page: '/help',
    })
  })

  it('lets the server value win over a client-sent one', () => {
    const out = postSnapshotMetadata({ ipc_station: 'PC-99' }, METADATA, TARGETS)
    expect(out?.ipc_station).toBe('PC-07')
  })

  it('drops client-sent snapshot keys the author has no value for (no forging)', () => {
    const out = postSnapshotMetadata(
      { ipc_cafe_name: 'Forged Branch', ipc_station: 'PC-99', page: '/help' },
      null,
      TARGETS
    )
    expect(out).toEqual({ page: '/help' })
  })

  it('leaves the metadata alone when no snapshot keys are defined', () => {
    const client = { ipc_station: 'PC-99' }
    expect(postSnapshotMetadata(client, METADATA, [])).toBe(client)
    expect(postSnapshotMetadata(undefined, null, TARGETS)).toBeUndefined()
  })
})

describe('pickPostSnapshot', () => {
  it('returns only the snapshot keys of the widget metadata', () => {
    expect(
      pickPostSnapshot({ ipc_station: 'PC-07', source: 'live_chat', page: '/help' }, TARGETS)
    ).toEqual({ ipc_station: 'PC-07' })
  })

  it('is null when the post carries no snapshot', () => {
    expect(pickPostSnapshot({ page: '/help' }, TARGETS)).toBeNull()
    expect(pickPostSnapshot(null, TARGETS)).toBeNull()
    expect(pickPostSnapshot({ ipc_station: 'PC-07' }, [])).toBeNull()
  })
})
