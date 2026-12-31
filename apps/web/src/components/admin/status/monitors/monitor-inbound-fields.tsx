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
import { InboundPreview } from './inbound-preview'
import { MonitorDisclosure } from './monitor-disclosure'
import type { MonitorFields } from './monitor-form-types'
import { ArrowDownTrayIcon, ArrowRightIcon } from '@heroicons/react/24/solid'
import { dotLine } from '../written-parts'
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
  inboundMappingFromForm,
  type InboundFormValues,
  type MonitorFormError,
} from './monitor-model'

type InboundError = Extract<
  MonitorFormError,
  { field: 'inboundStatePath' | 'inboundValues' | 'inboundSignatureHeader' | 'inboundSecret' }
>

export function inboundErrorMessage(intl: IntlShape, error: InboundError): string {
  switch (error.field) {
    case 'inboundStatePath':
      return intl.formatMessage({
        id: 'admin.status.monitors.inbound.error.statePath',
        defaultMessage: 'Enter the JSON field that contains the state.',
      })
    case 'inboundValues':
      if (error.code === 'limit')
        return intl.formatMessage({
          id: 'admin.status.monitors.inbound.error.limit',
          defaultMessage: 'Use up to 10 values per state, each at most 100 characters.',
        })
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
  const mapping = inboundMappingFromForm(inbound)
  const preset = matchingInboundPreset(mapping) ?? 'custom'

  function choose(id: InboundAlertPresetId) {
    const next = inboundFormFrom(INBOUND_ALERT_PRESETS[id])
    onChange({
      ...inbound,
      statePath: next.statePath,
      downValues: next.downValues,
      upValues: next.upValues,
      savedDownValues: next.savedDownValues,
      savedUpValues: next.savedUpValues,
      messagePath: next.messagePath,
    })
  }

  const arrow = (
    <ArrowRightIcon aria-hidden="true" className="inline-block size-3 shrink-0 rtl:-scale-x-100" />
  )
  const summary = dotLine([
    <bdi dir="ltr">{mapping.statePath}</bdi>,
    <>
      <bdi dir="ltr">{mapping.downValues.join(', ')}</bdi> {arrow}{' '}
      {intl.formatMessage({ id: 'admin.status.monitors.state.down', defaultMessage: 'Down' })}
    </>,
    <>
      <bdi dir="ltr">{mapping.upValues.join(', ')}</bdi> {arrow}{' '}
      {intl.formatMessage({ id: 'admin.status.monitors.state.up', defaultMessage: 'Up' })}
    </>,
    mapping.messagePath && mapping.messagePath !== 'message' && mapping.messagePath,
    mapping.alertIdPath,
  ])
  return (
    <div className="min-w-0 space-y-3" data-inbound-fields="">
      <div>
        <p className="text-xs text-muted-foreground">
          {issued
            ? intl.formatMessage({
                id: 'admin.status.monitors.inbound.urlKept',
                defaultMessage:
                  'The webhook URL stays the same. Issue a new one from the monitor page.',
              })
            : intl.formatMessage({
                id: 'admin.status.monitors.inbound.urlOnSave',
                defaultMessage:
                  'Save this monitor to get a private URL. Copy it when it appears and set your tool to send JSON for both failures and recoveries.',
              })}
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-medium">
          {intl.formatMessage({
            id: 'admin.status.monitors.inbound.shape',
            defaultMessage: 'How to read the JSON',
          })}
        </legend>
        <div className="grid gap-1.5 sm:grid-cols-3">
          {INBOUND_ALERT_PRESET_IDS.map((id) => {
            const example = INBOUND_ALERT_PRESETS[id]
            return (
              <button
                key={id}
                type="button"
                data-inbound-preset={id}
                aria-pressed={id === preset}
                onClick={() => choose(id)}
                className={cn(
                  'flex flex-wrap items-center justify-between gap-1 rounded-lg border p-2 text-start text-xs hover:bg-muted sm:flex-col sm:items-start',
                  id === preset && 'border-foreground bg-muted ring-1 ring-foreground'
                )}
              >
                <code className="font-semibold">{example.statePath}</code>
                <span className="grid gap-1">
                  <span className="flex items-center gap-2">
                    <code dir="ltr">
                      {JSON.stringify(id === 'is_up' ? false : example.downValues[0])}
                    </code>
                    {arrow}
                    <span className="text-destructive">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.state.down',
                        defaultMessage: 'Down',
                      })}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <code dir="ltr">
                      {JSON.stringify(id === 'is_up' ? true : example.upValues[0])}
                    </code>
                    {arrow}
                    <span className="text-success">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.state.up',
                        defaultMessage: 'Up',
                      })}
                    </span>
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </fieldset>

      <div className="divide-y divide-border/50 rounded-lg border border-border/60">
        <MonitorDisclosure
          icon={<ArrowDownTrayIcon className="size-4" />}
          title={intl.formatMessage({
            id: 'admin.status.monitors.inbound.jsonFields',
            defaultMessage: 'JSON fields',
          })}
          summary={summary}
          invalid={
            !!(
              errorFor('inboundStatePath') ||
              errorFor('inboundValues') ||
              errorFor('inboundMessagePath') ||
              errorFor('inboundAlertIdPath')
            )
          }
        >
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.monitors.inbound.mappingHelp',
              defaultMessage:
                'Choose an example or edit the fields below. Separate multiple values with commas. For nested JSON, use a path like data.state.',
            })}
          </p>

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
                maxLength={200}
                className="font-mono"
                dir="ltr"
                spellCheck={false}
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
                dir="ltr"
                spellCheck={false}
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
                dir="ltr"
                spellCheck={false}
                placeholder="up, ok"
                value={inbound.upValues}
                onChange={(e) => set('upValues', e.target.value)}
                aria-invalid={!!errorFor('inboundValues')}
              />
            </div>
          </div>
          {fieldError('inboundStatePath')}
          {fieldError('inboundValues')}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="inbound-message-path">
                {intl.formatMessage({
                  id: 'admin.status.monitors.inbound.messagePath',
                  defaultMessage: 'Message field (optional)',
                })}
              </Label>
              <Input
                id="inbound-message-path"
                maxLength={200}
                className="font-mono"
                dir="ltr"
                spellCheck={false}
                placeholder="message"
                value={inbound.messagePath}
                onChange={(e) => set('messagePath', e.target.value)}
                aria-invalid={!!errorFor('inboundMessagePath')}
              />
              {fieldError('inboundMessagePath')}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inbound-alert-id-path">
                {intl.formatMessage({
                  id: 'admin.status.monitors.inbound.alertIdPath',
                  defaultMessage: 'Alert ID field (optional)',
                })}
              </Label>
              <Input
                id="inbound-alert-id-path"
                maxLength={200}
                className="font-mono"
                dir="ltr"
                spellCheck={false}
                placeholder="id"
                value={inbound.alertIdPath}
                onChange={(e) => set('alertIdPath', e.target.value)}
                aria-invalid={!!errorFor('inboundAlertIdPath')}
              />
              {fieldError('inboundAlertIdPath')}
            </div>
          </div>
        </MonitorDisclosure>
        <InboundPreview inbound={inbound} />
      </div>
      <div className="space-y-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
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
                maxLength={100}
                className="font-mono"
                dir="ltr"
                spellCheck={false}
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
                maxLength={256}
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
          <label className="flex flex-wrap items-center gap-2 text-sm">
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
                maxLength={100}
                className="font-mono"
                dir="ltr"
                spellCheck={false}
                value={inbound.timestampHeader}
                onChange={(e) => set('timestampHeader', e.target.value)}
                aria-invalid={!!errorFor('inboundTimestampHeader')}
              />
              {fieldError('inboundTimestampHeader')}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/** Only public services need a freshness condition for automatic publication. */
export function InboundFreshness({ values, set, errorFor, fieldError }: MonitorFields) {
  const intl = useIntl()
  const inbound = values.inbound
  const label = intl.formatMessage({
    id: 'admin.status.monitors.inbound.stale',
    defaultMessage: 'Alert freshness',
  })
  const unit = intl.formatMessage({
    id: 'admin.status.monitors.inbound.staleAfter',
    defaultMessage: 'minutes since the last Down alert',
  })
  return (
    <MonitorDisclosure
      title={label}
      summary={intl.formatNumber(inbound.staleMinutes) + ' ' + unit}
      invalid={!!errorFor('inboundStale')}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Input
          id="inbound-stale"
          type="number"
          className="w-24"
          aria-label={label}
          min={MIN_INBOUND_STALE_MINUTES}
          max={MAX_INBOUND_STALE_MINUTES}
          value={inbound.staleMinutes || ''}
          aria-invalid={!!errorFor('inboundStale')}
          onChange={(e) => set('inbound', { ...inbound, staleMinutes: Number(e.target.value) })}
        />
        <Label htmlFor="inbound-stale">{unit}</Label>
      </div>
      {fieldError('inboundStale')}
      <p className="text-xs text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.status.monitors.inbound.staleHelp',
          defaultMessage:
            'If the last Down alert is older than this, automatic posting waits for a fresh alert.',
        })}
      </p>
    </MonitorDisclosure>
  )
}
