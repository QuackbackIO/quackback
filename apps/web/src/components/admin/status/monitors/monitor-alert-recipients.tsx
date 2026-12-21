/**
 * Who gets a monitor's Down alerts and Up alerts: everyone who manages the
 * status page (the default), chosen teammates, or nobody. The form's field
 * and the monitor page's summary line. Teammates come from the roster; a
 * chosen teammate who cannot act on the status page any more stops hearing
 * on the server, whatever is stored.
 */
import type { ReactNode } from 'react'
import { useIntl, type IntlShape } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAdminTeamMembers } from '@/lib/client/hooks/use-team-members'
import { cn } from '@/lib/shared/utils'
import type { AlertRecipients } from './monitor-model'

export interface Teammate {
  id: string
  name: string | null
  email: string | null
}

function teammateName(t: Teammate): string {
  return t.name?.trim() || t.email || t.id
}

/** The roster as the field and the summary read it. */
export function useAlertTeammates(): Teammate[] {
  const { data } = useAdminTeamMembers()
  return (data ?? []).map((m) => ({ id: m.id, name: m.name, email: m.email }))
}

function modeLabel(intl: IntlShape, mode: AlertRecipients['mode']): string {
  switch (mode) {
    case 'everyone':
      return intl.formatMessage({
        id: 'admin.status.monitors.alerts.everyone',
        defaultMessage: 'Everyone who manages the status page',
      })
    case 'chosen':
      return intl.formatMessage({
        id: 'admin.status.monitors.alerts.chosen',
        defaultMessage: 'Chosen teammates',
      })
    case 'off':
      return intl.formatMessage({ id: 'admin.status.monitors.alerts.off', defaultMessage: 'Off' })
  }
}

export function AlertRecipientsField({
  id,
  label,
  value,
  onChange,
  teammates,
  invalid,
  error,
}: {
  id: string
  label: string
  value: AlertRecipients
  onChange: (next: AlertRecipients) => void
  teammates: Teammate[]
  invalid: boolean
  /** The field's error line, under the control. */
  error?: ReactNode
}) {
  const intl = useIntl()
  const chosen = new Set(value.ids)
  // A stored teammate missing from the roster stays listed, so saving never drops them.
  const known = new Set(teammates.map((t) => t.id))
  const rows: Teammate[] = [
    ...teammates,
    ...value.ids.filter((x) => !known.has(x)).map((x) => ({ id: x, name: null, email: null })),
  ]
  const toggle = (teammate: string, on: boolean) =>
    onChange({
      mode: 'chosen',
      ids: on ? [...value.ids, teammate] : value.ids.filter((x) => x !== teammate),
    })

  return (
    <div
      className="grid gap-x-3 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center"
      data-alert-recipients={id}
    >
      <span id={`${id}-label`} className="text-sm">
        {label}
      </span>
      <Select
        value={value.mode}
        onValueChange={(mode) =>
          onChange({ mode: mode as AlertRecipients['mode'], ids: value.ids })
        }
      >
        <SelectTrigger
          className="w-full min-w-0"
          aria-invalid={invalid}
          aria-labelledby={`${id}-label`}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(['everyone', 'chosen', 'off'] as const).map((mode) => (
            <SelectItem key={mode} value={mode}>
              {modeLabel(intl, mode)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value.mode === 'chosen' && (
        <div
          role="group"
          aria-labelledby={`${id}-label`}
          className={cn(
            'max-h-48 overflow-y-auto rounded-lg border p-1 sm:col-start-2',
            invalid ? 'border-destructive' : 'border-border/50'
          )}
        >
          {rows.map((t) => (
            <div
              key={t.id}
              data-teammate={t.id}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50"
            >
              <Checkbox
                id={`${id}-${t.id}`}
                checked={chosen.has(t.id)}
                onCheckedChange={(c) => toggle(t.id, c === true)}
              />
              <label htmlFor={`${id}-${t.id}`} className="min-w-0 flex-1 truncate">
                {teammateName(t)}
              </label>
            </div>
          ))}
        </div>
      )}
      {error && <div className="sm:col-start-2">{error}</div>}
    </div>
  )
}

/** "Everyone who manages the status page", "Off", or the chosen teammates by name. */
export function alertRecipientsSummary(
  intl: IntlShape,
  stored: string[] | null,
  teammates: Teammate[]
): string {
  if (stored === null) return modeLabel(intl, 'everyone')
  if (stored.length === 0) return modeLabel(intl, 'off')
  const byId = new Map(teammates.map((t) => [t.id, teammateName(t)]))
  const names = stored.map((x) => byId.get(x)).filter((n): n is string => !!n)
  const unknown = stored.length - names.length
  if (names.length === 0) {
    return intl.formatMessage(
      {
        id: 'admin.status.monitors.alerts.teammates',
        defaultMessage: '{count, plural, one {# teammate} other {# teammates}}',
      },
      { count: stored.length }
    )
  }
  if (unknown === 0) return intl.formatList(names)
  return intl.formatMessage(
    {
      id: 'admin.status.monitors.alerts.namesAndMore',
      defaultMessage: '{names} and {count, plural, one {# other} other {# others}}',
    },
    { names: intl.formatList(names), count: unknown }
  )
}
