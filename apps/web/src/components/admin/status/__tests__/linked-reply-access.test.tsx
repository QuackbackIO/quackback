// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { StatusIncidentLinkSection } from '@/components/admin/inbox/status-incident-link'
import { LinkedConversations } from '../incidents/linked-conversations'

const state = vi.hoisted(() => ({ held: new Set<string>(), resolved: false, cached: false }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (permission: string) => state.held.has(permission),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}))
vi.mock('@/components/ui/local-date', () => ({ useLocalDateFormatter: () => vi.fn() }))
vi.mock('@/components/ui/popover', () => ({
  Popover: () => null,
  PopoverContent: () => null,
  PopoverTrigger: () => null,
}))
vi.mock('@/lib/server/functions/conversation', () => ({ listConversationsFn: vi.fn() }))
vi.mock('@/lib/client/queries/status-links', () => ({
  statusLinkQueries: {
    incident: () => ({ kind: 'incident' }),
    conversation: () => ({ kind: 'conversation' }),
    search: () => ({}),
  },
  useSetLinkedReply: () => ({}),
  useRetryLinkedReplies: () => ({}),
  useLinkConversationToIncident: () => ({}),
  useUnlinkConversationFromIncident: () => ({}),
}))
vi.mock('../incidents/linked-labels', () => ({
  linkedCountLabel: () => '',
  linkedTargetStatus: () => null,
  linkedTargetWhen: () => '',
  linkedTargetName: () => 'Test incident',
  replyStateLabel: () => '',
  linkRefusalLabel: () => '',
  waitingLabel: () => '',
  isWaiting: (s: string) => s === 'pending',
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ kind, enabled }: { kind?: string; enabled?: boolean }) => {
    if (!kind || (enabled === false && !state.cached)) return { data: undefined }
    const target = {
      id: 'incident',
      end: state.resolved ? 'resolved' : null,
      reply: { body: 'Saved reply' },
      linkedCount: 2,
    }
    const link = {
      target,
      conversationId: 'one',
      linkId: 'link',
      replyState: state.resolved ? 'failed' : 'pending',
    }
    return {
      data:
        kind === 'incident'
          ? { target, conversations: [link], hiddenCount: 1, repliedCount: 0 }
          : link,
    }
  },
}))
const show = (view: 'inbox' | 'incident') =>
  render(
    <IntlProvider locale="en">
      {view === 'inbox' ? (
        <StatusIncidentLinkSection conversationId={createId('conversation')} visible />
      ) : (
        <LinkedConversations targetId="incident" compact />
      )}
    </IntlProvider>
  )
beforeEach(() => {
  state.cached = false
  state.resolved = false
  state.held = new Set([P.STATUS_PAGE_PUBLISH, P.CONVERSATION_REPLY, P.CONVERSATION_VIEW])
})
afterEach(cleanup)

describe('a planned reply applies to every linked conversation', () => {
  it.each(['incident', 'inbox'] as const)(
    'hides a cached %s reply after status publishing access is removed',
    (view) => {
      state.cached = true
      state.held.add(P.CONVERSATION_VIEW_ALL)
      state.held.delete(P.STATUS_PAGE_PUBLISH)
      const { container } = show(view)
      expect(container.childElementCount).toBe(0)
    }
  )
  it('requires the base conversation view permission to read a cached link in the inbox', () => {
    state.cached = true
    state.held.add(P.CONVERSATION_VIEW_ALL)
    state.held.delete(P.CONVERSATION_VIEW)
    const { container } = show('inbox')
    expect(container.childElementCount).toBe(0)
  })
  it.each(['incident', 'inbox'] as const)(
    'keeps a limited responder’s own link available but the shared reply read-only in %s',
    (view) => {
      show(view)
      const field = screen.getByRole('textbox') as HTMLTextAreaElement
      expect(field.readOnly).toBe(true)
      expect(field.value).toBe('Saved reply')
      expect(screen.getByText(/view all conversations/i)).toBeTruthy()
      expect(screen.getByRole('button', { name: /unlink/i })).toBeTruthy()
    }
  )
  it.each(['incident', 'inbox'] as const)(
    'allows a responder with full visibility to edit in %s',
    (view) => {
      state.held.add(P.CONVERSATION_VIEW_ALL)
      show(view)
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(false)
      expect(screen.queryByText(/view all conversations/i)).toBeNull()
    }
  )
  it('withholds retry on a resolved incident without visibility of all conversations', () => {
    state.resolved = true
    show('incident')
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull()
    expect(screen.getByText(/view all conversations/i)).toBeTruthy()
  })
  it('offers retry after resolution to a responder with full visibility', () => {
    state.resolved = true
    state.held.add(P.CONVERSATION_VIEW_ALL)
    show('incident')
    expect(screen.getByRole('button', { name: /retry/i })).toBeTruthy()
  })
  it('also requires reply access and does not suggest a visibility grant would be enough', () => {
    state.held.add(P.CONVERSATION_VIEW_ALL)
    state.held.delete(P.CONVERSATION_REPLY)
    show('incident')
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: /unlink/i })).toBeNull()
    expect(screen.queryByText(/view all conversations/i)).toBeNull()
  })
})
