import { FormattedMessage, useIntl } from 'react-intl'
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import type { OfficeHoursHoliday } from '@/lib/shared/office-hours'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** Days the team is closed on top of the weekly windows. */
export function OfficeHoursHolidays({
  holidays,
  busy,
  onEdit,
  onCommit,
  onToggleRecurring,
  onAdd,
  onRemove,
}: {
  holidays: OfficeHoursHoliday[]
  busy: boolean
  onEdit: (index: number, patch: Partial<OfficeHoursHoliday>) => void
  /** A field lost focus: save what it holds. */
  onCommit: () => void
  onToggleRecurring: (index: number, recurring: boolean) => void
  onAdd: () => void
  onRemove: (index: number) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-3 border-t border-border/40 pt-4">
      <div className="space-y-1">
        <Label>
          <FormattedMessage
            id="admin.settings.officeHours.holidays.title"
            defaultMessage="Holidays"
          />
        </Label>
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.officeHours.holidays.description"
            defaultMessage="Days you're closed on top of the weekly windows. SLA clocks pause and reply expectations don't fire. Dates are read in the schedule timezone."
          />
        </p>
      </div>

      {holidays.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id="admin.settings.officeHours.holidays.none" defaultMessage="None" />
        </p>
      ) : (
        <div className="space-y-2">
          {holidays.map((h, index) => {
            const number = { number: index + 1 }
            return (
              <div key={index} className="flex flex-wrap items-center gap-3">
                <Input
                  type="date"
                  value={h.date}
                  onChange={(e) => onEdit(index, { date: e.target.value })}
                  onBlur={onCommit}
                  disabled={busy}
                  className="w-40"
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.officeHours.holidays.date',
                      defaultMessage: 'Holiday {number} date',
                    },
                    number
                  )}
                />
                <Input
                  type="text"
                  dir="auto"
                  value={h.name ?? ''}
                  onChange={(e) => onEdit(index, { name: e.target.value || undefined })}
                  onBlur={onCommit}
                  disabled={busy}
                  placeholder={intl.formatMessage({
                    id: 'admin.settings.officeHours.holidays.namePlaceholder',
                    defaultMessage: 'Name (optional)',
                  })}
                  className="typed-field min-w-40 flex-1"
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.officeHours.holidays.name',
                      defaultMessage: 'Holiday {number} name',
                    },
                    number
                  )}
                />
                <label className="flex items-center gap-2 text-xs text-muted-foreground whitespace-nowrap cursor-pointer">
                  <Checkbox
                    checked={h.recurringAnnual ?? false}
                    onCheckedChange={(checked) => onToggleRecurring(index, checked === true)}
                    disabled={busy}
                    aria-label={intl.formatMessage(
                      {
                        id: 'admin.settings.officeHours.holidays.repeats',
                        defaultMessage: 'Holiday {number} repeats every year',
                      },
                      number
                    )}
                    data-in-label
                  />
                  <FormattedMessage
                    id="admin.settings.officeHours.holidays.everyYear"
                    defaultMessage="Every year"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onRemove(index)}
                  disabled={busy}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive transition-colors"
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.officeHours.holidays.remove',
                      defaultMessage: 'Remove holiday {number}',
                    },
                    number
                  )}
                >
                  <TrashIcon className="h-4 w-4" />
                </button>
              </div>
            )
          })}
        </div>
      )}

      <div>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onAdd}>
          <PlusIcon className="h-4 w-4" />{' '}
          <FormattedMessage
            id="admin.settings.officeHours.holidays.add"
            defaultMessage="Add holiday"
          />
        </Button>
      </div>
    </div>
  )
}
