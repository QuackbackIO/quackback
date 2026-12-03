/**
 * The Training page's library logic, kept out of the views so it is tested on
 * its own: which chip a row shows, which Agent/Copilot switches a viewer may
 * flip, the upload pre-checks, and the websites list's helpers.
 */
import { canChangeAiItem } from '@/lib/shared/ai-permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import {
  DOCX_MIME_TYPE,
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  PDF_MIME_TYPE,
  isKnowledgeDocumentMimeType,
  type KnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

/** The AI permissions a viewer holds, as `canChangeAiItem` takes them. */
export function heldAiPermissions(canAgent: boolean, canCopilot: boolean): Set<PermissionKey> {
  const held = new Set<PermissionKey>()
  if (canAgent) held.add(PERMISSIONS.AI_CUSTOMER_MANAGE)
  if (canCopilot) held.add(PERMISSIONS.AI_TEAMMATE_MANAGE)
  return held
}

/** The chip an item shows: none when it serves both assistants (the normal state). */
export type AvailabilityChip = 'agentOnly' | 'copilotOnly' | 'neither' | null

export function availabilityChip(availability: AssistantAvailability): AvailabilityChip {
  if (availability.agent && availability.copilot) return null
  if (availability.agent) return 'agentOnly'
  if (availability.copilot) return 'copilotOnly'
  return 'neither'
}

const UNUSED: AssistantAvailability = { agent: false, copilot: false }

/**
 * Who uses a Q&A, as the list and dialog show it. One turned off (`enabled`,
 * which only the API sets) is used by neither assistant, so it reads "Not
 * used" and saving it from the dialog turns it back on with the switches set.
 */
export function shownSnippetAvailability(snippet: {
  enabled: boolean
  availability: AssistantAvailability
}): AssistantAvailability {
  return snippet.enabled ? snippet.availability : UNUSED
}

/**
 * Which Used by switches are locked: a side is locked when flipping it is a
 * change the server refuses. The server needs the permission of every
 * assistant the item is on (`stored`, null for a new item) and every one it
 * goes to, so a Copilot-only manager can never switch anything on an item
 * the Agent uses, nor turn the Agent on.
 */
export function lockedSides(
  held: ReadonlySet<PermissionKey>,
  stored: AssistantAvailability | null,
  value: AssistantAvailability
): { agent: boolean; copilot: boolean } {
  const flip = (side: 'agent' | 'copilot') =>
    !canChangeAiItem(held, stored, { ...value, [side]: !value[side] })
  return { agent: flip('agent'), copilot: flip('copilot') }
}

/** Where a new item goes by default: every assistant the viewer manages. */
export function defaultAvailability(canAgent: boolean, canCopilot: boolean) {
  return { agent: canAgent, copilot: canCopilot }
}

// ---------------------------------------------------------------- documents

/** "PDF" or "Word", the muted type beside a document's title. */
export function documentKind(mimeType: string): 'pdf' | 'word' {
  return mimeType === DOCX_MIME_TYPE ? 'word' : 'pdf'
}

/** What the browser says a file is, falling back to its extension (a .docx often has no type). */
export function fileMimeType(file: Pick<File, 'name' | 'type'>): KnowledgeDocumentMimeType | null {
  if (isKnowledgeDocumentMimeType(file.type)) return file.type
  if (file.type && file.type !== 'application/octet-stream') return null
  const name = file.name.toLowerCase()
  if (name.endsWith('.pdf')) return PDF_MIME_TYPE
  if (name.endsWith('.docx')) return DOCX_MIME_TYPE
  return null
}

export type FilePrecheck =
  | { ok: true; mimeType: KnowledgeDocumentMimeType }
  | { ok: false; reason: 'unsupported_type' | 'too_large' | 'empty' }

/** The server's limits, checked before a byte moves: a non-empty PDF or Word file, 50 MB at most. */
export function precheckFile(file: Pick<File, 'name' | 'type' | 'size'>): FilePrecheck {
  const mimeType = fileMimeType(file)
  if (!mimeType) return { ok: false, reason: 'unsupported_type' }
  if (file.size === 0) return { ok: false, reason: 'empty' }
  if (file.size > KNOWLEDGE_DOCUMENT_MAX_BYTES) return { ok: false, reason: 'too_large' }
  return { ok: true, mimeType }
}

/**
 * Why an upload stopped, as the pending row says it: the document failure
 * reasons plus the refusals only an upload meets. `upload_incomplete` is the
 * one a Retry can fix.
 */
export type UploadProblem =
  | 'unsupported_type'
  | 'too_large'
  | 'empty'
  | 'document_gone'
  | 'access_denied'
  | 'upload_incomplete'

/**
 * Read the server's refusal (the English text of a DocumentIngestError, or
 * the direct route's JSON error) as a problem, and whether trying the same
 * file again could work. Anything not known, a dropped connection or an
 * expired upload, is worth a Retry.
 */
export function uploadRefusal(error: string | null): {
  problem: UploadProblem
  retryable: boolean
} {
  const text = (error ?? '').toLowerCase()
  const permanent = (problem: UploadProblem) => ({ problem, retryable: false })
  if (text.includes('pdf or word') || text.includes('does not match its type')) {
    return permanent('unsupported_type')
  }
  if (text.includes('too large')) return permanent('too_large')
  if (text.includes('empty')) return permanent('empty')
  if (text.includes('document not found')) return permanent('document_gone')
  if (text.includes('access denied')) return permanent('access_denied')
  return { problem: 'upload_incomplete', retryable: true }
}

/** The input `accept` list for the file pickers. */
export const DOCUMENT_ACCEPT = `.pdf,.docx,${PDF_MIME_TYPE},${DOCX_MIME_TYPE}`

/** A title from a file name: the name without its extension. */
export function titleFromFileName(fileName: string): string {
  return fileName.replace(/\.(pdf|docx)$/i, '') || fileName
}

/** True when `title`, `fileName` or the type word contains the query (case-insensitive). */
export function matchesQuery(query: string, ...fields: (string | null | undefined)[]): boolean {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return true
  return fields.some((field) => field?.toLocaleLowerCase().includes(q))
}

// ---------------------------------------------------------------- websites

/** Why a website's page failed its last read. */
export type WebsiteFailureReason =
  | 'not_found'
  | 'moved'
  | 'forbidden'
  | 'http_error'
  | 'not_html'
  | 'no_text'
  | 'blocked'
  | 'unreachable'
  | 'error'

/**
 * One website as the list shows it (the server's `listWebsites`). `id` is
 * null for pages stored before websites, until the upgrade's backfill gives
 * them one: shown, not yet changeable.
 */
export interface WebsiteRow {
  id: string | null
  key: string
  label: string
  pageCount: number
  /** The page cap, when a whole-site website holds that many pages and adds no more. */
  pageLimit: number | null
  failedPages: { id: string; url: string; reason: WebsiteFailureReason }[]
  lastSyncedAt: Date | string | null
  syncing: boolean
  /** Every assistant the website or any of its pages is on: what a change to it touches. */
  availability: AssistantAvailability
}

/** A page's path for the failed-pages list: `/docs/start`, or the address as given. */
export function pagePath(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

/**
 * The crawl's path globs from what the dialog asks for, "paths starting
 * with": `/docs/` becomes `/docs/*`. Several prefixes may be separated by
 * commas or spaces; one without a leading slash gets one.
 */
export function pathPrefixesToGlobs(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((prefix) => prefix.trim())
    .filter(Boolean)
    .map((prefix) => (prefix.startsWith('/') ? prefix : `/${prefix}`))
    .map((prefix) => (prefix.endsWith('*') ? prefix : `${prefix}*`))
}

/** An address as typed, with https:// added when it has no scheme; null when it is not a web address. */
export function normalizeWebsiteAddress(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!url.hostname.includes('.')) return null
    return url.toString()
  } catch {
    return null
  }
}
