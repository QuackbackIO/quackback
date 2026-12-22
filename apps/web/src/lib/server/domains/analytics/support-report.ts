import {
  slaAttainment,
  slaAttainmentByPolicy,
  slaBreachHeatmap,
  slaTimeAfterMiss,
} from '@/lib/server/domains/sla/sla-reporting'
import { workflowEffectiveness } from '@/lib/server/domains/workflows/workflow-reporting'

export async function supportReport(from: Date, to: Date) {
  const [sla, slaByPolicy, slaHeatmap, slaTimeAfterMissResult, workflows] = await Promise.all([
    slaAttainment(from, to),
    slaAttainmentByPolicy(from, to),
    slaBreachHeatmap(from, to),
    slaTimeAfterMiss(from, to),
    workflowEffectiveness(from, to),
  ])
  return {
    sla,
    slaByPolicy,
    slaHeatmap,
    slaTimeAfterMiss: slaTimeAfterMissResult,
    // workflowId is a plain string over the wire (JSON-safe).
    workflows: workflows.map((w) => ({
      workflowId: w.workflowId as string,
      started: w.started,
      completed: w.completed,
      interrupted: w.interrupted,
      waiting: w.waiting,
    })),
  }
}
