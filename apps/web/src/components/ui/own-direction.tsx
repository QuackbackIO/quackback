import type { ReactNode } from 'react'
import { cn } from '@/lib/shared/utils'

/**
 * Text that keeps its own direction (a name, an email address) inside a page
 * in another one. It still lines up with the page's side, and when it does
 * not fit it is cut at its own end: an English address in an Arabic menu
 * reads "name@acme.ex…", not "…me@acme.example". Place it in a block that
 * truncates.
 */
export function OwnDirection({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span dir="auto" className={cn('inline-block max-w-full truncate align-top', className)}>
      {children}
    </span>
  )
}
