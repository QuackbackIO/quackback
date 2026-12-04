/**
 * Copilot source metadata + rendering (split out of copilot-panel.tsx,
 * a pure move — see that file's header for the surface this belongs to):
 * the source-type table driving icons/labels for both the Answer-sources
 * filter popover (copilot-panel.tsx's `CopilotAskInput`) and the per-citation
 * hovercard row below, plus the citation list + row themselves.
 */
import type { MouseEvent as ReactMouseEvent } from 'react'
import {
  BookOpenIcon,
  ChatBubbleLeftRightIcon,
  DocumentTextIcon,
  LifebuoyIcon,
  LinkIcon,
  LockClosedIcon,
  MapIcon,
  MegaphoneIcon,
  PaperClipIcon,
} from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { CitationFreshness } from '@/components/shared/conversation/assistant-turn'
import { useCopyToClipboard } from '@/lib/client/hooks/use-copy-to-clipboard'
import type { CopilotCitation } from '@/lib/shared/assistant/copilot-contract'

export type SourceType = CopilotCitation['type']

export interface SourceOption {
  type: SourceType
  /** Plural — the Answer-sources popover's filter row. */
  label: string
  /** Singular — the per-citation source row's hovercard meta line. */
  rowLabel: string
  subtitle?: string
  icon: typeof BookOpenIcon
}

// Single source of truth for each source type's icon + labels: the popover
// filter list and the citation-row hovercard both read off this one table
// instead of keeping their own icon/label maps in sync by hand. Keyed by type,
// so a citation type without a row is a type error rather than a crash when
// the Copilot cites it. Icons are ones the inbox already loads, so this table
// adds no chunk to the inbox page.
const SOURCE_META: Record<SourceType, Omit<SourceOption, 'type'>> = {
  article: { label: 'Help center articles', rowLabel: 'Help center article', icon: BookOpenIcon },
  snippet: { label: 'Snippets', rowLabel: 'Snippet', icon: DocumentTextIcon },
  document: { label: 'Documents', rowLabel: 'Document', icon: PaperClipIcon },
  webpage: { label: 'Websites', rowLabel: 'Web page', icon: LinkIcon },
  post: { label: 'Roadmap posts', rowLabel: 'Roadmap post', icon: MapIcon },
  summary: {
    label: 'Past conversations',
    rowLabel: 'Past conversation',
    subtitle: "This customer's closed conversations",
    icon: ChatBubbleLeftRightIcon,
  },
  ticket: {
    label: 'Tickets',
    rowLabel: 'Ticket',
    subtitle: 'Closed-ticket resolution summaries',
    icon: LifebuoyIcon,
  },
  changelog: { label: 'Changelog', rowLabel: 'Changelog entry', icon: MegaphoneIcon },
}

export const SOURCE_OPTIONS: SourceOption[] = (
  Object.entries(SOURCE_META) as [SourceType, Omit<SourceOption, 'type'>][]
).map(([type, meta]) => ({ type, ...meta }))

/**
 * The Answer-sources the Copilot picker offers — every citation source type.
 * This is a per-teammate NARROWING preference (persisted in localStorage): a
 * teammate turns a source off for their own questions. Which sources actually
 * exist is workspace config the runtime enforces (it intersects this narrowing
 * with the Copilot's enabled knowledge sources), so unchecking a source the
 * workspace already disabled is a harmless no-op and the picker never needs the
 * manage-gated assistant config to render correctly. (The `assistantKnowledge`
 * feature flag that used to hide these rows retired into the per-agent config.)
 */
export function visibleSourceOptions(): SourceOption[] {
  return SOURCE_OPTIONS
}

export function CopilotSourcesList({ citations }: { citations: CopilotCitation[] }) {
  return (
    <div className="ps-1">
      <p className="mb-1 text-[11px] text-muted-foreground/70">
        {citations.length} relevant {citations.length === 1 ? 'source' : 'sources'}
      </p>
      <div className="flex flex-col gap-0.5">
        {citations.map((c) => (
          <CopilotSourceRow key={c.id} citation={c} />
        ))}
      </div>
    </div>
  )
}

function CopilotSourceRow({ citation }: { citation: CopilotCitation }) {
  const meta = SOURCE_META[citation.type]
  const Icon = meta.icon
  const isInternal = citation.internal === true
  const hasUrl = !!citation.url
  const { copied, copy } = useCopyToClipboard(1500)

  const copyLink = (e: ReactMouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!citation.url) return
    void copy(citation.url)
  }

  const row = (
    <span className="group relative flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground">
      <Icon className={cn('h-3.5 w-3.5 shrink-0', isInternal && 'text-warning')} />
      <span className="truncate">{citation.title}</span>
      {isInternal && <LockClosedIcon className="h-3 w-3 shrink-0 text-warning" />}
      <span className="pointer-events-none absolute bottom-[calc(100%+6px)] start-0 z-30 w-60 -translate-y-1 rounded-xl border border-border bg-popover p-3 text-start opacity-0 shadow-xl transition-all group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
        <span className="mb-1 block text-[13px] font-semibold leading-snug text-foreground">
          {citation.title}
        </span>
        <span className="mb-1 block text-[11px] text-muted-foreground">
          {meta.rowLabel}
          {isInternal ? ' · Internal' : ''}
        </span>
        <CitationFreshness updatedAt={citation.updatedAt} className="mb-1" />
        {hasUrl ? (
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] text-muted-foreground">{citation.url}</span>
            <button
              type="button"
              onClick={copyLink}
              className="pointer-events-auto shrink-0 text-[11px] text-primary hover:underline"
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </span>
        ) : (
          <span className="text-[11px] text-warning">Internal · not linkable</span>
        )}
      </span>
    </span>
  )

  return hasUrl ? (
    <a href={citation.url} target="_blank" rel="noreferrer" className="no-underline">
      {row}
    </a>
  ) : (
    row
  )
}
