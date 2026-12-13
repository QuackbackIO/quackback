/**
 * The two code-block languages the email conversion writes are shown as text,
 * and one of them with its addresses linked. Only the conversion may write
 * them: a document from an author keeps a code block, as plain code.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'https://acme.example' },
  getBaseUrl: () => 'https://acme.example',
}))

import { markEmailDocument, sanitizeTiptapContent } from '../sanitize-tiptap'
import { hasExternalLink, markdownToTiptapJson } from '../markdown-tiptap'
import { contentHoldReason } from '../content/content-holds'
import { emailHtmlToContent } from '../content/email-html-to-content'
import {
  EMAIL_PRE_LANGUAGE,
  EMAIL_TEXT_LANGUAGE,
  generateContentHTML,
} from '@/lib/shared/content-html'
import { generateEmailContentHTML } from '@/lib/shared/email-content-html'
import type { TiptapContent } from '@/lib/server/db'
import type { JSONContent } from '@tiptap/core'

const SPAM = 'https://spam.example/buy'

const block = (language: string, text = `see ${SPAM}`) => ({
  type: 'codeBlock',
  attrs: { language },
  content: [{ type: 'text', text }],
})
const authored = (language: string): TiptapContent =>
  ({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Great idea' }] },
      block(language),
    ],
  }) as TiptapContent
const languages = (doc: TiptapContent): unknown[] =>
  (doc.content ?? [])
    .filter((node) => node.type === 'codeBlock')
    .map((node) => (node.attrs as { language?: unknown } | undefined)?.language)

/** The language of every code block in `doc`, however deep. */
const allLanguages = (node: JSONContent): unknown[] =>
  node.type === 'codeBlock'
    ? [(node.attrs as { language?: unknown } | undefined)?.language]
    : (node.content ?? []).flatMap(allLanguages)

describe('the email languages in a document from an author', () => {
  it.each([EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE])(
    'stores a %s code block as plain code, which links nothing',
    (language) => {
      const stored = sanitizeTiptapContent(authored(language), { keepPipelineMedia: true })
      expect(languages(stored)).toEqual([''])
      const html = generateContentHTML(stored)
      expect(html).not.toContain('<a')
      expect(html).toContain('bg-muted')
    }
  )

  it('keeps any other language', () => {
    expect(languages(sanitizeTiptapContent(authored('ts')))).toEqual(['ts'])
  })

  it('is not taken in by a mark an author writes into the document', () => {
    const forged = {
      ...authored(EMAIL_PRE_LANGUAGE),
      emailDocument: true,
      attrs: { emailDocument: true },
      'Symbol(emailDocument)': true,
    } as TiptapContent
    expect(languages(sanitizeTiptapContent(forged))).toEqual([''])
    expect(languages(sanitizeTiptapContent(JSON.parse(JSON.stringify(forged))))).toEqual([''])
  })

  it('stores the fence of a markdown body as plain code', () => {
    for (const language of [EMAIL_PRE_LANGUAGE, EMAIL_TEXT_LANGUAGE]) {
      const parsed = markdownToTiptapJson(`Great idea\n\n\`\`\`${language}\nsee ${SPAM}\n\`\`\`\n`)
      expect(languages(parsed)).toEqual([null])
      expect(generateContentHTML(parsed)).not.toContain('<a')
    }
    expect(languages(markdownToTiptapJson('```ts\nconst a = 1\n```'))).toEqual(['ts'])
  })

  it('stores an escaped or nested fence in an email language as plain code', () => {
    const bodies = [
      '```email\\-pre\nsee ' + SPAM + '\n```\n',
      '~~~email\\-text\nsee ' + SPAM + '\n~~~\n',
      '> ```email\\-pre\n> see ' + SPAM + '\n> ```\n',
      '- item\n\n  ```email\\-pre\n  see ' + SPAM + '\n  ```\n',
    ]
    for (const body of bodies) {
      const parsed = markdownToTiptapJson(body)
      expect(allLanguages(parsed)).toEqual([null])
      expect(generateContentHTML(parsed)).not.toContain('<a')
    }
  })
})

describe('the link hold and an email-pre block', () => {
  it('holds a post whose address is only in an email-pre block', () => {
    // The document as it was sent, should it ever reach the hold unsanitized.
    const doc = authored(EMAIL_PRE_LANGUAGE)
    expect(generateEmailContentHTML(doc)).toContain(`<a href="${SPAM}"`)
    expect(generateContentHTML(doc)).not.toContain('<a')
    expect(contentHoldReason({ holdLinks: true }, doc, 'My title\nGreat idea')).toBe('links')
    expect(hasExternalLink(doc, 'My title\nGreat idea', 'https://acme.example')).toBe(true)
  })

  it('holds nothing once the document is stored, because nothing is linked then', () => {
    const stored = sanitizeTiptapContent(authored(EMAIL_PRE_LANGUAGE), { keepPipelineMedia: true })
    expect(generateContentHTML(stored)).not.toContain('<a')
    expect(contentHoldReason({ holdLinks: true }, stored, 'My title\nGreat idea')).toBeNull()
  })

  it('does not hold an email-pre block of addresses on this site, or with none', () => {
    const own = { type: 'doc', content: [block(EMAIL_PRE_LANGUAGE, 'https://acme.example/x')] }
    const none = { type: 'doc', content: [block(EMAIL_PRE_LANGUAGE, 'a  b\n-- \nJo')] }
    expect(contentHoldReason({ holdLinks: true }, own as TiptapContent, '')).toBeNull()
    expect(contentHoldReason({ holdLinks: true }, none as TiptapContent, '')).toBeNull()
  })

  it('does not count the addresses in a code block, which are not links', () => {
    expect(contentHoldReason({ holdLinks: true }, authored(''), 'My title\nGreat idea')).toBeNull()
  })
})

describe('the email languages in a document the email conversion wrote', () => {
  const converted = (): TiptapContent =>
    emailHtmlToContent(`<p>Hi</p><pre>-- \nJo  Park\n${SPAM}</pre>`).contentJson!

  it('keeps them, through every time the document is sanitized on its way to being stored', () => {
    const once = converted()
    expect(languages(once)).toEqual([EMAIL_PRE_LANGUAGE])
    const twice = sanitizeTiptapContent(once, { restrictImagesToTrustedOrigins: true })
    const thrice = sanitizeTiptapContent(twice, { restrictImagesToTrustedOrigins: true })
    expect(languages(thrice)).toEqual([EMAIL_PRE_LANGUAGE])
    expect(generateEmailContentHTML(thrice)).toContain(`<a href="${SPAM}"`)
    // The mark is not part of what is stored.
    expect(JSON.stringify(thrice)).toBe(JSON.stringify(once))
    expect(Object.keys(thrice)).toEqual(Object.keys(JSON.parse(JSON.stringify(once))))
  })

  it('keeps them only for the document itself, not for a copy of it', () => {
    const copy = JSON.parse(JSON.stringify(converted())) as TiptapContent
    expect(languages(sanitizeTiptapContent(copy))).toEqual([''])
  })

  it('marks only a document', () => {
    const doc = authored(EMAIL_TEXT_LANGUAGE)
    markEmailDocument(doc)
    expect(languages(sanitizeTiptapContent(doc))).toEqual([EMAIL_TEXT_LANGUAGE])
  })
})
