import { FormattedMessage, useIntl } from 'react-intl'
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import type { OfficeHoursInterval } from '@/lib/shared/office-hours'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { OFFICE_HOURS_WORDS, weekdayName } from './office-hours-words'

const DAYS = [0, 1, 2, 3, 4, 5, 6] as const

/** The weekly windows, one block per day with its open hours. */
export function OfficeHoursWeek({
  intervals,
  busy,
  onEdit,
  onCommit,
  onAdd,
  onCopyToAll,
  onRemove,
}: {
  intervals: OfficeHoursInterval[]
  busy: boolean
  onEdit: (index: number, patch: Partial<OfficeHoursInterval>) => void
  /** A time field lost focus: save what it holds. */
  onCommit: () => void
  onAdd: (day: number) => void
  onCopyToAll: (day: number) => void
  onRemove: (index: number) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-4">
      {DAYS.map((day) => {
        const label = weekdayName(intl.locale, day)
        const rows = intervals.map((iv, index) => ({ iv, index })).filter((r) => r.iv.day === day)
        return (
          <div key={day} className="space-y-2 border-b border-border/40 pb-4 last:border-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{label}</span>
              <div className="flex flex-wrap items-center gap-1">
                {rows.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => onCopyToAll(day)}
                    className="text-xs text-muted-foreground"
                  >
                    <FormattedMessage
                      id="admin.settings.officeHours.week.copyToAll"
                      defaultMessage="Copy to all days"
                    />
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => onAdd(day)}
                >
                  <PlusIcon className="h-4 w-4" />{' '}
                  <FormattedMessage
                    id="admin.settings.officeHours.week.addHours"
                    defaultMessage="Add hours"
                  />
                </Button>
              </div>
            </div>

            {rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <FormattedMessage {...OFFICE_HOURS_WORDS.closed} />
              </p>
            ) : (
              rows.map(({ iv, index }) => (
                <div key={index} className="flex items-center gap-3">
                  <Input
                    type="time"
                    value={iv.start}
                    onChange={(e) => onEdit(index, { start: e.target.value })}
                    onBlur={onCommit}
                    disabled={busy}
                    className="w-32"
                    aria-label={intl.formatMessage(
                      {
                        id: 'admin.settings.officeHours.week.start',
                        defaultMessage: '{day} start',
                      },
                      { day: label }
                    )}
                  />
                  <span className="text-xs text-muted-foreground">
                    <FormattedMessage id="admin.settings.officeHours.week.to" defaultMessage="to" />
                  </span>
                  <Input
                    type="time"
                    value={iv.end}
                    onChange={(e) => onEdit(index, { end: e.target.value })}
                    onBlur={onCommit}
                    disabled={busy}
                    className="w-32"
                    aria-label={intl.formatMessage(
                      { id: 'admin.settings.officeHours.week.end', defaultMessage: '{day} end' },
                      { day: label }
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => onRemove(index)}
                    disabled={busy}
                    className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive transition-colors"
                    aria-label={intl.formatMessage(
                      {
                        id: 'admin.settings.officeHours.week.removeWindow',
                        defaultMessage: 'Remove {day} window',
                      },
                      { day: label }
                    )}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        )
      })}
    </div>
  )
}
