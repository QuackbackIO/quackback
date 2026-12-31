// @vitest-environment happy-dom
/**
 * AgentMessageBubble's P2-D.1 inbox-translation display: absent `translation`
 * prop is a pure pin (zero behavior change when the feature is inactive);
 * present, it renders the translated text by default with a "Show original"
 * toggle, flips to the original on click, and reads "Show translation" once
 * showing the original.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { AgentMessageBubble } from '../message-bubble'
import { VisitorMessageBubble } from '../visitor-message-bubble'
import de from '@/locales/de.json'
import { canDeleteAgentMessage, canEditAgentMessage } from '../message-edit'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import type { AgentConversationMessageDTO } from '@/lib/shared/conversation/types'

afterEach(cleanup)

function baseMessage(over: Partial<AgentConversationMessageDTO> = {}): AgentConversationMessageDTO {
  return {
    id: 'conversation_msg_1' as AgentConversationMessageDTO['id'],
    conversationId: 'conversation_1' as AgentConversationMessageDTO['conversationId'],
    ticketId: null,
    senderType: 'visitor',
    content: 'Bonjour, mon colis est en retard.',
    createdAt: '2026-07-01T00:00:00.000Z',
    author: { principalId: 'principal_v' as never, displayName: 'Vic', avatarUrl: null },
    attachments: [],
    citations: [],
    isAssistant: false,
    isInternal: false,
    contentJson: null,
    viaEmail: false,
    systemEvent: null,
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: null,
    ...over,
  }
}

describe('AgentMessageBubble — edited mark', () => {
  it('shows a small (edited) note after the time once the body has been edited', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          editedAt: '2026-07-01T01:00:00.000Z',
        })}
      />
    )
    expect(screen.getByText('(edited)')).toBeInTheDocument()
    expect(screen.getByTitle(/^Edited /)).toBeInTheDocument()
  })

  it("words the mark in the teammate's language", () => {
    render(
      <IntlProvider locale="de" messages={de as Record<string, string>}>
        <AgentMessageBubble
          message={baseMessage({ senderType: 'agent', editedAt: '2026-07-01T01:00:00.000Z' })}
        />
      </IntlProvider>
    )
    expect(screen.getByText('(bearbeitet)')).toBeInTheDocument()
    expect(screen.queryByText('(edited)')).not.toBeInTheDocument()
  })

  it('omits the note on a message that was never edited', () => {
    render(<AgentMessageBubble message={baseMessage()} />)
    expect(screen.queryByText('(edited)')).not.toBeInTheDocument()
  })

  it('renders the visitor-side mark from the localized label it is given', () => {
    render(
      <VisitorMessageBubble side="peer" content="Hi" time="10:00" editedLabel="(bearbeitet)" />
    )
    expect(screen.getByText('(bearbeitet)')).toBeInTheDocument()
    cleanup()
    render(<VisitorMessageBubble side="peer" content="Hi" time="10:00" />)
    expect(screen.queryByText('(edited)')).not.toBeInTheDocument()
  })

  it('opens an inline editor from the message menu', () => {
    const onEdit = vi.fn(async () => {})
    render(
      <AgentMessageBubble
        canEdit
        onEdit={onEdit}
        message={baseMessage({
          senderType: 'agent',
          content: 'Hello there',
          author: { principalId: 'principal_me' as never, displayName: 'James', avatarUrl: null },
        })}
      />
    )
    fireEvent.click(screen.getByLabelText('More actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit message' }))
    expect(screen.getByTestId('message-edit-form')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('message-edit-form')).not.toBeInTheDocument()
    expect(screen.getByText('Hello there')).toBeInTheDocument()
  })

  it("offers Edit message only for the author's own ordinary message", () => {
    const own = baseMessage({
      senderType: 'agent',
      author: { principalId: 'principal_me' as never, displayName: 'James', avatarUrl: null },
    })
    const all = new Set(Object.values(PERMISSIONS))
    expect(canEditAgentMessage(own, 'principal_me', all)).toBe(true)
    expect(canEditAgentMessage(own, 'principal_other', all)).toBe(false)
    expect(canEditAgentMessage({ ...own, isAssistant: true }, 'principal_me', all)).toBe(false)
    expect(canEditAgentMessage({ ...own, senderType: 'system' }, 'principal_me', all)).toBe(false)
    // A teammate who wrote as a customer does not get to edit that row.
    expect(canEditAgentMessage({ ...own, senderType: 'visitor' }, 'principal_me', all)).toBe(false)
    expect(
      canEditAgentMessage(
        { ...own, block: { kind: 'buttons', prompt: 'Pick', options: [] } as never },
        'principal_me',
        all
      )
    ).toBe(false)
  })

  it('hides Edit message without the permission that writes that kind of message', () => {
    const own = baseMessage({
      senderType: 'agent',
      author: { principalId: 'principal_me' as never, displayName: 'James', avatarUrl: null },
    })
    const ticketReply = { ...own, conversationId: null, ticketId: 'ticket_1' as never }
    const note = { ...own, isInternal: true }
    const only = (key: PermissionKey) => new Set([key])
    expect(canEditAgentMessage(ticketReply, 'principal_me', only(PERMISSIONS.TICKET_REPLY))).toBe(
      true
    )
    expect(
      canEditAgentMessage(ticketReply, 'principal_me', only(PERMISSIONS.CONVERSATION_REPLY))
    ).toBe(false)
    expect(canEditAgentMessage(note, 'principal_me', only(PERMISSIONS.CONVERSATION_NOTE))).toBe(
      true
    )
    expect(canEditAgentMessage(note, 'principal_me', only(PERMISSIONS.CONVERSATION_REPLY))).toBe(
      false
    )
  })
})

describe('canDeleteAgentMessage', () => {
  const own = baseMessage({
    senderType: 'agent',
    author: { principalId: 'principal_me' as never, displayName: 'James', avatarUrl: null },
  })
  const replier = new Set<PermissionKey>([PERMISSIONS.CONVERSATION_REPLY])
  const moderator = new Set<PermissionKey>([PERMISSIONS.CONVERSATION_MANAGE])

  it('offers Delete on your own agent message', () => {
    expect(canDeleteAgentMessage(own, 'principal_me', replier)).toBe(true)
    expect(canDeleteAgentMessage(own, 'principal_other', replier)).toBe(false)
    expect(canDeleteAgentMessage(baseMessage(), 'principal_v', replier)).toBe(false)
  })

  it("offers Delete on anyone's message to a moderator, never on a system line", () => {
    expect(canDeleteAgentMessage(own, 'principal_other', moderator)).toBe(true)
    expect(canDeleteAgentMessage(baseMessage(), 'principal_other', moderator)).toBe(true)
    expect(
      canDeleteAgentMessage({ ...own, senderType: 'system' }, 'principal_other', moderator)
    ).toBe(false)
  })

  it('hides Delete in the menu unless allowed', () => {
    const { unmount } = render(<AgentMessageBubble message={own} />)
    fireEvent.click(screen.getByLabelText('More actions'))
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
    unmount()
    render(<AgentMessageBubble message={own} canDelete />)
    fireEvent.click(screen.getByLabelText('More actions'))
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
  })
})

describe('AgentMessageBubble — inbox translation (P2-D.1)', () => {
  it('renders the plain content with no toggle when translation is absent (pin: unchanged default)', () => {
    render(<AgentMessageBubble message={baseMessage()} />)
    expect(screen.getByText('Bonjour, mon colis est en retard.')).toBeInTheDocument()
    expect(screen.queryByText(/Translated from/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Show original/)).not.toBeInTheDocument()
  })

  it('shows the translated text by default with a "Translated from … Show original" toggle', () => {
    const onToggleOriginal = () => {}
    render(
      <AgentMessageBubble
        message={baseMessage()}
        translation={{
          label: 'Translated from French',
          translatedContent: 'Hello, my package is late.',
          originalContent: 'Bonjour, mon colis est en retard.',
          showingOriginal: false,
          onToggleOriginal,
        }}
      />
    )
    expect(screen.getByText('Hello, my package is late.')).toBeInTheDocument()
    expect(screen.queryByText('Bonjour, mon colis est en retard.')).not.toBeInTheDocument()
    expect(screen.getByText('Translated from French · Show original')).toBeInTheDocument()
  })

  it('clicking the toggle calls onToggleOriginal', () => {
    let toggled = false
    render(
      <AgentMessageBubble
        message={baseMessage()}
        translation={{
          label: 'Translated from French',
          translatedContent: 'Hello, my package is late.',
          originalContent: 'Bonjour, mon colis est en retard.',
          showingOriginal: false,
          onToggleOriginal: () => {
            toggled = true
          },
        }}
      />
    )
    fireEvent.click(screen.getByText('Translated from French · Show original'))
    expect(toggled).toBe(true)
  })

  it('shows the original content and "Show translation" once toggled', () => {
    render(
      <AgentMessageBubble
        message={baseMessage()}
        translation={{
          label: 'Translated from French',
          translatedContent: 'Hello, my package is late.',
          originalContent: 'Bonjour, mon colis est en retard.',
          showingOriginal: true,
          onToggleOriginal: () => {},
        }}
      />
    )
    expect(screen.getByText('Bonjour, mon colis est en retard.')).toBeInTheDocument()
    expect(screen.queryByText('Hello, my package is late.')).not.toBeInTheDocument()
    expect(screen.getByText('Show translation')).toBeInTheDocument()
  })

  it('renders an outgoing translated reply\'s "Translated to …" toggle', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({ senderType: 'agent', content: 'Bonjour, comment puis-je aider?' })}
        translation={{
          label: 'Translated to French',
          translatedContent: null,
          originalContent: 'Hi, how can I help?',
          showingOriginal: false,
          onToggleOriginal: () => {},
        }}
      />
    )
    expect(screen.getByText('Bonjour, comment puis-je aider?')).toBeInTheDocument()
    expect(screen.getByText('Translated to French · Show original')).toBeInTheDocument()
  })
})

describe('AgentMessageBubble — a formatted customer message shown translated', () => {
  const message = baseMessage({
    content: 'Bonjour',
    contentJson: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Bonjour', marks: [{ type: 'bold' }] }],
        },
      ],
    },
  })
  const display = (showingOriginal: boolean) => ({
    label: 'Translated from French',
    translatedContent: 'Hello',
    originalContent: null,
    showingOriginal,
    onToggleOriginal: () => {},
  })

  it('shows the translation in place of its body', () => {
    render(<AgentMessageBubble message={message} translation={display(false)} />)
    expect(screen.getByText('Hello')).toBeInTheDocument()
    expect(screen.queryByText('Bonjour')).not.toBeInTheDocument()
    expect(screen.getByText('Translated from French · Show original')).toBeInTheDocument()
  })

  it('shows the original as it was written', () => {
    render(<AgentMessageBubble message={message} translation={display(true)} />)
    expect(screen.getByText('Bonjour').tagName).toBe('STRONG')
    expect(screen.getByText('Show translation')).toBeInTheDocument()
  })
})

describe('AgentMessageBubble — a workflow message sent translated', () => {
  const sent = baseMessage({
    senderType: 'agent',
    isAssistant: true,
    content: 'Comment pouvons-nous aider ?',
    contentJson: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Comment pouvons-nous aider ?' }] },
      ],
    },
  })
  const display = (showingOriginal: boolean) => ({
    label: 'Translated to French',
    translatedContent: null,
    originalContent: 'How can we help?',
    showingOriginal,
    onToggleOriginal: () => {},
  })

  it('shows its rich body as sent, with the toggle', () => {
    render(<AgentMessageBubble message={sent} translation={display(false)} />)
    expect(screen.getByText('Comment pouvons-nous aider ?')).toBeInTheDocument()
    expect(screen.getByText('Translated to French · Show original')).toBeInTheDocument()
  })

  it('shows the original in place of the rich body once toggled', () => {
    render(<AgentMessageBubble message={sent} translation={display(true)} />)
    expect(screen.getByText('How can we help?')).toBeInTheDocument()
    expect(screen.queryByText('Comment pouvons-nous aider ?')).not.toBeInTheDocument()
    expect(screen.getByText('Show translation')).toBeInTheDocument()
  })
})

describe('AgentMessageBubble — channel delivery ticks', () => {
  it('shows a sending tick on a pending GitHub reply', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          content: 'the fix is out',
          channelDelivery: { status: 'pending', channel: 'github', at: '2026-08-29T12:00:00.000Z' },
        })}
      />
    )
    expect(screen.getByLabelText('Sending to GitHub')).toBeInTheDocument()
  })

  it('shows a sent tick once GitHub accepted the comment', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          content: 'the fix is out',
          channelDelivery: {
            status: 'sent',
            channel: 'github',
            at: '2026-08-29T12:00:01.000Z',
            externalId: '444',
          },
        })}
      />
    )
    expect(screen.getByLabelText('Sent to GitHub')).toBeInTheDocument()
  })

  it('shows the failure reason when the comment did not land', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          content: 'the fix is out',
          channelDelivery: {
            status: 'failed',
            channel: 'github',
            at: '2026-08-29T12:00:01.000Z',
            error: 'GitHub is not connected.',
          },
        })}
      />
    )
    expect(screen.getByLabelText('GitHub is not connected.')).toBeInTheDocument()
  })

  it('does not show ticks on visitor messages or notes', () => {
    const { rerender } = render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'visitor',
          channelDelivery: { status: 'sent', channel: 'github', at: 't' },
        })}
      />
    )
    expect(screen.queryByLabelText('Sent to GitHub')).not.toBeInTheDocument()
    rerender(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          isInternal: true,
          content: 'internal',
          channelDelivery: { status: 'pending', channel: 'github', at: 't' },
        })}
      />
    )
    expect(screen.queryByLabelText('Sending to GitHub')).not.toBeInTheDocument()
  })

  it('exposes a retry control only on a failed GitHub send', () => {
    const onRetry = vi.fn()
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          content: 'the fix is out',
          channelDelivery: {
            status: 'failed',
            channel: 'github',
            at: '2026-08-29T12:00:01.000Z',
            error: 'GitHub is not connected.',
          },
        })}
        onRetryChannelDelivery={onRetry}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'GitHub is not connected. Retry' }))
    expect(onRetry).toHaveBeenCalledWith('conversation_msg_1')
  })

  it('does not expose retry on a sent GitHub tick', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          senderType: 'agent',
          content: 'the fix is out',
          channelDelivery: {
            status: 'sent',
            channel: 'github',
            at: '2026-08-29T12:00:01.000Z',
            externalId: '444',
          },
        })}
        onRetryChannelDelivery={vi.fn()}
      />
    )
    expect(screen.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Sent to GitHub')).toBeInTheDocument()
  })
})

describe('AgentMessageBubble — pair-thread provenance (convergence Phase 2)', () => {
  it('labels a legacy ticket-parented row "via ticket thread" in a pair view', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          conversationId: null,
          ticketId: 'ticket_1' as AgentConversationMessageDTO['ticketId'],
        })}
        ticketProvenance
      />
    )
    expect(screen.getByText('· via ticket thread')).toBeInTheDocument()
  })

  it('never labels a conversation-parented row, even in a pair view', () => {
    render(<AgentMessageBubble message={baseMessage()} ticketProvenance />)
    expect(screen.queryByText(/via ticket thread/)).not.toBeInTheDocument()
  })

  it('never labels without the pair-view flag (a standalone ticket thread stays clean)', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          conversationId: null,
          ticketId: 'ticket_1' as AgentConversationMessageDTO['ticketId'],
        })}
      />
    )
    expect(screen.queryByText(/via ticket thread/)).not.toBeInTheDocument()
  })

  it('never labels an internal note (its own "Internal note" marker says what it is)', () => {
    render(
      <AgentMessageBubble
        message={baseMessage({
          conversationId: null,
          ticketId: 'ticket_1' as AgentConversationMessageDTO['ticketId'],
          senderType: 'agent',
          isInternal: true,
        })}
        ticketProvenance
      />
    )
    expect(screen.getByText('Internal note')).toBeInTheDocument()
    expect(screen.queryByText(/via ticket thread/)).not.toBeInTheDocument()
  })
})

describe('AgentMessageBubble — note attachments', () => {
  const pdfAttachment = {
    url: '/f/plan.pdf',
    name: 'plan.pdf',
    contentType: 'application/pdf',
    size: 10,
    family: 'pdf' as const,
  }

  it("gives an internal note's attachments the note's amber border treatment", () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <AgentMessageBubble
          message={baseMessage({
            senderType: 'agent',
            isInternal: true,
            attachments: [pdfAttachment],
          })}
        />
      </IntlProvider>
    )
    const card = screen.getByLabelText('Open plan.pdf, PDF, 10 B')
    expect(card.className).toContain('border-amber-400/30')
  })

  it("leaves a regular reply's attachments without the amber treatment", () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <AgentMessageBubble
          message={baseMessage({
            senderType: 'agent',
            isInternal: false,
            attachments: [pdfAttachment],
          })}
        />
      </IntlProvider>
    )
    const card = screen.getByLabelText('Open plan.pdf, PDF, 10 B')
    expect(card.className).not.toContain('amber')
  })
})

describe('AgentMessageBubble — via API mark', () => {
  function renderAgentMessage(author: AgentConversationMessageDTO['author']) {
    render(
      <IntlProvider locale="en" messages={{}}>
        <AgentMessageBubble
          message={baseMessage({ senderType: 'agent', content: 'Your order shipped.', author })}
        />
      </IntlProvider>
    )
  }

  it('marks a message a workspace API key wrote under its own name', () => {
    renderAgentMessage({
      principalId: 'principal_key' as never,
      displayName: 'Order sync',
      avatarUrl: null,
      viaApi: true,
    })
    expect(screen.getByText('Order sync')).toBeInTheDocument()
    expect(screen.getByText('via API')).toBeInTheDocument()
  })

  it('leaves a personal key that shows its creator unmarked', () => {
    // The server shows the creator's name and sets no mark for such a key.
    renderAgentMessage({
      principalId: 'principal_key' as never,
      displayName: 'Alex Rivera',
      avatarUrl: null,
    })
    expect(screen.getByText('Alex Rivera')).toBeInTheDocument()
    expect(screen.queryByText('via API')).not.toBeInTheDocument()
  })

  it('leaves a teammate reply unmarked', () => {
    renderAgentMessage({ principalId: 'principal_a' as never, displayName: 'Sam', avatarUrl: null })
    expect(screen.getByText('Sam')).toBeInTheDocument()
    expect(screen.queryByText('via API')).not.toBeInTheDocument()
  })
})

describe('AgentMessageBubble — Improve answer', () => {
  const aiReply = baseMessage({
    senderType: 'agent',
    isAssistant: true,
    content: 'Refunds take 5 days.',
  })

  it('offers Improve answer in the menu when the host wires it, and hands back the reply', () => {
    const onImproveAnswer = vi.fn()
    render(
      <IntlProvider locale="en">
        <AgentMessageBubble message={aiReply} onImproveAnswer={onImproveAnswer} />
      </IntlProvider>
    )
    fireEvent.click(screen.getByLabelText('More actions'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Improve answer' }))
    expect(onImproveAnswer).toHaveBeenCalledWith(aiReply)
  })

  it('has no Improve answer without the handler', () => {
    render(<AgentMessageBubble message={aiReply} />)
    fireEvent.click(screen.getByLabelText('More actions'))
    expect(screen.queryByRole('menuitem', { name: 'Improve answer' })).not.toBeInTheDocument()
  })
})
