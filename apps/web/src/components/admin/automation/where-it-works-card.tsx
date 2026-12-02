import { useState } from 'react'
import { useIntl } from 'react-intl'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { FeatureFlags } from '@/lib/shared/types'
import {
  AgentPauseControl,
  useAgentStatusLine,
  type WidgetAssistantDeployment,
} from './assistant-deployment-card'
import { CopilotPauseControl, useCopilotStatusLine } from './copilot-deployment-card'

/**
 * Where Quackback AI is switched on: the Agent in Messenger and Copilot in the
 * inbox. Each row shows only to a viewer who may change it, the Agent's to
 * ai.customer.manage and Copilot's to ai.teammate.manage.
 */
export function WhereItWorksCard() {
  const intl = useIntl()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  if (!canAgent && !canCopilot) return null
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'automation.setup.whereItWorks.title',
        defaultMessage: 'Where it works',
      })}
    >
      <SettingRows>
        {canAgent && <AgentRow />}
        {canCopilot && <CopilotRow />}
      </SettingRows>
    </SettingsCard>
  )
}

function AgentRow() {
  const intl = useIntl()
  const settings = useWorkspaceSettings()
  const flags = settings?.featureFlags as FeatureFlags | undefined
  const initial = settings?.publicWidgetConfig?.messenger?.assistant
  const [deployment, setDeployment] = useState<WidgetAssistantDeployment>({
    enabled: initial?.enabled ?? true,
    respond: initial?.respond ?? true,
  })
  // The Agent answers in Messenger, which needs the Support inbox; tickets alone do not give it one.
  const inboxOn = Boolean(flags?.supportInbox)
  const ticketsOn = Boolean(flags?.supportTickets)
  const statusLine = useAgentStatusLine(deployment, inboxOn, ticketsOn)
  return (
    <SettingRow
      htmlFor="ai-setup-agent"
      label={intl.formatMessage({
        id: 'automation.setup.whereItWorks.agent',
        defaultMessage: 'Agent in Messenger',
      })}
      description={statusLine}
      control={
        <AgentPauseControl
          id="ai-setup-agent"
          deployment={deployment}
          available={inboxOn}
          ticketsOn={ticketsOn}
          onChange={setDeployment}
        />
      }
    />
  )
}

function CopilotRow() {
  const intl = useIntl()
  const statusLine = useCopilotStatusLine()
  return (
    <SettingRow
      htmlFor="ai-setup-copilot"
      label={intl.formatMessage({
        id: 'automation.setup.whereItWorks.copilot',
        defaultMessage: 'Copilot in the inbox',
      })}
      description={statusLine}
      control={<CopilotPauseControl id="ai-setup-copilot" />}
    />
  )
}
