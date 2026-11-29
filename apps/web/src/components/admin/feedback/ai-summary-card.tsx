'use client'

import { FormattedMessage } from 'react-intl'
import { useState } from 'react'
import { SparklesIcon, ChevronDownIcon } from '@heroicons/react/24/solid'
import { cn } from '@/lib/shared/utils'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { TimeAgo } from '@/components/ui/time-ago'

interface PostSummaryJson {
  summary: string
  keyQuotes: string[]
  nextSteps: string[]
}

interface AiSummaryCardProps {
  summaryJson: PostSummaryJson | null
  summaryUpdatedAt: Date | string | null
}

export function AiSummaryCard({ summaryJson, summaryUpdatedAt }: AiSummaryCardProps) {
  const [isOpen, setIsOpen] = useState(true)

  // Generating state: no summary yet
  if (!summaryJson) {
    return (
      <div className="border border-border/30 rounded-lg bg-muted/5">
        <div className="flex items-center gap-2 px-4 py-3">
          <SparklesIcon className="size-3.5 text-warning shrink-0" />
          <p className="text-xs font-medium text-muted-foreground/70">
            <FormattedMessage id="admin.feedback.aiSummary.aiSummary" defaultMessage="AI Summary" />
          </p>
        </div>
        <div className="px-4 pb-3">
          <p className="text-sm text-muted-foreground italic">
            <FormattedMessage
              id="admin.feedback.aiSummary.summaryIsBeingGenerated"
              defaultMessage="Summary is being generated…"
            />
          </p>
        </div>
      </div>
    )
  }

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <div className="border border-border/30 rounded-lg bg-muted/5">
        {/* Header */}
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 px-4 py-3 text-start hover:bg-muted/10 transition-colors rounded-t-lg"
          >
            <SparklesIcon className="size-3.5 text-warning shrink-0" />
            <p className="text-xs font-medium text-muted-foreground/70">
              <FormattedMessage
                id="admin.feedback.aiSummary.aiSummary"
                defaultMessage="AI Summary"
              />
            </p>
            <div className="flex-1" />
            {summaryUpdatedAt && (
              <span className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.feedback.aiSummary.updated"
                  defaultMessage="Updated {time}"
                  values={{ time: <TimeAgo date={summaryUpdatedAt} /> }}
                />
              </span>
            )}
            <ChevronDownIcon
              className={cn(
                'size-3.5 text-muted-foreground transition-transform duration-200',
                isOpen && 'rotate-180'
              )}
            />
          </button>
        </CollapsibleTrigger>

        {/* Body */}
        <CollapsibleContent>
          <div className="px-4 pb-4 space-y-3">
            {/* Summary prose */}
            <p className="text-sm text-foreground/80 leading-relaxed">{summaryJson.summary}</p>

            {/* Key quotes */}
            {summaryJson.keyQuotes.length > 0 && (
              <div className="space-y-1.5">
                {summaryJson.keyQuotes.map((quote, i) => (
                  <p
                    key={i}
                    className="text-sm italic text-muted-foreground border-s-2 border-border/60 ps-3"
                  >
                    &ldquo;{quote}&rdquo;
                  </p>
                ))}
              </div>
            )}

            {/* Next steps */}
            {summaryJson.nextSteps.length > 0 && (
              <div>
                <span className="text-xs font-medium text-muted-foreground">
                  <FormattedMessage
                    id="admin.feedback.aiSummary.nextSteps"
                    defaultMessage="Next Steps:"
                  />
                </span>
                <ul className="mt-1 space-y-0.5">
                  {summaryJson.nextSteps.map((step, i) => (
                    <li key={i} className="text-xs text-foreground/70 flex gap-1.5">
                      <span className="text-muted-foreground/60 shrink-0">-</span>
                      {step}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}
