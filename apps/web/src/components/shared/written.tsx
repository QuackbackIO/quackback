import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/shared/utils'

type WrittenTag = 'span' | 'p' | 'div' | 'h1' | 'h2' | 'h3' | 'h4'

/**
 * Text people wrote (a workspace's name, a title, a person's name) in an
 * inline element: it reads in its own direction, so an English sentence keeps
 * its end mark at its end on a right-to-left page (the `written` utility in
 * globals.css). Passed as a value into a translated sentence, it is isolated
 * from the words around it, so the sentence keeps its own direction.
 *
 * On visitor pages every text element (paragraphs, headings, list items,
 * table cells, links, labels and spans) reads in its own direction already
 * (the data-visitor rule in globals.css), so they need no marking; this is for
 * text shared with admin pages, which have no such rule. LANG-RTL-7 (e2e)
 * scans every visitor page in Arabic for text the workspace wrote and fails on
 * any copy drawn out of order.
 */
export function Written({
  as: Tag = 'span',
  className,
  ...props
}: { as?: WrittenTag } & HTMLAttributes<HTMLElement>) {
  return <Tag className={cn('written', className)} {...props} />
}
