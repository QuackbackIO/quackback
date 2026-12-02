/**
 * The Knowledge tab's library logic, kept out of the views so it is tested on
 * its own: which chip a row shows, which Agent/Copilot switches a viewer may
 * flip, the upload pre-checks, and how website pages group into sites.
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

/** The two Knowledge library views besides Sources, as the `view` search param names them. */
export const KNOWLEDGE_LIBRARY_VIEWS = ['documents', 'snippets', 'websites'] as const
export type KnowledgeLibraryView = (typeof KNOWLEDGE_LIBRARY_VIEWS)[number]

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
  if (text.includes('pdf or word')) return permanent('unsupported_type')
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

export interface WebPageRow {
  id: string
  url: string
  title: string
  availableToAgent: boolean
  availableToCopilot: boolean
  fetchedAt: Date | string
}

/**
 * One website as the list shows it: the pages stored from one host. The
 * server keeps a row per page, so a crawl of a site and a single page added
 * later from the same host read as one website.
 */
export interface WebsiteGroup {
  key: string
  /** The host, or host and path for a website of one page. */
  label: string
  pageIds: string[]
  /** Each page with its own availability: a change flips one side on each, keeping the other. */
  pages: { id: string; availability: AssistantAvailability }[]
  pageCount: number
  lastSyncedAt: Date
  /** Every assistant any of its pages is on: what a change to the website touches. */
  availability: AssistantAvailability
}

function pageLabel(url: URL): string {
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.host}${path}`
}

/** Group page rows into websites by host, newest sync first. */
export function groupWebSources(rows: readonly WebPageRow[]): WebsiteGroup[] {
  const groups = new Map<string, { pages: WebPageRow[]; parsed: URL | null }>()
  for (const row of rows) {
    let parsed: URL | null = null
    try {
      parsed = new URL(row.url)
    } catch {
      parsed = null
    }
    const key = parsed ? parsed.host : row.url
    const group = groups.get(key)
    if (group) group.pages.push(row)
    else groups.set(key, { pages: [row], parsed })
  }
  return [...groups.entries()]
    .map(([key, { pages, parsed }]) => {
      const single = pages.length === 1
      const firstUrl = single && parsed ? new URL(pages[0].url) : null
      return {
        key,
        label: firstUrl ? pageLabel(firstUrl) : key,
        pageIds: pages.map((page) => page.id),
        pages: pages.map((page) => ({
          id: page.id,
          availability: { agent: page.availableToAgent, copilot: page.availableToCopilot },
        })),
        pageCount: pages.length,
        lastSyncedAt: new Date(
          Math.max(...pages.map((page) => new Date(page.fetchedAt).getTime()))
        ),
        availability: {
          agent: pages.some((page) => page.availableToAgent),
          copilot: pages.some((page) => page.availableToCopilot),
        },
      }
    })
    .sort((a, b) => b.lastSyncedAt.getTime() - a.lastSyncedAt.getTime())
}

/**
 * Each page's availability after one side of its website is switched: that
 * side set on every page, the other side left as each page has it, so a
 * Copilot-only page never lands on the Agent because a sibling is on it.
 */
export function flipWebsiteSide(
  site: Pick<WebsiteGroup, 'pages'>,
  side: 'agent' | 'copilot',
  checked: boolean
): { id: string; availability: AssistantAvailability }[] {
  return site.pages.map((page) => ({
    id: page.id,
    availability: { ...page.availability, [side]: checked },
  }))
}

/** Run `call` over `items` a few at a time; resolves to whether every call succeeded. */
export async function inBatches<T>(
  items: readonly T[],
  call: (item: T) => Promise<unknown>,
  size = 8
): Promise<boolean> {
  let ok = true
  for (let i = 0; i < items.length; i += size) {
    const results = await Promise.allSettled(items.slice(i, i + size).map(call))
    if (results.some((result) => result.status === 'rejected')) ok = false
  }
  return ok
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
