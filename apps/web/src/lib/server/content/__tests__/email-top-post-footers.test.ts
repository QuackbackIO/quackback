/**
 * A reply written on top of the quote, with more text under the quote: a
 * disclaimer the mail server adds, an antivirus line, a mailing list footer, a
 * signature, an unsubscribe line. The quote is taken out and the text on both
 * sides of it is kept, for every client that wraps the history in a quote.
 */
import { describe, it, expect } from 'vitest'
import { emailHtmlToContent } from '../email-html-to-content'

const REPLY = 'Thanks, that fixed it for us.'
const HISTORY = 'We looked at the export and the old column name is still there.'
const QUOTED = `<div>${HISTORY}</div><div>Sam</div>`
const GMAIL_ATTRIBUTION =
  'On Mon, Dec 7, 2026 at 9:00 AM Support &lt;<a href="mailto:support@acme.example">support@acme.example</a>&gt; wrote:'

const DOCUMENT_END = '</body></html>'

const CLIENTS: Record<string, string> = {
  'gmail on the web': [
    `<div dir="ltr">${REPLY}<br></div><br><div class="gmail_quote gmail_quote_container">`,
    `<div dir="ltr" class="gmail_attr">${GMAIL_ATTRIBUTION}<br></div>`,
    '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">',
    `<div dir="ltr">${QUOTED}</div></blockquote></div>`,
  ].join(''),
  'gmail on a phone': [
    `<div dir="auto">${REPLY}</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">`,
    'On Mon, 7 Dec 2026, 09:00 Support, &lt;<a href="mailto:support@acme.example">support@acme.example</a>&gt; wrote:<br></div>',
    `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">${QUOTED}</blockquote></div>`,
  ].join(''),
  'gmail with its signature above the quote': [
    `<div dir="ltr">${REPLY}<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><br>`,
    '<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature">Dana</div></div><br>',
    `<div class="gmail_quote"><div dir="ltr" class="gmail_attr">${GMAIL_ATTRIBUTION}<br></div>`,
    `<blockquote class="gmail_quote">${QUOTED}</blockquote></div>`,
  ].join(''),
  'apple mail': [
    '<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head>',
    '<body style="overflow-wrap: break-word; -webkit-nbsp-mode: space; line-break: after-white-space;">',
    `${REPLY}<br id="lineBreakAtBeginningOfMessage"><div><br><blockquote type="cite">`,
    '<div>On 7 Dec 2026, at 09:00, Support &lt;support@acme.example&gt; wrote:</div>',
    `<br class="Apple-interchange-newline"><div><div>${QUOTED}</div></div></blockquote></div><br></body></html>`,
  ].join(''),
  'ios mail': [
    '<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body dir="auto">',
    `${REPLY}<br><div dir="ltr"><br id="lineBreakAtBeginningOfSignature"><div dir="ltr">Sent from my phone</div>`,
    '<div dir="ltr"><br><blockquote type="cite">On 7 Dec 2026, at 09:00, Support &lt;support@acme.example&gt; wrote:<br><br></blockquote></div>',
    `<blockquote type="cite"><div dir="ltr">${QUOTED}</div></blockquote></div></body></html>`,
  ].join(''),
  thunderbird: [
    '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head><body>',
    `<p>${REPLY}</p><div class="moz-cite-prefix">On 07/12/2026 09:00, Support wrote:<br></div>`,
    '<blockquote type="cite" cite="mid:abc@acme.example"><meta http-equiv="content-type" content="text/html; charset=UTF-8">',
    `${QUOTED}</blockquote></body></html>`,
  ].join(''),
  proton: [
    `<div style="font-family: Arial, sans-serif; font-size: 14px;">${REPLY}</div>`,
    '<div style="font-family: Arial, sans-serif; font-size: 14px;"><br></div>',
    '<div class="protonmail_signature_block" style="font-family: Arial, sans-serif; font-size: 14px;">',
    '<div class="protonmail_signature_block-proton">Sent with secure email.</div></div>',
    '<div class="protonmail_quote">On Monday, December 7th, 2026 at 09:00, Support &lt;support@acme.example&gt; wrote:<br>',
    `<blockquote class="protonmail_quote" type="cite">${QUOTED}</blockquote><br></div>`,
  ].join(''),
}

const FOOTERS: Record<string, { html: string; text: string }> = {
  'a disclaimer': {
    html: '<br><p style="font-size:10px;color:#888">CONFIDENTIALITY NOTICE: This email is intended solely for the addressee.</p>',
    text: 'CONFIDENTIALITY NOTICE: This email is intended solely for the addressee.',
  },
  'an antivirus footer': {
    html: [
      '<div id="DAB4FAD8-2DD7-40BB-A1B8-4E2AA1F9FDF2"><br><table style="border-top:1px solid #D3D4DE"><tr>',
      '<td style="width:55px;padding-top:13px"><a href="https://antivirus.example/sig" target="_blank">',
      '<img src="https://antivirus.example/icon.gif" alt="" width="46" height="29"></a></td>',
      '<td style="width:470px;padding-top:12px;color:#41424e;font-size:13px">Virus-free.',
      '<a href="https://antivirus.example/sig" target="_blank">antivirus.example</a></td></tr></table></div>',
    ].join(''),
    text: 'Virus-free.',
  },
  'a mailing list footer': {
    html: '<pre>_______________________________________________\nusers mailing list\nusers@lists.acme.example</pre>',
    text: 'users mailing list',
  },
  'a signature with no class': {
    html: '<div><br></div><div>Kind regards,</div><div>Dana Smith</div><div>Head of Ops, Example Ltd</div>',
    text: 'Dana Smith',
  },
  'a line added by the phone': {
    html: '<div><br></div><div>Sent from my phone, excuse the typos</div>',
    text: 'excuse the typos',
  },
  'an unsubscribe line': {
    html: '<div style="font-size:11px">To stop receiving these emails, <a href="https://x.example/u">unsubscribe</a>.</div>',
    text: 'To stop receiving these emails',
  },
}

/** The footer goes where a mail server appends it: at the end of the body. */
function withFooter(html: string, footer: string): string {
  return html.endsWith(DOCUMENT_END)
    ? html.slice(0, -DOCUMENT_END.length) + footer + DOCUMENT_END
    : html + footer
}

const CASES = Object.entries(CLIENTS).flatMap(([client, html]) =>
  Object.entries(FOOTERS).map(
    ([name, footer]) => [client, name, withFooter(html, footer.html), footer.text] as const
  )
)

describe('a reply on top of the quote with more text under it', () => {
  it.each(Object.entries(CLIENTS))(
    '%s: the history goes when nothing follows it',
    (_client, html) => {
      const { text, contentJson } = emailHtmlToContent(html)
      expect(text).toContain(REPLY)
      expect(text).not.toContain(HISTORY)
      expect(text).not.toContain('wrote:')
      expect(JSON.stringify(contentJson)).not.toContain('blockquote')
    }
  )

  it.each(CASES)('%s with %s: the quote goes, the reply and the footer stay', (...args) => {
    const [, , html, footerText] = args
    const { text, contentJson } = emailHtmlToContent(html)
    expect(text).toContain(REPLY)
    expect(text).toContain(footerText)
    expect(text).not.toContain(HISTORY)
    expect(text).not.toContain('wrote:')
    expect(JSON.stringify(contentJson)).not.toContain('blockquote')
  })

  it('covers every client with every footer', () => {
    expect(CASES).toHaveLength(42)
  })
})
