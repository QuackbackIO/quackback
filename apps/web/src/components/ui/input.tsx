import * as React from 'react'

import { cn } from '@/lib/shared/utils'

/** Kinds of field whose value reads left to right in every language. */
const LEFT_TO_RIGHT_TYPES = new Set(['email', 'url', 'tel'])

/** A letter of a right-to-left script (Hebrew, Arabic and their neighbours). */
const RIGHT_TO_LEFT_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/

function Input({ className, type, dir, placeholder, ...props }: React.ComponentProps<'input'>) {
  // An address or a number keeps its characters in order (a trailing slash
  // at the end) on a right-to-left page.
  const leftToRight = dir === undefined && type !== undefined && LEFT_TO_RIGHT_TYPES.has(type)
  // A placeholder written in a right-to-left language is prose: the empty
  // field keeps the page's direction for it, and what is typed reads left to
  // right. A placeholder that is itself an address reads left to right too.
  const prosePlaceholder =
    leftToRight && typeof placeholder === 'string' && RIGHT_TO_LEFT_LETTER.test(placeholder)
  return (
    <input
      type={type}
      dir={dir ?? (leftToRight && !prosePlaceholder ? 'ltr' : undefined)}
      placeholder={placeholder}
      data-slot="input"
      className={cn(
        'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-input h-9 w-full min-w-0 rounded-field border bg-transparent px-3 py-1 text-base transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
        'focus:border-ring',
        'aria-invalid:border-destructive',
        prosePlaceholder && '[&:not(:placeholder-shown)]:[direction:ltr]',
        className
      )}
      {...props}
    />
  )
}

export { Input }
