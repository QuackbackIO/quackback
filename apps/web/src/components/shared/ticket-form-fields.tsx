/**
 * Shared renderer for a ticket type's custom fields (convergence Phase 4):
 * the controlled field set the agent create dialog, the portal New-Ticket
 * form, and the Messenger New-Ticket form all render from a type's
 * `fields[]`. Pure display + per-key change callbacks; validation runs through
 * the shared `validateTicketIntakeValues` in each surface's submit path, so
 * the three never drift.
 */
import type { IntlShape } from 'react-intl'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { lazy, Suspense, useId, type ReactNode } from 'react'
import { ticketOptionName, type TicketFormField } from '@/lib/shared/tickets'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

const DateTimeInput = lazy(() => import('@/components/ui/date-time-input'))

export interface TicketFormFieldsProps {
  fields: TicketFormField[]
  values: Record<string, unknown>
  onChange: (key: string, value: unknown) => void
  /** Per-key validation messages (from validateTicketIntakeValues). */
  errors?: Record<string, string>
  /** Convergence Phase 5 (create-dialog auto-fill): keys whose current value
   *  came from the copilot's suggestion — rendered with a "✨ suggested"
   *  marker. Omit on the intake surfaces (no suggestions exist there). */
  suggestedKeys?: ReadonlySet<string>
  /** Whether a suggestion run completed; with `suggestedKeys`, unmarked keys
   *  render the muted "not suggested" state (they stay empty). */
  suggestionRun?: boolean
}

/** The per-field suggestion provenance hint (Phase 5): the ✨ marker a
 *  suggested value carries, or the muted not-suggested state once a run
 *  completed without answering this field. Null on surfaces without
 *  suggestions (both props omitted). */
function suggestionMarker(
  intl: IntlShape,
  field: TicketFormField,
  suggestedKeys: ReadonlySet<string> | undefined,
  suggestionRun: boolean | undefined,
  id: string
): ReactNode {
  if (suggestedKeys?.has(field.key)) {
    return (
      <span id={id} className="ms-1 text-xs text-primary">
        {intl.formatMessage({ id: 'tickets.fields.suggested', defaultMessage: '✨ suggested' })}
      </span>
    )
  }
  if (suggestionRun) {
    return (
      <span id={id} className="ms-1 text-xs text-muted-foreground/70">
        {intl.formatMessage({
          id: 'tickets.fields.notSuggested',
          defaultMessage: '(not suggested)',
        })}
      </span>
    )
  }
  return null
}

/** The visual required mark; the control carries aria-required instead. */
function RequiredMark({ field }: { field: TicketFormField }) {
  if (!field.required) return null
  return (
    <span aria-hidden className="ms-0.5 text-destructive">
      *
    </span>
  )
}

function FieldLabel({ field, htmlFor }: { field: TicketFormField; htmlFor: string }) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">
      {field.label}
      <RequiredMark field={field} />
    </label>
  )
}

export function TicketFormFields({
  fields,
  values,
  onChange,
  errors,
  suggestedKeys,
  suggestionRun,
}: TicketFormFieldsProps) {
  const intl = useOptionalIntl()
  const idPrefix = useId()
  if (fields.length === 0) return null
  return (
    <>
      {fields.map((field) => {
        const id = `${idPrefix}-${field.key}`
        // The suggestion state sits beside the label but describes the control,
        // so it is not read as part of the field's name.
        const marker = suggestionMarker(
          intl,
          field,
          suggestedKeys,
          suggestionRun,
          `${id}-suggestion`
        )
        const a11y = {
          'aria-required': field.required || undefined,
          'aria-describedby': marker ? `${id}-suggestion` : undefined,
        }
        return (
          <div key={field.key} className="space-y-1.5">
            {field.type !== 'checkbox' && (
              <div>
                <FieldLabel field={field} htmlFor={id} />
                {marker}
              </div>
            )}
            {field.type === 'text' && (
              <Input
                id={id}
                {...a11y}
                value={(values[field.key] as string) ?? ''}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}
            {field.type === 'long_text' && (
              <Textarea
                id={id}
                {...a11y}
                value={(values[field.key] as string) ?? ''}
                onChange={(e) => onChange(field.key, e.target.value)}
                rows={3}
              />
            )}
            {field.type === 'number' && (
              <Input
                id={id}
                {...a11y}
                type="number"
                value={(values[field.key] as string) ?? ''}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}
            {field.type === 'date' && (
              <Input
                id={id}
                {...a11y}
                type="date"
                value={(values[field.key] as string) ?? ''}
                onChange={(e) => onChange(field.key, e.target.value)}
              />
            )}
            {field.type === 'date_time' && (
              <Suspense fallback={<div className="h-9" />}>
                <DateTimeInput
                  id={id}
                  {...a11y}
                  value={values[field.key]}
                  partial="?"
                  onChange={(moment) => onChange(field.key, moment)}
                  className="h-9"
                />
              </Suspense>
            )}
            {field.type === 'select' && (
              <Select
                value={ticketOptionName(field, (values[field.key] as string) ?? '')}
                onValueChange={(v) => onChange(field.key, v)}
              >
                <SelectTrigger id={id} {...a11y} className="w-full">
                  <SelectValue
                    placeholder={intl.formatMessage({
                      id: 'tickets.fields.selectPlaceholder',
                      defaultMessage: 'Select…',
                    })}
                  />
                </SelectTrigger>
                <SelectContent>
                  {(field.options ?? []).map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {opt}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {field.type === 'checkbox' && (
              <div className="flex items-center">
                <label className="flex items-center gap-2">
                  <Checkbox
                    {...a11y}
                    checked={values[field.key] === true}
                    onCheckedChange={(v) => onChange(field.key, v === true)}
                    data-in-label
                  />
                  <span className="text-xs font-medium text-muted-foreground">
                    {field.label}
                    <RequiredMark field={field} />
                  </span>
                </label>
                {marker}
              </div>
            )}
            {errors?.[field.key] && (
              <p className="text-[11px] text-destructive">{errors[field.key]}</p>
            )}
          </div>
        )
      })}
    </>
  )
}
