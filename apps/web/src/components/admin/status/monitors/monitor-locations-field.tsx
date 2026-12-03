/**
 * Checked from (location checkboxes, every location by default) and "Down
 * when [X] of [Y] locations fail" (a majority by default), on New monitor
 * and Edit for a probed monitor, when there is more than one location to
 * choose from (`monitor-locations.ts`).
 */
import { useIntl } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  chosenLocations,
  effectiveQuorum,
  majorityOf,
  toggleLocation,
  type LocationOption,
} from './monitor-locations'

export function MonitorLocationsField({
  locations,
  maxLocations,
  checkSources,
  downQuorum,
  onChange,
}: {
  locations: LocationOption[]
  maxLocations: number | null
  checkSources: string[] | null
  downQuorum: number | null
  onChange: (next: { checkSources: string[] | null; downQuorum: number | null }) => void
}) {
  const intl = useIntl()
  const chosen = chosenLocations(checkSources, locations)
  const total = chosen.length
  const quorum = effectiveQuorum(downQuorum, total)
  const full = maxLocations !== null && total >= maxLocations
  const label = intl.formatMessage({
    id: 'admin.status.monitors.form.locations',
    defaultMessage: 'Checked from',
  })

  return (
    <div className="space-y-3" data-checked-from-locations="">
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">{label}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {locations.map((location) => {
            const on = chosen.some((c) => c.id === location.id)
            return (
              <div
                key={location.id}
                data-location-option={location.id}
                className="flex items-center gap-2 text-sm"
              >
                <Checkbox
                  id={`monitor-location-${location.id}`}
                  checked={on}
                  disabled={(on && total === 1) || (!on && full)}
                  onCheckedChange={(c) => {
                    const next = toggleLocation(checkSources, locations, location.id, c === true)
                    const count = chosenLocations(next, locations).length
                    // A chosen X stays within the new Y; a majority follows it.
                    onChange({
                      checkSources: next,
                      downQuorum: downQuorum === null ? null : Math.min(downQuorum, count),
                    })
                  }}
                />
                <label htmlFor={`monitor-location-${location.id}`}>{location.label}</label>
              </div>
            )
          })}
        </div>
        {maxLocations !== null && maxLocations < locations.length && (
          <p className="text-xs text-muted-foreground">
            {/* Shown only when the plan allows 2 or more, so the words never need a singular. */}
            {intl.formatMessage(
              {
                id: 'admin.status.monitors.form.locationsLimit',
                defaultMessage: 'Your plan checks each monitor from up to {count} locations.',
              },
              { count: maxLocations }
            )}
          </p>
        )}
      </fieldset>

      {total > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Label htmlFor="monitor-down-quorum" className="font-normal">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.downWhen',
              defaultMessage: 'Down when',
            })}
          </Label>
          <Select
            value={String(quorum)}
            onValueChange={(v) => {
              const x = Number(v)
              // The majority is stored as no choice, so it follows the locations.
              onChange({ checkSources, downQuorum: x === majorityOf(total) ? null : x })
            }}
          >
            <SelectTrigger
              id="monitor-down-quorum"
              className="w-20"
              aria-label={intl.formatMessage({
                id: 'admin.status.monitors.form.downQuorum',
                defaultMessage: 'Locations that must fail',
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from({ length: total }, (_, i) => i + 1).map((x) => (
                <SelectItem key={x} value={String(x)}>
                  {intl.formatNumber(x)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span>
            {intl.formatMessage(
              {
                id: 'admin.status.monitors.form.ofLocationsFail',
                defaultMessage: 'of {total} locations fail',
              },
              { total }
            )}
          </span>
        </div>
      )}
    </div>
  )
}
