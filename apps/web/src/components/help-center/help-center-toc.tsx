'use client'

import { useEffect, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { contentLangProps } from '@/lib/shared/i18n'
import type { TocHeading } from './help-center-article-utils'

interface HelpCenterTocProps {
  headings: TocHeading[]
  /** The language the article, and so its headings, is in. */
  locale?: string
}

export function HelpCenterToc({ headings, locale }: HelpCenterTocProps) {
  const [activeId, setActiveId] = useState<string>('')

  useEffect(() => {
    if (headings.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible.length > 0) setActiveId(visible[0].target.id)
      },
      { rootMargin: '-24px 0% -80% 0%', threshold: 0 }
    )

    for (const heading of headings) {
      const el = document.getElementById(heading.id)
      if (el) observer.observe(el)
    }

    return () => observer.disconnect()
  }, [headings])

  if (headings.length === 0) return null

  return (
    <aside className="sticky top-[var(--portal-header-height,3.5rem)] h-[calc(100vh-var(--portal-header-height,3.5rem))] hidden flex-col py-8 ps-6 pe-6 xl:flex">
      <p className="mb-3 shrink-0 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <FormattedMessage id="portal.hc.toc.title" defaultMessage="On this page" />
      </p>
      <nav className="min-h-0 flex-1 overflow-y-auto">
        <ul className="border-s border-border space-y-0.5">
          {headings.map((heading) => (
            <li key={heading.id} style={{ paddingLeft: heading.level === 3 ? '20px' : '0px' }}>
              <a
                href={`#${heading.id}`}
                onClick={(e) => {
                  e.preventDefault()
                  document.getElementById(heading.id)?.scrollIntoView({ behavior: 'smooth' })
                  setActiveId(heading.id)
                }}
                className={cn(
                  'block -ms-px border-s-2 py-1 ps-3 text-[13px] leading-snug transition-colors',
                  activeId === heading.id
                    ? 'border-primary text-foreground font-medium'
                    : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
                )}
              >
                {/* The heading's own language marks its text, not the link,
                    whose rule and indent follow the page. */}
                <span {...contentLangProps(locale)}>{heading.text}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  )
}
