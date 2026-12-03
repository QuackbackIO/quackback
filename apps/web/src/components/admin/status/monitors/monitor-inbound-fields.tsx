/**
 * The fields of an Inbound alert monitor on the New and Edit monitor form:
 * where its webhook URL comes from, the payload shape (a preset, or the
 * fields typed by hand), how old the last Down alert may be for an
 * unattended post, and optional signing.
 */
import type { ReactNode } from 'react'
import { useIntl, type IntlShape } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem, RADIO_TILE_DOT } from '@/components/ui/radio-group'
import { cn } from '@/lib/shared/utils'
import {
  INBOUND_ALERT_PRESETS,
  INBOUND_ALERT_PRESET_IDS,
  MAX_INBOUND_STALE_MINUTES,
  MIN_INBOUND_STALE_MINUTES,
  matchingInboundPreset,
  type InboundAlertPresetId,
} from '@/lib/shared/status-inbound-alert'
import {
  MIN_SIGNING_SECRET_LENGTH,
  inboundFormFrom,
  splitValues,
  type InboundFormValues,
  type MonitorFormError,
} from './monitor-model'

/** What each preset's payload looks like, shown on its tile. */
const PRESET_SAMPLES: Record<InboundAlertPresetId, string> = {
  status_up_down: '{ "status": "down" }',
  state_alerting_ok: '{ "state": "alerting" }',
  is_up: '{ "is_up": false }',
}

type InboundError = Extract<
  MonitorFormError,
  { field: 'inboundStatePath' | 'inboundValues' | 'inboundSignatureHeader' | 'inboundSecret' }
>

export function inboundErrorMessage(intl: IntlShape, error: InboundError): string {
  switch (error.field) {
    case 'inboundStatePath':
      return intl.formatMessage({
        id: 'admin.status.monitors.inbound.error.statePath',
        defaultMessage: 'Enter the field that says the state.',
      })
    case 'inboundValues':
      return error.code === 'overlap'
        ? intl.formatMessage({
            id: 'admin.status.monitors.inbound.error.overlap',
            defaultMessage: 'A value cannot mean both Down and Up.',
          })
        : intl.formatMessage({
            id: 'admin.status.monitors.inbound.error.values',
            defaultMessage: 'Enter at least one value for Down and one for Up.',
          })
    case 'inboundSignatureHeader':
      return intl.formatMessage({
        id: 'admin.status.monitors.inbound.error.header',
        defaultMessage: 'Enter the header the signature is sent in.',
      })
    case 'inboundSecret':
      return error.code === 'too_short'
        ? intl.formatMessage(
            {
              id: 'admin.status.monitors.inbound.error.secretShort',
              defaultMessage: 'Use at least {count} characters.',
            },
            { count: MIN_SIGNING_SECRET_LENGTH }
          )
        : intl.formatMessage({
            id: 'admin.status.monitors.inbound.error.secret',
            defaultMessage: 'Enter the shared secret.',
          })
  }
}

export function InboundAlertFields({
  inbound,
  onChange,
  issued,
  errorFor,
  fieldError,
}: {
  inbound: InboundFormValues
  onChange: (next: InboundFormValues) => void
  /** The monitor already has a webhook URL (an edit of an Inbound alert monitor). */
  issued: boolean
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
  fieldError: (field: MonitorFormError['field']) => ReactNode
}) {
  const intl = useIntl()
  const set = <K extends keyof InboundFormValues>(key: K, value: InboundFormValues[K]) =>
    onChange({ ...inbound, [key]: value })
  const preset =
    matchingInboundPreset({
      statePath: inbound.statePath.trim(),
      downValues: splitValues(inbound.downValues),
      upValues: splitValues(inbound.upValues),
    }) ?? 'custom'

  function choose(id: string) {
    if (id === 'custom') return
    const next = inboundFormFrom(INBOUND_ALERT_PRESETS[id as InboundAlertPresetId])
    onChange({
      ...inbound,
      statePath: next.statePath,
      downValues: next.downValues,
      upValues: next.upValues,
      messagePath: next.messagePath,
    })
  }

  return (
    <div className="space-y-4" data-inbound-fields="">
      <div className="space-y-1.5">
        <Label>
          {intl.formatMessage({
            id: 'admin.status.monitors.inbound.webhookUrl',
            defaultMessage: 'Webhook URL',
          })}
        </Label>
        <p className="text-xs text-muted-foreground">
          {issued
            ? intl.formatMessage({
                id: 'admin.status.monitors.inbound.urlKept',
                defaultMessage:
                  'The webhook URL stays the same. Issue a new one from the monitor page.',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.inbound.urlOnSave',
                defaultMessage: 'Your webhook URL is shown when you save.',
              })}
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">
          {intl.formatMessage({
            id: 'admin.status.monitors.inbound.shape',
            defaultMessage: 'Payload shape',
          })}
        </legend>
        <RadioGroup
          value={preset}
          onValueChange={choose}
          className="grid grid-cols-2 gap-2 sm:grid-cols-4"
        >
          {[...INBOUND_ALERT_PRESET_IDS, 'custom' as const].map((id) => (
            <label
              key={id}
              data-inbound-preset={id}
              className={cn(
                'flex cursor-pointer flex-col gap-1 rounded-lg border border-border/60 p-3',
                'has-[[data-checked]]:border-foreground has-[[data-checked]]:ring-1 has-[[data-checked]]:ring-foreground',
                id === 'custom' && 'cursor-default'
              )}
            >
              <RadioGroupItem
                value={id}
                disabled={id === 'custom'}
                className={cn('sr-only', RADIO_TILE_DOT)}
              />
              <span className="font-mono text-xs">
                {id === 'custom'
                  ? intl.formatMessage({
                      id: 'admin.status.monitors.inbound.custom',
                      defaultMessage: 'Your own fields',
                    })
                  : PRESET_SAMPLES[id]}
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="inbound-state-path">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.statePath',
              defaultMessage: 'State field',
            })}
          </Label>
          <Input
            id="inbound-state-path"
            className="font-mono"
            placeholder="data.state"
            value={inbound.statePath}
            onChange={(e) => set('statePath', e.target.value)}
            aria-invalid={!!errorFor('inboundStatePath')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inbound-down-values">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.downValues',
              defaultMessage: 'Down when it is',
            })}
          </Label>
          <Input
            id="inbound-down-values"
            className="font-mono"
            placeholder="down, critical"
            value={inbound.downValues}
            onChange={(e) => set('downValues', e.target.value)}
            aria-invalid={!!errorFor('inboundValues')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inbound-up-values">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.upValues',
              defaultMessage: 'Up when it is',
            })}
          </Label>
          <Input
            id="inbound-up-values"
            className="font-mono"
            placeholder="up, ok"
            value={inbound.upValues}
            onChange={(e) => set('upValues', e.target.value)}
            aria-invalid={!!errorFor('inboundValues')}
          />
        </div>
      </div>
      {fieldError('inboundStatePath')}
      {fieldError('inboundValues')}

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="inbound-message-path">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.messagePath',
              defaultMessage: 'Message field (root cause)',
            })}
          </Label>
          <Input
            id="inbound-message-path"
            className="font-mono"
            placeholder="message"
            value={inbound.messagePath}
            onChange={(e) => set('messagePath', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inbound-alert-id-path">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.alertIdPath',
              defaultMessage: 'Alert id field',
            })}
          </Label>
          <Input
            id="inbound-alert-id-path"
            className="font-mono"
            placeholder="id"
            value={inbound.alertIdPath}
            onChange={(e) => set('alertIdPath', e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inbound-stale">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.stale',
              defaultMessage: 'Post only within',
            })}
          </Label>
          <div className="flex items-center gap-2 text-sm">
            <Input
              id="inbound-stale"
              type="number"
              min={MIN_INBOUND_STALE_MINUTES}
              max={MAX_INBOUND_STALE_MINUTES}
              className="w-24"
              value={inbound.staleMinutes}
              onChange={(e) =>
                set(
                  'staleMinutes',
                  Math.min(
                    MAX_INBOUND_STALE_MINUTES,
                    Math.max(MIN_INBOUND_STALE_MINUTES, Number(e.target.value) || 0)
                  )
                )
              }
            />
            <span className="text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.monitors.inbound.staleAfter',
                defaultMessage: 'minutes of the last alert',
              })}
            </span>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={inbound.signed}
            onCheckedChange={(c) => set('signed', c === true)}
            data-in-label
          />
          {intl.formatMessage({
            id: 'admin.status.monitors.inbound.signed',
            defaultMessage: 'Require a signature',
          })}
          <span className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.signedHint',
              defaultMessage: 'HMAC-SHA256 of the body',
            })}
          </span>
        </label>
        {!inbound.signed && (
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.unsignedWarning',
              defaultMessage:
                'Anyone with the webhook URL can send alerts. Require a signature so only your monitoring tool can.',
            })}
          </p>
        )}
        {inbound.signed && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="inbound-signature-header">
                {intl.formatMessage({
                  id: 'admin.status.monitors.inbound.signatureHeader',
                  defaultMessage: 'Signature header',
                })}
              </Label>
              <Input
                id="inbound-signature-header"
                className="font-mono"
                value={inbound.signatureHeader}
                onChange={(e) => set('signatureHeader', e.target.value)}
                aria-invalid={!!errorFor('inboundSignatureHeader')}
              />
              {fieldError('inboundSignatureHeader')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inbound-signing-secret">
                {intl.formatMessage({
                  id: 'admin.status.monitors.inbound.secret',
                  defaultMessage: 'Shared secret',
                })}
              </Label>
              <Input
                id="inbound-signing-secret"
                type="password"
                autoComplete="off"
                placeholder={
                  inbound.hasStoredSecret
                    ? intl.formatMessage({
                        id: 'admin.status.monitors.inbound.secretStored',
                        defaultMessage: 'Stored. Type to replace it.',
                      })
                    : undefined
                }
                value={inbound.signingSecret}
                onChange={(e) => set('signingSecret', e.target.value)}
                aria-invalid={!!errorFor('inboundSecret')}
              />
              {fieldError('inboundSecret')}
            </div>
          </div>
        )}
        {inbound.signed && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={inbound.timestamped}
              onCheckedChange={(c) => set('timestamped', c === true)}
              data-in-label
            />
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.timestamped',
              defaultMessage: 'Require a signed timestamp',
            })}
            <span className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.status.monitors.inbound.timestampedHint',
                defaultMessage: 'Refuses an alert sent again after 5 minutes',
              })}
            </span>
          </label>
        )}
        {inbound.signed && inbound.timestamped && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="inbound-timestamp-header">
                {intl.formatMessage({
                  id: 'admin.status.monitors.inbound.timestampHeader',
                  defaultMessage: 'Timestamp header',
                })}
              </Label>
              <Input
                id="inbound-timestamp-header"
                className="font-mono"
                value={inbound.timestampHeader}
                onChange={(e) => set('timestampHeader', e.target.value)}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
