import { useId } from 'react'
import { useIntl } from 'react-intl'
import { Switch } from '@/components/ui/switch'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

/**
 * The Agent and Copilot switch tiles: which assistants use a skill, a guidance
 * rule or a knowledge item. A side the viewer may not manage is shown but
 * cannot be switched (the server refuses it too).
 */
export function AgentCopilotSwitches({
  value,
  onChange,
  disabled,
}: {
  value: AssistantAvailability
  onChange: (next: AssistantAvailability) => void
  disabled?: { agent?: boolean; copilot?: boolean }
}) {
  const intl = useIntl()
  const id = useId()
  const tiles = [
    {
      side: 'agent' as const,
      label: intl.formatMessage({
        id: 'automation.agent.guidance.agent.agent',
        defaultMessage: 'Agent',
      }),
    },
    {
      side: 'copilot' as const,
      label: intl.formatMessage({
        id: 'automation.agent.guidance.agent.copilot',
        defaultMessage: 'Copilot',
      }),
    },
  ]
  return (
    <div className="flex gap-2.5">
      {tiles.map(({ side, label }) => (
        <div
          key={side}
          className="flex flex-1 items-center justify-between rounded-lg border border-border px-3 py-2"
        >
          <span id={`${id}-${side}`} className="text-[13px] font-semibold">
            {label}
          </span>
          <Switch
            aria-labelledby={`${id}-${side}`}
            checked={value[side]}
            disabled={disabled?.[side]}
            onCheckedChange={(checked) => onChange({ ...value, [side]: checked })}
          />
        </div>
      ))}
    </div>
  )
}
