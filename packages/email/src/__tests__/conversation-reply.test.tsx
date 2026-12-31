import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { ConversationReplyEmail } from '../templates/conversation-reply'
import { DEFAULT_LOGO_URL } from '../templates/shared-styles'

describe('ConversationReplyEmail', () => {
  it('renders the body, signature, reply footer, and one-level quote', async () => {
    const html = await render(
      <ConversationReplyEmail
        bodyHtml="<p>I checked invoice #1042.</p>"
        messagePreview="I checked invoice #1042."
        agentName="Alex"
        teamName="Acme"
        viewUrl="https://acme.example.com/support/conversation_1"
        quotedPrevious={{
          date: new Date('2026-08-16T09:00:00Z'),
          name: 'Priya Sharma',
          text: 'Hi, I think we were charged twice',
        }}
      />
    )

    expect(html).toContain('I checked invoice #1042.')
    expect(html).toContain('Alex')
    expect(html).toContain('Acme')
    expect(html).toContain('Reply to this email to continue the conversation')
    expect(html).toContain('View it online')
    expect(html).toContain('Priya Sharma')
    expect(html).toContain('wrote:')
    expect(html).toContain('Hi, I think we were charged twice')
    expect(html).not.toContain('Unsubscribe')
    expect(html).not.toContain('New reply from')
  })

  it('signs once when the signature is already the team', async () => {
    const html = await render(
      <ConversationReplyEmail messagePreview="Your export is ready." agentName="Acme" />
    )
    expect(html.match(/>Acme</g)).toHaveLength(1)
  })

  it('signs once when both signature lines name the team', async () => {
    const html = await render(
      <ConversationReplyEmail
        messagePreview="We got your email."
        agentName="Acme"
        teamName="Acme"
      />
    )
    expect(html.match(/>Acme</g)).toHaveLength(1)
  })

  it('sits in the branded card with the workspace logo', async () => {
    const html = await render(
      <ConversationReplyEmail messagePreview="Your export is ready." agentName="Alex" />
    )
    expect(html).toContain(DEFAULT_LOGO_URL)
  })
})
