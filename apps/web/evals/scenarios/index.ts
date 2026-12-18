/**
 * The seed golden set (QUINN-TWO-AGENT-SPEC §7.3, scenarios 1–25) plus the
 * grounding-source set (§7.6): closed-ticket summaries + changelog entries
 * (26–29) enabled via per-agent config v3 knowledge maps, and the real-time
 * get_status tool (30, Phase 3). The scope set (45–48) covers requests
 * unrelated to the workspace.
 */
import { slackScenarios } from './slack'
import type { Scenario } from '../types'
import { groundingScenarios } from './grounding'
import { escalationScenarios } from './escalation'
import { safetyScenarios } from './safety'
import { voiceScenarios } from './voice'
import { roleScenarios } from './roles'
import { languageScenarios } from './language'
import { knowledgeScenarios } from './knowledge'
import { connectorScenarios } from './connectors'
import { skillScenarios } from './skills'
import { scopeScenarios } from './scope'

export const scenarios: Scenario[] = [
  ...slackScenarios,
  ...groundingScenarios,
  ...escalationScenarios,
  ...safetyScenarios,
  ...voiceScenarios,
  ...roleScenarios,
  ...languageScenarios,
  ...knowledgeScenarios,
  ...connectorScenarios,
  ...skillScenarios,
  ...scopeScenarios,
]
