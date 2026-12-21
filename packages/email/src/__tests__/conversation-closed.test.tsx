import { describe, expect, it } from 'vitest'
import { render } from '@react-email/components'
import { ConversationClosedEmail } from '../templates/conversation-closed'
import { DEFAULT_LOGO_URL } from '../templates/shared-styles'

describe('ConversationClosedEmail', () => {
  it('sits in the branded card with the workspace logo', async () => {
    const html = await render(
      <ConversationClosedEmail
        workspaceName="Acme"
        variant="closed"
        ratingUrls={['https://a/1', 'https://a/2', 'https://a/3', 'https://a/4', 'https://a/5']}
      />
    )
    expect(html).toContain(DEFAULT_LOGO_URL)
    expect(html).toContain('marked this conversation as resolved')
    expect(html).toContain('https://a/5')
  })
})
