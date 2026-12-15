/**
 * The HTML of a conversation message, which may hold the preformatted text of
 * an email. It is `generateContentHTML` with the web and email addresses of
 * that text linked. Only a message holds such text, so only the places that
 * show or send a message use this, and the pages that show other content do
 * not load the code that finds the addresses.
 */
import type { JSONContent } from '@tiptap/core'
import { generateContentHTML } from './content-html'
import { MAX_PRE_LINKS, preTextHtml } from './email-pre-links'

export function generateEmailContentHTML(content: JSONContent): string {
  // One budget of links for all the preformatted email text in the document.
  const budget = { left: MAX_PRE_LINKS }
  return generateContentHTML(content, (text) => preTextHtml(text, budget))
}
