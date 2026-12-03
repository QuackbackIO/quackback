/**
 * The check fields of a Port or a DNS monitor on the New and Edit monitor
 * form, each with Test now beside it and the result inline.
 *
 * - **Port**: host and port, and whether to open TLS and check the
 *   certificate.
 * - **DNS**: the name and record type, the DNS server to ask (blank asks
 *   this server's resolver), and when it is Up: whenever the name resolves,
 *   or when an answer contains or is a value.
 */
import type { ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { DNS_RECORD_TYPES, type DnsRecordType } from '@/lib/shared/status-monitor-probe'
import type { MonitorFormError, MonitorFormValues } from './monitor-model'
import { TestNowResult, type TestNowResponse } from './monitor-test-now'

type Setter = <K extends keyof MonitorFormValues>(key: K, value: MonitorFormValues[K]) => void

interface CheckFieldsProps {
  values: MonitorFormValues
  set: Setter
  errorFor: (field: MonitorFormError['field']) => MonitorFormError | undefined
  /** The message line for a field's error. */
  fieldError: (field: MonitorFormError['field']) => ReactNode
  canTest: boolean
  onTest: () => void
  testResult: TestNowResponse | undefined
}

function TestNowButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const intl = useIntl()
  return (
    <Button type="button" variant="outline" onClick={onClick} disabled={disabled}>
      {intl.formatMessage({ id: 'admin.status.monitors.testNow', defaultMessage: 'Test now' })}
    </Button>
  )
}

export function PortCheckFields(props: CheckFieldsProps) {
  const { values, set, errorFor, fieldError } = props
  const intl = useIntl()
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="monitor-host">
            {intl.formatMessage({ id: 'admin.status.monitors.form.host', defaultMessage: 'Host' })}
          </Label>
          <Input
            id="monitor-host"
            placeholder="db.example.com"
            value={values.host}
            onChange={(e) => set('host', e.target.value)}
            aria-invalid={!!errorFor('host')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="monitor-port">
            {intl.formatMessage({ id: 'admin.status.monitors.form.port', defaultMessage: 'Port' })}
          </Label>
          <Input
            id="monitor-port"
            inputMode="numeric"
            placeholder="5432"
            value={values.port}
            onChange={(e) => set('port', e.target.value)}
            aria-invalid={!!errorFor('port')}
          />
        </div>
        <TestNowButton disabled={!props.canTest} onClick={props.onTest} />
      </div>
      {fieldError('host')}
      {fieldError('port')}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={values.tls}
          onCheckedChange={(c) => set('tls', c === true)}
          data-in-label
        />
        {intl.formatMessage({
          id: 'admin.status.monitors.form.tls',
          defaultMessage: 'Use TLS and check the certificate',
        })}
      </label>
      <TestNowResult response={props.testResult} />
    </div>
  )
}

export function DnsCheckFields(props: CheckFieldsProps) {
  const { values, set, errorFor, fieldError } = props
  const intl = useIntl()
  const recordTypeLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.recordType',
    defaultMessage: 'Record type',
  })
  const upWhenLabel = intl.formatMessage({
    id: 'admin.status.monitors.form.dnsUpWhen',
    defaultMessage: 'Up when',
  })
  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="monitor-dns-name">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.dnsName',
                defaultMessage: 'Domain name',
              })}
            </Label>
            <Input
              id="monitor-dns-name"
              placeholder="example.com"
              value={values.host}
              onChange={(e) => set('host', e.target.value)}
              aria-invalid={!!errorFor('host')}
            />
          </div>
          <div className="space-y-1.5">
            <Label>{recordTypeLabel}</Label>
            <Select
              value={values.recordType}
              onValueChange={(v) => set('recordType', v as DnsRecordType)}
            >
              <SelectTrigger className="w-full" aria-label={recordTypeLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DNS_RECORD_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {type}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <TestNowButton disabled={!props.canTest} onClick={props.onTest} />
        </div>
        {fieldError('host')}
        <TestNowResult response={props.testResult} />
      </div>
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label>{upWhenLabel}</Label>
          <Select
            value={values.answerMode}
            onValueChange={(v) => set('answerMode', v as MonitorFormValues['answerMode'])}
          >
            <SelectTrigger className="w-full" aria-label={upWhenLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.dnsAny',
                  defaultMessage: 'it resolves',
                })}
              </SelectItem>
              <SelectItem value="contains">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.dnsContains',
                  defaultMessage: 'an answer contains',
                })}
              </SelectItem>
              <SelectItem value="equals">
                {intl.formatMessage({
                  id: 'admin.status.monitors.form.dnsEquals',
                  defaultMessage: 'an answer is',
                })}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        {values.answerMode !== 'any' && (
          <div className="space-y-1.5">
            <Label htmlFor="monitor-dns-answer">
              {intl.formatMessage({
                id: 'admin.status.monitors.form.dnsAnswer',
                defaultMessage: 'Expected answer',
              })}
            </Label>
            <Input
              id="monitor-dns-answer"
              placeholder={values.recordType === 'MX' ? '10 mail.example.com' : '203.0.113.10'}
              value={values.answerValue}
              onChange={(e) => set('answerValue', e.target.value)}
              aria-invalid={!!errorFor('answerValue')}
            />
            {fieldError('answerValue')}
          </div>
        )}
      </div>
      <div className="max-w-xs space-y-1.5">
        <Label htmlFor="monitor-dns-server">
          {intl.formatMessage({
            id: 'admin.status.monitors.form.dnsServer',
            defaultMessage: 'DNS server',
          })}
        </Label>
        <Input
          id="monitor-dns-server"
          placeholder={intl.formatMessage({
            id: 'admin.status.monitors.form.dnsServerDefault',
            defaultMessage: "This server's resolver",
          })}
          value={values.resolver}
          onChange={(e) => set('resolver', e.target.value)}
          aria-invalid={!!errorFor('resolver')}
        />
        {fieldError('resolver')}
      </div>
    </div>
  )
}
