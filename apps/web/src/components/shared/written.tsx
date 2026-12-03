import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/shared/utils'

type WrittenTag = 'span' | 'p' | 'div' | 'h1' | 'h2' | 'h3' | 'h4'

/**
 * Text people wrote (a workspace's name, a title, a description, a person's
 * name): it reads in its own direction, so an English sentence keeps its end
 * mark at its end on a right-to-left page (the `written` utility in
 * globals.css). Passed as a value into a translated sentence, it is isolated
 * from the words around it.
 *
 * Shared visitor primitives (page headers) draw their text through it, so a
 * page built on them inherits it. LANG-RTL-7 (e2e) scans every visitor page in
 * Arabic for text the workspace wrote and fails on any copy drawn out of order.
 */
export function Written({
  as: Tag = 'span',
  className,
  ...props
}: { as?: WrittenTag } & HTMLAttributes<HTMLElement>) {
  return <Tag className={cn('written', className)} {...props} />
}
