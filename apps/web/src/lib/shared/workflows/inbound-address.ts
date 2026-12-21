import type { WorkflowCondition } from './condition.evaluator'
import type { WorkflowNode } from './graph'

/** Callers pass parsed addr-specs in header order. Unknown recipients and
 * delivery aliases never become workflow data or a From identity. */
export function matchInboundAddress(
  to: readonly string[],
  cc: readonly string[],
  configured: Iterable<string>
): string | null {
  const known = new Set(Array.from(configured, (address) => address.trim().toLowerCase()))
  for (const recipients of [to, cc]) {
    for (const raw of recipients) {
      const address = raw.trim().toLowerCase()
      if (address && known.has(address)) return address
    }
  }
  return null
}

/** Only literal comparisons identify an address in Email settings and workflow search. An
 * "is set" check doesn't identify any particular connected address. */
export function inboundAddressRules(workflow: {
  graph: Record<string, unknown>
  triggerSettings: Record<string, unknown>
}) {
  let receivedAt = false
  let invalidAddress = false
  let duplicate = false
  const addresses = new Set<string>()
  const visit = (condition: WorkflowCondition | undefined) => {
    if (!condition || typeof condition !== 'object') return
    if ('field' in condition) {
      if (condition.field === 'conversation.inbound_address') {
        receivedAt = true
        if (
          (condition.op === 'eq' || condition.op === 'neq') &&
          typeof condition.value === 'string'
        ) {
          const address = condition.value.trim().toLowerCase()
          if (address) addresses.add(address)
          if (!address || address !== condition.value) invalidAddress = true
        } else if (condition.op !== 'is_set' && condition.op !== 'is_empty') {
          invalidAddress = true
        }
      }
    } else {
      if (Array.isArray(condition.all)) condition.all.forEach(visit)
      if (Array.isArray(condition.any)) condition.any.forEach(visit)
    }
  }
  visit(workflow.triggerSettings?.audience as WorkflowCondition | undefined)
  const graph = workflow.graph as { nodes?: WorkflowNode[] } | null
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  for (const node of nodes) {
    if (!node) continue
    if (node.type === 'condition') visit(node.condition)
    if (node.type !== 'branch' || !Array.isArray(node.branches)) continue
    const seen = new Set<string>()
    for (const branch of node.branches) {
      const condition = branch?.condition
      visit(condition)
      if (
        condition &&
        typeof condition === 'object' &&
        'field' in condition &&
        condition.field === 'conversation.inbound_address' &&
        condition.op === 'eq' &&
        typeof condition.value === 'string' &&
        condition.value
      ) {
        if (seen.has(condition.value)) duplicate = true
        seen.add(condition.value)
      }
    }
  }
  return { addresses, receivedAt, nodes, invalidAddress, duplicate }
}
