import { useState } from 'react'
import { useIntl, type IntlShape } from 'react-intl'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { CodeBracketIcon } from '@heroicons/react/20/solid'
import { MonitorDisclosure } from './monitor-disclosure'
import { MAX_INBOUND_ALERT_BYTES, matchingInboundPreset } from '@/lib/shared/status-inbound-alert'
import { mapInboundAlert, readPath } from '@/lib/shared/status-inbound-mapping'
import {
  inboundMappingFromForm,
  validateInboundFields,
  type InboundFormValues,
} from './monitor-model'

function resultFor(intl: IntlShape, sample: string, inbound: InboundFormValues) {
  if (!sample.trim()) return null
  if (new TextEncoder().encode(sample).length > MAX_INBOUND_ALERT_BYTES)
    return intl.formatMessage({
      id: 'admin.status.monitors.inbound.tooLarge',
      defaultMessage: 'Use a JSON body of 64 KiB or less.',
    })
  let body: unknown
  try {
    body = JSON.parse(sample)
  } catch {
    return intl.formatMessage({
      id: 'admin.status.monitors.inbound.badJson',
      defaultMessage: 'Invalid JSON. Check the quotes, brackets and commas.',
    })
  }
  const mapping = inboundMappingFromForm(inbound)
  const { statePath } = mapping
  if (validateInboundFields(inbound).length)
    return intl.formatMessage({
      id: 'admin.status.monitors.inbound.fixMapping',
      defaultMessage: 'Enter a valid state field and distinct Down and Up values.',
    })
  if (readPath(body, statePath) === undefined)
    return intl.formatMessage(
      {
        id: 'admin.status.monitors.inbound.missing',
        defaultMessage: 'Ignored. The sample has no field at {path}.',
      },
      { path: statePath }
    )
  const alert = mapInboundAlert(body, mapping)
  if (!alert)
    return intl.formatMessage({
      id: 'admin.status.monitors.inbound.unmatched',
      defaultMessage: 'Ignored. The state matches neither Down nor Up.',
    })
  return alert.verdict === 'up'
    ? intl.formatMessage({
        id: 'admin.status.monitors.inbound.matchUp',
        defaultMessage: 'Matches Up. This signals a healthy service.',
      })
    : intl.formatMessage({
        id: 'admin.status.monitors.inbound.matchDown',
        defaultMessage: 'Matches Down. This signals a failure.',
      })
}

export function InboundPreview({ inbound }: { inbound: InboundFormValues }) {
  const intl = useIntl()
  const [sample, setSample] = useState('')
  const preset = matchingInboundPreset(inboundMappingFromForm(inbound))
  const title = intl.formatMessage({
    id: 'admin.status.monitors.inbound.preview',
    defaultMessage: 'Preview a JSON alert',
  })
  const examples = {
    status_up_down: ['{"status":"down"}', '{"status":"up"}'],
    state_alerting_ok: ['{"state":"alerting"}', '{"state":"ok"}'],
    is_up: ['{"is_up":false}', '{"is_up":true}'],
  }
  const result = resultFor(intl, sample, inbound)
  return (
    <MonitorDisclosure
      title={title}
      icon={<CodeBracketIcon className="size-4" />}
      summary={result}
      hideSummaryWhenOpen
    >
      {preset && (
        <div className="flex flex-wrap gap-2">
          {examples[preset].map((body) => (
            <Button
              key={body}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSample(body)}
            >
              <code dir="ltr">{body}</code>
            </Button>
          ))}
        </div>
      )}
      <p id="inbound-preview-hint" className="text-xs text-muted-foreground">
        {intl.formatMessage({
          id: 'admin.status.monitors.inbound.previewHelp',
          defaultMessage:
            'Paste sample JSON without secrets. This checks the mapping in your browser only. It sends no alert and leaves the monitor unchanged.',
        })}
      </p>
      <Textarea
        id="inbound-example"
        aria-label={title}
        aria-describedby="inbound-preview-hint"
        dir="ltr"
        spellCheck={false}
        autoComplete="off"
        className="min-h-12 max-h-40 bg-background font-mono"
        placeholder={preset ? examples[preset][1] : undefined}
        value={sample}
        onChange={(e) => setSample(e.target.value)}
      />
      <p role="status" className="text-sm font-medium break-words empty:hidden">
        {result}
      </p>
    </MonitorDisclosure>
  )
}
