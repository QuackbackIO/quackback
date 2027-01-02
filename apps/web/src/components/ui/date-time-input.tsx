import { useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { useHydrated, usePageLocale } from '@/components/ui/local-date'
import { localMinutes, localMoment } from '@/lib/shared/moment'
import { cn } from '@/lib/shared/utils'

/**
 * The input of a "Date and time" field. It reads and shows the viewer's clock
 * and names its zone; its value is the UTC moment, or '' for none.
 *
 * A browser reads a half-typed time as empty. On leaving it, the value is
 * `partial`, for a form that must refuse it, or else the one from before.
 */
export default function DateTimeInput({
  value,
  onChange,
  partial,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange' | 'type'> & {
  value: unknown
  onChange: (moment: string) => void
  partial?: string
}) {
  const locale = usePageLocale()
  // The server cannot know the viewer's clock.
  const text = useHydrated() ? localMinutes(value) : ''
  // A year is typed one digit at a time, so keep what is typed until the end.
  const [typed, setTyped] = useState<{ text: string; moment: string } | null>(null)
  const held = useRef('')
  const settle = (input: HTMLInputElement) => {
    setTyped(null)
    if (input.validity.badInput) {
      if (partial === undefined) input.value = localMinutes(held.current)
      onChange(partial ?? held.current)
    } else if (partial !== undefined && value === partial) onChange('')
  }
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Input
        {...props}
        type="datetime-local"
        max="9999-12-31T23:59"
        value={typed && typed.moment === (value ?? '') ? typed.text : text}
        onChange={(e) => {
          const next = { text: e.target.value, moment: localMoment(e.target.value) ?? '' }
          setTyped(next)
          onChange(next.moment)
        }}
        onFocus={() => {
          held.current = localMinutes(value) ? String(value) : ''
        }}
        onBlur={(e) => settle(e.currentTarget)}
        onKeyDown={(e) => {
          // Enter submits a form without leaving the input.
          if (e.key === 'Enter' && partial !== undefined) settle(e.currentTarget)
          props.onKeyDown?.(e)
        }}
        className="h-full min-w-0 flex-1 text-sm"
      />
      {text && (
        <span className="shrink-0 text-xs text-muted-foreground">
          {
            new Intl.DateTimeFormat(locale, { timeZoneName: 'short' })
              .formatToParts(new Date(String(value)))
              .find((part) => part.type === 'timeZoneName')?.value
          }
        </span>
      )}
    </div>
  )
}
