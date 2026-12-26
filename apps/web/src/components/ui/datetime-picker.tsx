'use client'

import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import * as React from 'react'
import { isSameDay, startOfDay } from 'date-fns'
import { CalendarIcon, ClockIcon, XMarkIcon } from '@heroicons/react/24/outline'

import { cn } from '@/lib/shared/utils'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { LocalDate } from '@/components/ui/local-date'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface DateTimePickerProps {
  value?: Date
  onChange: (date: Date | undefined) => void
  /** Minimum selectable date */
  minDate?: Date
  /** Maximum selectable date */
  maxDate?: Date
  /** Placeholder text when no date selected */
  placeholder?: React.ReactNode
  /** Whether the picker is disabled */
  disabled?: boolean
  /** Date-only mode: calendar without time input */
  dateOnly?: boolean
  /** Called when the inline clear control is clicked (shown when value is set) */
  onClear?: () => void
  /** Accessible name of the inline clear control (default "Clear date") */
  clearLabel?: string
  /**
   * Called when the popover opens or closes, so a caller can hold a draft
   * while it is open and commit once on close instead of on every change.
   */
  onOpenChange?: (open: boolean) => void
  /** Additional class names for trigger button */
  className?: string
}

const PICKED_DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }
const PICKED_TIME: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}

/**
 * The picked value: a date-only pick (noon UTC on its day) as that calendar
 * day, formatted in UTC so every viewer sees it; a date and time as
 * "Oct 1, 2026 · 14:05" in the viewer's zone once hydrated.
 */
function PickedValue({ value, dateOnly }: { value: Date; dateOnly: boolean }) {
  if (dateOnly) {
    return <LocalDate date={value} options={{ ...PICKED_DAY, timeZone: 'UTC' }} />
  }
  return (
    <>
      <LocalDate date={value} options={PICKED_DAY} /> ·{' '}
      <LocalDate date={value} options={PICKED_TIME} />
    </>
  )
}

function clampToBounds(date: Date, minDate?: Date, maxDate?: Date): Date {
  let result = new Date(date)
  if (minDate && result < minDate) {
    result = new Date(minDate)
  }
  if (maxDate && result > maxDate) {
    result = new Date(maxDate)
  }
  return result
}

/**
 * Date and time picker with calendar and time input.
 */
export function DateTimePicker({
  value,
  onChange,
  minDate,
  maxDate,
  placeholder,
  disabled = false,
  dateOnly = false,
  onClear,
  clearLabel,
  onOpenChange,
  className,
}: DateTimePickerProps) {
  const intl = useOptionalIntl()
  const [open, setOpenState] = React.useState(false)
  const setOpen = (next: boolean) => {
    setOpenState(next)
    onOpenChange?.(next)
  }

  const defaultPlaceholder = dateOnly
    ? intl.formatMessage({
        id: 'admin.shell.dateTimePicker.pickDate',
        defaultMessage: 'Pick a date',
      })
    : intl.formatMessage({
        id: 'admin.shell.dateTimePicker.pickDateTime',
        defaultMessage: 'Pick date & time',
      })
  const resolvedPlaceholder = placeholder ?? defaultPlaceholder

  const applyBounds = React.useCallback(
    (date: Date) => clampToBounds(date, minDate, maxDate),
    [minDate, maxDate]
  )

  // Format time as HH:mm:ss for the input
  const timeValue = value
    ? `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}:00`
    : '09:00:00'

  const handleDateSelect = (date: Date | undefined) => {
    if (!date) return

    if (dateOnly) {
      // Noon UTC on the picked day names that day in every zone from UTC-12 to UTC+11.
      onChange(
        applyBounds(new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12)))
      )
      setOpen(false)
      return
    }

    const newDate = new Date(date)
    // Preserve existing time or default to 9:00
    if (value) {
      newDate.setHours(value.getHours(), value.getMinutes(), 0, 0)
    } else {
      newDate.setHours(9, 0, 0, 0)
    }
    onChange(applyBounds(newDate))
  }

  const handleTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const [hours, minutes] = e.target.value.split(':').map(Number)
    if (!isNaN(hours) && !isNaN(minutes)) {
      // With no date picked yet, the time lands on today (or on maxDate when
      // that already passed), never on a far-future maxDate.
      const base = value
        ? new Date(value)
        : maxDate && maxDate.getTime() < Date.now()
          ? new Date(maxDate)
          : new Date()
      base.setHours(hours, minutes, 0, 0)
      onChange(applyBounds(base))
    }
  }

  const isDateDisabled = (date: Date) => {
    if (minDate && date < startOfDay(minDate)) return true
    if (maxDate && date > startOfDay(maxDate)) return true
    return false
  }

  const timeMax = maxDate && value && isSameDay(value, maxDate) ? maxDate : undefined
  const showClear = value !== undefined && onClear !== undefined

  const triggerContent = (
    <>
      <CalendarIcon className="me-2 h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        {value ? <PickedValue value={value} dateOnly={dateOnly} /> : resolvedPlaceholder}
      </span>
    </>
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {showClear ? (
        <div
          className={cn(
            'inline-flex max-w-full items-stretch overflow-hidden rounded-md border border-border/50 bg-transparent',
            disabled && 'pointer-events-none opacity-50',
            className
          )}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              className={cn(
                'inline-flex min-w-0 flex-1 items-center px-2 text-start text-xs font-normal transition-colors hover:bg-muted/40',
                !value && 'text-muted-foreground'
              )}
            >
              {triggerContent}
            </button>
          </PopoverTrigger>
          <button
            type="button"
            disabled={disabled}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onClear()
            }}
            className="inline-flex shrink-0 items-center justify-center border-s border-border/50 px-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            aria-label={
              clearLabel ??
              intl.formatMessage({
                id: 'admin.shell.dateTimePicker.clear',
                defaultMessage: 'Clear date',
              })
            }
          >
            <XMarkIcon className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            disabled={disabled}
            className={cn(
              'max-w-full justify-start text-start font-normal',
              !value && 'text-muted-foreground',
              className
            )}
          >
            {triggerContent}
          </Button>
        </PopoverTrigger>
      )}
      <PopoverContent className="w-auto p-0" align="end">
        <Calendar
          mode="single"
          selected={value}
          onSelect={handleDateSelect}
          disabled={isDateDisabled}
          autoFocus
        />
        {!dateOnly && (
          <div className="border-t border-border/50 px-3 py-2">
            <div className="flex items-center gap-2">
              <ClockIcon className="h-4 w-4 text-muted-foreground" />
              <span className="text-sm text-muted-foreground">
                {intl.formatMessage({
                  id: 'admin.shell.dateTimePicker.time',
                  defaultMessage: 'Time',
                })}
              </span>
              <Input
                type="time"
                step="60"
                value={timeValue}
                max={
                  timeMax
                    ? `${String(timeMax.getHours()).padStart(2, '0')}:${String(timeMax.getMinutes()).padStart(2, '0')}`
                    : undefined
                }
                onChange={handleTimeChange}
                className="ms-auto h-8 w-24 bg-background appearance-none [&::-webkit-calendar-picker-indicator]:hidden [&::-webkit-calendar-picker-indicator]:appearance-none"
              />
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
