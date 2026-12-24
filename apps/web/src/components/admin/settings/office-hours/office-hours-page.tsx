import { useMemo, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import {
  isValidTimeZone,
  officeHoursScheduleSchema,
  zonedParts,
  DEFAULT_OFFICE_HOURS_SCHEDULE,
  type OfficeHoursSchedule,
  type OfficeHoursInterval,
  type OfficeHoursHoliday,
} from '@/lib/shared/office-hours'
import { AUTOSAVE } from '@/lib/client/autosave'
import { updateOfficeHoursFn } from '@/lib/server/functions/settings'
import { officeHoursQuery } from './office-hours-query'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Combobox } from '@/components/ui/combobox'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { OfficeHoursPreview } from './office-hours-preview'
import { OfficeHoursWeek } from './office-hours-week'
import { OfficeHoursHolidays } from './office-hours-holidays'

/** IANA zones for the timezone picker; resolved once at module load. */
const TIME_ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return ['UTC']
  }
})()

/** Local timezone, used to seed a fresh schedule so times read sensibly. */
function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Today rendered in `tz` as 'YYYY-MM-DD' — seeds a fresh holiday row. */
function todayInScheduleTz(tz: string): string {
  const { year, month, day } = zonedParts(isValidTimeZone(tz) ? tz : 'UTC', new Date())
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${year}-${pad(month)}-${pad(day)}`
}

/** A sensible starter when an admin first enables office hours: Mon–Fri 9–5. */
function starterIntervals(): OfficeHoursInterval[] {
  return [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' }))
}

/** Validity mirrors the server exactly by reusing the shared write-time schema. */
function isScheduleValid(schedule: OfficeHoursSchedule): boolean {
  return officeHoursScheduleSchema.safeParse(schedule).success
}

export function OfficeHoursPage() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const { data } = useSuspenseQuery(officeHoursQuery)
  const [schedule, setSchedule] = useState<OfficeHoursSchedule>(
    data ?? DEFAULT_OFFICE_HOURS_SCHEDULE
  )
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (next: OfficeHoursSchedule) => updateOfficeHoursFn({ data: next }),
    meta: AUTOSAVE,
    onSuccess: (saved) => {
      setSchedule(saved)
      queryClient.setQueryData(officeHoursQuery.queryKey, saved)
    },
  })

  // Persist the whole schedule (arrays replace, never merge). Invalid drafts
  // (e.g. equal start/end) update local state but aren't sent.
  function save(next: OfficeHoursSchedule) {
    if (!isScheduleValid(next)) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.officeHours.page.invalid',
          defaultMessage:
            'Each window needs a start and end time that differ, and every holiday needs a valid date.',
        })
      )
      return
    }
    setError(null)
    mutation.mutate(next)
  }

  // Discrete controls (toggle, timezone, add/remove, copy) save on change.
  function apply(next: OfficeHoursSchedule) {
    setSchedule(next)
    save(next)
  }

  const tzOptions = useMemo(() => {
    const zones = TIME_ZONES.includes(schedule.timezone)
      ? TIME_ZONES
      : [schedule.timezone, ...TIME_ZONES]
    return zones.map((tz) => ({ value: tz, label: tz.replace(/_/g, ' ') }))
  }, [schedule.timezone])

  const isBusy = mutation.isPending
  const [pendingRemoval, setPendingRemoval] = useState<{
    kind: 'window' | 'holiday'
    index: number
  } | null>(null)

  function onToggleEnabled(checked: boolean) {
    apply({
      enabled: checked,
      timezone:
        schedule.timezone && schedule.timezone !== 'UTC' ? schedule.timezone : localTimeZone(),
      intervals:
        checked && schedule.intervals.length === 0 ? starterIntervals() : schedule.intervals,
      // Holidays survive the toggle; they're simply inert while disabled.
      holidays: schedule.holidays,
    })
  }

  // Time inputs edit local state on change and persist on blur, so typing a
  // time doesn't fire a save per keystroke.
  function editInterval(index: number, patch: Partial<OfficeHoursInterval>) {
    setSchedule((s) => ({
      ...s,
      intervals: s.intervals.map((iv, i) => (i === index ? { ...iv, ...patch } : iv)),
    }))
  }

  function addInterval(day: number) {
    apply({
      ...schedule,
      intervals: [...schedule.intervals, { day, start: '09:00', end: '17:00' }],
    })
  }

  function removeInterval(index: number) {
    apply({ ...schedule, intervals: schedule.intervals.filter((_, i) => i !== index) })
  }

  function copyDayToAll(day: number) {
    const source = schedule.intervals.filter((iv) => iv.day === day)
    const cloned: OfficeHoursInterval[] = []
    for (let d = 0; d <= 6; d++) {
      for (const iv of source) cloned.push({ day: d, start: iv.start, end: iv.end })
    }
    apply({ ...schedule, intervals: cloned })
  }

  // Holidays mirror the interval editors: add/remove/the recurring toggle save
  // on change, the date + name inputs edit local state and persist on blur.
  function editHoliday(index: number, patch: Partial<OfficeHoursHoliday>) {
    setSchedule((s) => ({
      ...s,
      holidays: (s.holidays ?? []).map((h, i) => (i === index ? { ...h, ...patch } : h)),
    }))
  }

  function addHoliday() {
    apply({
      ...schedule,
      holidays: [
        ...(schedule.holidays ?? []),
        // Seed a valid date (today in the schedule timezone) so the save lands.
        { date: todayInScheduleTz(schedule.timezone), recurringAnnual: false },
      ],
    })
  }

  function toggleHolidayRecurring(index: number, recurringAnnual: boolean) {
    apply({
      ...schedule,
      holidays: (schedule.holidays ?? []).map((h, i) =>
        i === index ? { ...h, recurringAnnual } : h
      ),
    })
  }

  function removeHoliday(index: number) {
    apply({ ...schedule, holidays: (schedule.holidays ?? []).filter((_, i) => i !== index) })
  }

  const holidays = schedule.holidays ?? []
  return (
    <SettingsPage page="/admin/settings/office-hours">
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.officeHours.page.title',
          defaultMessage: 'Availability',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.officeHours.page.description',
          defaultMessage: 'Off means available 24/7.',
        })}
      >
        <div className="space-y-5">
          <SettingRows>
            <SettingRow
              label={intl.formatMessage({
                id: 'admin.settings.officeHours.page.enable',
                defaultMessage: 'Set office hours',
              })}
              description={intl.formatMessage({
                id: 'admin.settings.officeHours.page.enableDescription',
                defaultMessage: "Customers see when you'll be back.",
              })}
              htmlFor="office-hours-enabled"
              control={
                <Switch
                  id="office-hours-enabled"
                  checked={schedule.enabled}
                  onCheckedChange={onToggleEnabled}
                  disabled={isBusy}
                />
              }
            />
          </SettingRows>

          {schedule.enabled && (
            <>
              <OfficeHoursPreview schedule={schedule} />

              <div className="space-y-1.5">
                <Label>
                  <FormattedMessage
                    id="admin.settings.officeHours.page.timezone"
                    defaultMessage="Timezone"
                  />
                </Label>
                {/* Timezone ids are code and read left to right. */}
                <div dir="ltr" className="w-full max-w-sm">
                  <Combobox
                    value={schedule.timezone}
                    onValueChange={(tz) => apply({ ...schedule, timezone: tz })}
                    options={tzOptions}
                    ariaLabel={intl.formatMessage({
                      id: 'admin.settings.officeHours.page.timezone',
                      defaultMessage: 'Timezone',
                    })}
                    searchPlaceholder={intl.formatMessage({
                      id: 'admin.settings.officeHours.page.searchTimezones',
                      defaultMessage: 'Search timezones…',
                    })}
                    className="w-full"
                    disabled={isBusy}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  <FormattedMessage
                    id="admin.settings.officeHours.page.timezoneHint"
                    defaultMessage="All the times below are interpreted in this timezone."
                  />
                </p>
              </div>

              <OfficeHoursWeek
                intervals={schedule.intervals}
                busy={isBusy}
                onEdit={editInterval}
                onCommit={() => save(schedule)}
                onAdd={addInterval}
                onCopyToAll={copyDayToAll}
                onRemove={(index) => setPendingRemoval({ kind: 'window', index })}
              />

              <p className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.officeHours.page.overnight"
                  defaultMessage="A window whose end is earlier than its start runs overnight into the next day (for example 22:00 to 06:00)."
                />
              </p>

              <OfficeHoursHolidays
                holidays={holidays}
                busy={isBusy}
                onEdit={editHoliday}
                onCommit={() => save(schedule)}
                onToggleRecurring={toggleHolidayRecurring}
                onAdd={addHoliday}
                onRemove={(index) => setPendingRemoval({ kind: 'holiday', index })}
              />

              {error && <p className="text-xs text-destructive">{error}</p>}
            </>
          )}
        </div>
      </SettingsCard>
      <ConfirmDialog
        open={pendingRemoval !== null}
        onOpenChange={(open) => !open && setPendingRemoval(null)}
        title={
          pendingRemoval?.kind === 'holiday'
            ? intl.formatMessage({
                id: 'admin.settings.officeHours.remove.holidayTitle',
                defaultMessage: 'Delete holiday?',
              })
            : intl.formatMessage({
                id: 'admin.settings.officeHours.remove.windowTitle',
                defaultMessage: 'Delete window?',
              })
        }
        description={
          pendingRemoval?.kind === 'holiday'
            ? intl.formatMessage({
                id: 'admin.settings.officeHours.remove.holidayDescription',
                defaultMessage: 'That day no longer counts as closed.',
              })
            : intl.formatMessage({
                id: 'admin.settings.officeHours.remove.windowDescription',
                defaultMessage: 'That window no longer counts as open.',
              })
        }
        confirmLabel={
          pendingRemoval?.kind === 'holiday'
            ? intl.formatMessage({
                id: 'admin.settings.officeHours.remove.holidayConfirm',
                defaultMessage: 'Delete holiday',
              })
            : intl.formatMessage({
                id: 'admin.settings.officeHours.remove.windowConfirm',
                defaultMessage: 'Delete window',
              })
        }
        variant="destructive"
        onConfirm={() => {
          if (pendingRemoval?.kind === 'holiday') removeHoliday(pendingRemoval.index)
          else if (pendingRemoval) removeInterval(pendingRemoval.index)
          setPendingRemoval(null)
        }}
      />
    </SettingsPage>
  )
}
