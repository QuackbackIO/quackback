import { resource } from './resource'
import { agentSettings, copilotSettings, deploymentChange } from '../ai-settings-contract'
import { z } from 'zod'
const info = { aiAvailable: z.boolean(), managedFieldPaths: z.array(z.string()) }
const common = {
  revision: z.number(),
  toolRules: z.record(z.string(), z.enum(['ask', 'allow', 'deny'])),
  knowledge: z.record(z.string(), z.boolean()),
}
const agent = z.object({
  ...common,
  identity: z.object({ name: z.string(), avatarUrl: z.string().nullable() }),
  voice: z.object({
    tone: z.string(),
    responseLength: z.string(),
    additionalInstructions: z.string(),
  }),
  handoff: z.boolean(),
})
const copilot = z.object({ ...common, capabilities: z.object({ qa: z.boolean() }) })
const state = z.object({ enabled: z.boolean(), respond: z.boolean() })

resource('/ai/agent', 'Quackback AI', {
  get: {
    summary: 'Read AI Agent identity, voice, knowledge, handoff, tool rules and revision',
    data: agent.extend(info),
  },
  patch: {
    summary: 'Change customer-facing AI Agent settings at the reviewed revision',
    body: agentSettings,
    data: agent,
  },
})
resource('/ai/copilot', 'Quackback AI', {
  get: {
    summary: 'Read Copilot capabilities, knowledge, tool rules and revision',
    data: copilot.extend(info),
  },
  patch: {
    summary: 'Change Copilot settings at the reviewed revision',
    body: copilotSettings,
    data: copilot,
  },
})
resource('/ai/agent/deployment', 'Quackback AI', {
  get: { summary: 'Read AI Agent deployment in the messenger', data: state },
  put: {
    summary: 'Change whether AI Agent can respond in the messenger',
    body: deploymentChange,
    data: state,
  },
})
