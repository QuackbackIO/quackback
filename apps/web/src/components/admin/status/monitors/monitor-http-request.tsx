import { useState } from 'react'
import { useIntl } from 'react-intl'
import { XMarkIcon } from '@heroicons/react/20/solid'
import { AdjustmentsHorizontalIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { StatusComponentAdmin } from '@/lib/client/queries/status'
import { hasBadHeaderValue, isProbeHeaderName } from '@/lib/shared/status-monitor-headers'
import { MonitorDisclosure } from './monitor-disclosure'
import type { MonitorFields } from './monitor-form-types'
import { exactDuration } from './monitor-labels'
import {
  isCredentialHeader,
  needsNewSecrets,
  sameJson,
  type MonitorFormValues,
  type SecretHeaderValue,
} from './monitor-model'

type HeaderRow = SecretHeaderValue & { secret: boolean }
type Headers = Pick<MonitorFormValues, 'headers' | 'secretHeaders' | 'secretHeadersTouched'>

export function HttpRequestFields({
  values,
  set,
  original,
  fieldError,
  errorFor,
  onHeaders,
}: MonitorFields & {
  original: StatusComponentAdmin | null
  onHeaders: (v: Headers) => void
}) {
  const intl = useIntl()
  const stored = original?.checkConfig
  // The probe only permits a body on POST, even when the API supplied an empty string.
  const hasBody = stored?.body !== undefined
  const count = values.headers.length + values.secretHeaders.length
  const methods =
    values.type === 'keyword' ? (['GET', 'POST'] as const) : (['GET', 'HEAD', 'POST'] as const)
  const methodLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.method',
    defaultMessage: 'Method',
  })
  const summary = [
    values.method,
    values.expectedStatus,
    exactDuration(intl, values.timeoutSeconds),
    count > 0 &&
      intl.formatMessage(
        {
          id: 'admin.status.monitors.form.headerCount',
          defaultMessage: '{count, plural, one {# header} other {# headers}}',
        },
        { count }
      ),
    hasBody &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.bodyKept',
        defaultMessage: 'Saved request body',
      }),
    stored?.followRedirects === false &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.noRedirects',
        defaultMessage: 'Redirects off',
      }),
    values.type === 'keyword' &&
      stored?.keyword?.caseInsensitive === false &&
      intl.formatMessage({
        id: 'admin.status.monitors.form.caseSensitive',
        defaultMessage: 'Case sensitive',
      }),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <MonitorDisclosure
      title={intl.formatMessage({
        id: 'admin.status.monitors.form.httpRequest',
        defaultMessage: 'HTTP request',
      })}
      summary={<bdi>{summary}</bdi>}
      icon={<AdjustmentsHorizontalIcon className="size-4" />}
      invalid={
        !!(
          errorFor('expectedStatus') ||
          errorFor('headers') ||
          errorFor('timeoutSeconds') ||
          errorFor('secretHeaders')
        )
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="monitor-method">{methodLabel}</Label>
          <Select
            disabled={hasBody}
            value={values.method}
            onValueChange={(v) => set('method', v as MonitorFormValues['method'])}
          >
            <SelectTrigger id="monitor-method" aria-label={methodLabel} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {methods.map((method) => (
                <SelectItem key={method} value={method}>
                  {method}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="monitor-expected">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.expected',
              defaultMessage: 'Expected codes',
            })}
          </Label>
          <Input
            id="monitor-expected"
            dir="ltr"
            value={values.expectedStatus}
            onChange={(e) => set('expectedStatus', e.target.value)}
            aria-invalid={!!errorFor('expectedStatus')}
          />
          {fieldError('expectedStatus')}
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="monitor-timeout">
            {intl.formatMessage({
              id: 'admin.status.monitors.form.timeoutSeconds',
              defaultMessage: 'Timeout (seconds)',
            })}
          </Label>
          <Input
            id="monitor-timeout"
            type="number"
            min={1}
            max={30}
            step="any"
            value={values.timeoutSeconds || ''}
            onChange={(e) => set('timeoutSeconds', Number(e.target.value))}
            aria-invalid={!!errorFor('timeoutSeconds')}
          />
          {fieldError('timeoutSeconds')}
        </div>
      </div>
      <RequestHeaders
        values={values}
        errorFor={errorFor}
        onChange={onHeaders}
        moved={needsNewSecrets(values, original)}
      />
      {fieldError('headers')}
      {fieldError('secretHeaders')}
    </MonitorDisclosure>
  )
}

/** Keep input order stable while marking headers secret. The saved format uses two lists. */
function RequestHeaders({
  values,
  errorFor,
  moved,
  onChange,
}: Pick<MonitorFields, 'values' | 'errorFor'> & {
  moved: boolean
  onChange: (v: Headers) => void
}) {
  const intl = useIntl()
  const [rows, setRows] = useState<HeaderRow[]>(() => [
    ...values.headers.map((h) => ({ ...h, stored: false, secret: false })),
    ...values.secretHeaders.map((h) => ({ ...h, secret: true })),
  ])
  function update(next: HeaderRow[]) {
    setRows(next)
    const secretHeaders = next
      .filter((h) => h.secret)
      .map(({ name, value, stored }) => ({ name, value, stored }))
    onChange({
      headers: next.filter((h) => !h.secret).map(({ name, value }) => ({ name, value })),
      secretHeaders,
      secretHeadersTouched:
        values.secretHeadersTouched || !sameJson(values.secretHeaders, secretHeaders),
    })
  }
  const nameLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.headerName',
    defaultMessage: 'Name',
  })
  const valueLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.headerValue',
    defaultMessage: 'Value',
  })
  return (
    <div className="space-y-3">
      {rows.map((row, i) => {
        const edit = (patch: Partial<HeaderRow>) =>
          update(rows.map((r, j) => (i === j ? { ...r, ...patch } : r)))
        const forced = isCredentialHeader(row.name)
        const missing = errorFor('secretHeaders')
        return (
          <div key={i} className="space-y-2">
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
              <Input
                dir="ltr"
                aria-label={nameLabel}
                placeholder={nameLabel}
                value={row.name}
                disabled={row.stored}
                maxLength={128}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={!!errorFor('headers') && !isProbeHeaderName(row.name.trim())}
                onChange={(e) => {
                  const name = e.target.value
                  edit(
                    isCredentialHeader(name) && !row.secret
                      ? { name, secret: true, value: '' }
                      : { name }
                  )
                }}
              />
              <Input
                className="col-span-2 row-start-2 sm:col-span-1 sm:row-auto"
                dir="ltr"
                aria-label={valueLabel}
                type={row.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                aria-invalid={
                  (!!errorFor('headers') && hasBadHeaderValue(row.value)) ||
                  !!(
                    row.secret &&
                    !row.value &&
                    missing?.field === 'secretHeaders' &&
                    missing.name === row.name
                  )
                }
                placeholder={
                  row.stored && !moved
                    ? intl.formatMessage({
                        id: 'admin.status.monitors.form.secretKept',
                        defaultMessage: 'Saved, type to replace',
                      })
                    : valueLabel
                }
                value={row.value}
                onChange={(e) => edit({ value: e.target.value })}
              />
              <Button
                variant="ghost"
                size="icon"
                type="button"
                aria-label={intl.formatMessage({
                  id: 'admin.status.monitors.form.removeHeader',
                  defaultMessage: 'Remove',
                })}
                onClick={() => update(rows.filter((_, j) => j !== i))}
              >
                <XMarkIcon className="size-4" />
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Checkbox
                id={'monitor-secret-' + i}
                checked={row.secret}
                disabled={forced || row.stored}
                onCheckedChange={(checked) => edit({ secret: checked === true, value: '' })}
              />
              <label htmlFor={'monitor-secret-' + i}>
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.secretValue',
                  defaultMessage: 'Keep value secret',
                })}
              </label>
              {row.secret && (
                <span className="text-muted-foreground">
                  {intl.formatMessage({
                    id: 'admin.status.monitors.form.secretHint',
                    defaultMessage: 'Sent with each check and never shown again.',
                  })}
                </span>
              )}
            </div>
          </div>
        )
      })}
      {rows.length < 20 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => update([...rows, { name: '', value: '', stored: false, secret: false }])}
        >
          {intl.formatMessage({
            id: 'admin.status.monitors.form.addHeader',
            defaultMessage: '+ Add header',
          })}
        </Button>
      )}
    </div>
  )
}
