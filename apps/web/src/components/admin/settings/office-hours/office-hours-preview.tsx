import { useEffect, useMemo, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import {
  isValidTimeZone,
  isWithinOfficeHours,
  nextOpenAt,
  type OfficeHoursSchedule,
} from '@/lib/shared/office-hours'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { OFFICE_HOURS_WORDS } from './office-hours-words'

/** "Open now" / "Opens <when>" line, computed with the shared resolver. */
export function OfficeHoursPreview({ schedule }: { schedule: OfficeHoursSchedule }) {
  const formatDate = useLocalDateFormatter()
  // Compute after mount only, so the SSR pass and the first client render match.
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => {
    setNow(new Date())
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  const { open, opensAt } = useMemo(() => {
    if (!now) return { open: false, opensAt: null as Date | null }
    return { open: isWithinOfficeHours(schedule, now), opensAt: nextOpenAt(schedule, now) }
  }, [schedule, now])

  if (!now) return null

  const opensLabel =
    opensAt &&
    formatDate(opensAt, {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: isValidTimeZone(schedule.timezone) ? schedule.timezone : undefined,
    })

  return (
    <div className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/40 px-3 py-2 text-sm">
      <span
        className={
          open ? 'size-2 rounded-full bg-success' : 'size-2 rounded-full bg-muted-foreground/40'
        }
        aria-hidden
      />
      {open ? (
        <span className="font-medium text-foreground">
          <FormattedMessage
            id="admin.settings.officeHours.preview.open"
            defaultMessage="Open now"
          />
        </span>
      ) : opensLabel ? (
        <span className="text-muted-foreground">
          <FormattedMessage
            id="admin.settings.officeHours.preview.opens"
            defaultMessage="Closed · opens <strong>{when}</strong>"
            values={{
              when: opensLabel,
              strong: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
            }}
          />
        </span>
      ) : (
        <span className="text-muted-foreground">
          <FormattedMessage {...OFFICE_HOURS_WORDS.closed} />
        </span>
      )}
    </div>
  )
}
