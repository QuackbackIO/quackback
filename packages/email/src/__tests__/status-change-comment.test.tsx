/**
 * A status change can carry the teammate's comment. The status email then
 * shows who wrote it and what they wrote, as text (never HTML), and shows
 * nothing extra without one.
 */
import { describe, it, expect } from 'vitest'
import { render, toPlainText } from '@react-email/components'
import { StatusChangeEmail } from '../templates/status-change'
import type { EmailLocale } from '../i18n'

const base = {
  postTitle: 'Dark mode',
  postUrl: 'https://acme.test/b/ideas/posts/post_1',
  previousStatus: 'Open',
  newStatus: 'Planned',
  organizationName: 'Acme',
  unsubscribeUrl: 'https://acme.test/unsubscribe?token=t',
}

describe('StatusChangeEmail comment', () => {
  it('shows the comment and its author under the status change', async () => {
    const html = await render(
      <StatusChangeEmail
        {...base}
        comment={{ authorName: 'Tess', text: 'Shipping in March.\nThanks all!' }}
      />
    )
    const text = toPlainText(html)
    expect(text).toContain('Tess wrote:')
    expect(text).toContain('Shipping in March.')
    expect(text).toContain('Thanks all!')
    expect(html).toContain('Shipping in March.<br/>Thanks all!')
  })

  it('renders the comment as text, never as markup', async () => {
    const html = await render(
      <StatusChangeEmail
        {...base}
        comment={{ authorName: '<b>Eve</b>', text: '<img src=x onerror=alert(1)>' }}
      />
    )
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<b>Eve</b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('shows no comment block without a comment, or with a blank one', async () => {
    for (const comment of [undefined, { authorName: 'Tess', text: '   ' }]) {
      const text = toPlainText(await render(<StatusChangeEmail {...base} comment={comment} />))
      expect(text).not.toContain('wrote:')
    }
  })

  it('words the label in the reader language', async () => {
    const i18n: EmailLocale = {
      lang: 'de',
      dir: 'ltr',
      t: (m, v) =>
        m.id === 'email.statusChange.commentBy' ? `${v?.name} schrieb:` : m.defaultMessage,
    }
    const text = toPlainText(
      await render(
        <StatusChangeEmail {...base} i18n={i18n} comment={{ authorName: 'Tess', text: 'Bald.' }} />
      )
    )
    expect(text).toContain('Tess schrieb:')
  })
})
