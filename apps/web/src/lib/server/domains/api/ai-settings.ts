import type { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'
import type { AssistantToolRules } from '@/lib/shared/assistant/config'
import {
  getAssistantSettings,
  updateAssistantConfig,
  type AssistantConfigState,
} from '../settings/settings.assistant'
import { getWidgetConfig, updateWidgetAssistantDeployment } from '../settings/settings.widget'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import type { agentSettings, copilotSettings, deploymentChange } from './ai-settings-contract'

async function validateTools(rules?: AssistantToolRules) {
  if (!rules) return
  const { getToolSpecByName } = await import('../assistant/assistant.toolspec')
  if (Object.keys(rules).some((name) => getToolSpecByName(name)?.risk !== 'write')) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Use names of built-in write tools from ai tools.'
    )
  }
}

const actor = (auth: ApiAuthContext, headers: Headers) => ({ ...apiKeyAuditActor(auth), headers })
const agentView = ({ config, revision }: AssistantConfigState) => ({
  revision,
  identity: config.identity,
  ...config.agents.agent,
})
const copilotView = ({ config, revision }: AssistantConfigState) => ({
  revision,
  ...config.agents.copilot,
})

async function availability(paths: string[], side: 'agent' | 'copilot') {
  const { isAssistantConfigured } = await import('../assistant/assistant.runtime')
  return {
    aiAvailable: isAssistantConfigured(),
    managedFieldPaths: paths.filter(
      (p) =>
        p === 'assistant' ||
        p === 'assistant.agents' ||
        p.startsWith('assistant.agents.' + side) ||
        (side === 'agent' && p.startsWith('assistant.identity'))
    ),
  }
}
export async function readAgent() {
  const settings = await getAssistantSettings('fresh')
  return { ...agentView(settings), ...(await availability(settings.managedFieldPaths, 'agent')) }
}
export async function readCopilot() {
  const settings = await getAssistantSettings('fresh')
  return {
    ...copilotView(settings),
    ...(await availability(settings.managedFieldPaths, 'copilot')),
  }
}

export async function configureAgent(
  auth: ApiAuthContext,
  input: z.infer<typeof agentSettings>,
  headers: Headers
) {
  await validateTools(input.toolRules)
  return agentView(
    await updateAssistantConfig(
      input.expectedRevision,
      (current) => {
        const { agent } = current.agents
        if (input.name !== undefined) current.identity.name = input.name
        if (input.avatarUrl !== undefined) current.identity.avatarUrl = input.avatarUrl
        if (input.tone !== undefined) agent.voice.tone = input.tone
        if (input.responseLength !== undefined) agent.voice.responseLength = input.responseLength
        if (input.instructions !== undefined)
          agent.voice.additionalInstructions = input.instructions
        if (input.handoff !== undefined) agent.handoff = input.handoff
        if (input.knowledge) Object.assign(agent.knowledge, input.knowledge)
        if (input.toolRules) agent.toolRules = input.toolRules
        return current
      },
      actor(auth, headers)
    )
  )
}
export async function configureCopilot(
  auth: ApiAuthContext,
  input: z.infer<typeof copilotSettings>,
  headers: Headers
) {
  await validateTools(input.toolRules)
  return copilotView(
    await updateAssistantConfig(
      input.expectedRevision,
      (current) => {
        const { copilot } = current.agents
        if (input.qa !== undefined) copilot.capabilities.qa = input.qa
        if (input.knowledge) Object.assign(copilot.knowledge, input.knowledge)
        if (input.toolRules) copilot.toolRules = input.toolRules
        return current
      },
      actor(auth, headers)
    )
  )
}

export async function deployment() {
  const config = await getWidgetConfig('fresh')
  const current = config.messenger?.assistant
  return { enabled: current?.enabled ?? true, respond: current?.respond ?? true }
}

export function deploy(
  auth: ApiAuthContext,
  input: z.infer<typeof deploymentChange>,
  headers: Headers
) {
  const { enabled, respond, expected } = input
  return updateWidgetAssistantDeployment({ enabled, respond }, actor(auth, headers), expected)
}
