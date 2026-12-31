// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { sendChangelogPublishedEmail, sendConversationMessageEmail } from '@quackback/email'
import { previewEmail } from '@quackback/email/preview'
import { generateContentHTML, EMAIL_PRE_LANGUAGE } from '@/lib/shared/content-html'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'

const recipient = { to: 'reader@example.test', workspaceName: 'Studio' }
const src = 'https://example.test/api/storage/changelog-images/shot.png?email=1'
const line = { type: 'text', text: 'x'.repeat(300) }

async function renderBody(channel: string, content: JSONContent) {
  const { html } = await previewEmail(() =>
    channel === 'changelog'
      ? sendChangelogPublishedEmail({
          ...recipient,
          changelogTitle: 'Release',
          changelogUrl: 'https://example.test/changelog',
          unsubscribeUrl: 'https://example.test/unsubscribe',
          contentPreview: '',
          contentHtml: generateContentHTML(content),
        })
      : sendConversationMessageEmail({
          ...recipient,
          direction: 'agent_reply',
          channel,
          purpose: 'support.workflow_message',
          senderName: 'Studio',
          messagePreview: 'Update',
          ctaUrl: 'https://example.test/chat',
          bodyHtml: generateEmailContentHTML(content),
        })
  )
  return new DOMParser().parseFromString(html, 'text/html')
}

describe('rich email bodies without the app stylesheet', () => {
  it.each(['changelog', 'messenger', 'email'])('fits an unsized image in %s', async (channel) => {
    const doc = await renderBody(channel, { type: 'image', attrs: { src, alt: 'A > B' } })
    const img = doc.querySelector<HTMLImageElement>(`img[src="${src}"]`)!
    expect(img.alt).toBe('A > B')
    expect(img.style.maxWidth).toBe('100%')
    expect(img.style.height).toBe('auto')
    expect(img.style.width).toBe('')
  })

  it.each([{ width: 320 }, { width: 1920, height: 1080 }])(
    'keeps a chosen $width px width within the card',
    async (dimensions) => {
      const doc = await renderBody('changelog', {
        type: 'resizableImage',
        attrs: { src, ...dimensions },
      })
      const img = doc.querySelector<HTMLImageElement>(`img[src="${src}"]`)!
      expect(img.style.maxWidth).toBe('100%')
      expect(img.style.height).toBe('auto')
      if (dimensions.height) {
        expect(img.getAttribute('width')).toBe(String(dimensions.width))
        expect(img.getAttribute('height')).toBe(String(dimensions.height))
      } else {
        expect(img.style.width).toBe(`${dimensions.width}px`)
      }
    }
  )

  it('wraps long code lines and preformatted email text without losing whitespace', async () => {
    const doc = await renderBody('email', {
      type: 'doc',
      content: ['ts', EMAIL_PRE_LANGUAGE].map((language) => ({
        type: 'codeBlock',
        attrs: { language },
        content: [line],
      })),
    })
    const blocks = doc.querySelectorAll('pre')
    expect(blocks).toHaveLength(2)
    for (const block of blocks) {
      expect(block.style.whiteSpace).toBe('pre-wrap')
      expect(block.style.overflowWrap).toBe('anywhere')
      expect(block.textContent).toBe(line.text)
    }
  })

  it('leaves a small image between words on the same line', async () => {
    const text = { type: 'text', text: 'word' }
    const doc = await renderBody('changelog', {
      type: 'paragraph',
      content: [text, { type: 'image', attrs: { src } }, text],
    })
    const img = doc.querySelector<HTMLImageElement>(`img[src="${src}"]`)!
    expect(img.parentElement!.textContent).toBe('wordword')
    expect(img.style.display).toBe('')
  })

  it('wraps long inline code', async () => {
    const doc = await renderBody('changelog', { ...line, marks: [{ type: 'code' }] })
    expect(doc.querySelector('code')!.style.overflowWrap).toBe('anywhere')
  })

  it('fits the table and wraps long cell contents', async () => {
    const doc = await renderBody('changelog', {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [line] }] }],
    })
    const cell = Array.from(doc.querySelectorAll('td')).find((td) => td.textContent === line.text)!
    const style = cell.closest('table')!.style
    expect(style.width).toBe('100%')
    expect(style.tableLayout).toBe('fixed')
    expect(style.overflowWrap).toBe('anywhere')
  })
})
