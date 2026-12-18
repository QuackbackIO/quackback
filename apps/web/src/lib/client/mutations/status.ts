/**
 * Status page admin mutations.
 *
 * Mutation hooks for the Status page product's admin surfaces — mirrors the
 * changelog mutations module's shape (invalidate-on-success, no optimistic
 * cache writes beyond what the callers already do locally).
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  createStatusComponentFn,
  updateStatusComponentFn,
  deleteStatusComponentFn,
  reorderStatusComponentsFn,
  setStatusComponentStatusFn,
  createStatusGroupFn,
  updateStatusGroupFn,
  deleteStatusGroupFn,
  reorderStatusGroupsFn,
  createStatusIncidentFn,
  updateStatusIncidentFn,
  postStatusIncidentUpdateFn,
  deleteStatusIncidentFn,
  startStatusMaintenanceNowFn,
  clearStatusHistoryFn,
  createStatusIncidentTemplateFn,
  updateStatusIncidentTemplateFn,
  deleteStatusIncidentTemplateFn,
  addStatusSubscriberFn,
  importStatusSubscribersFn,
  removeStatusSubscriberFn,
  removeStatusSubscriptionRequestFn,
  updateStatusSettingsFn,
  setStatusMonitorPausedFn,
  rotateStatusHeartbeatPingUrlFn,
  rotateStatusInboundWebhookUrlFn,
  importStatusMonitorsFn,
  testStatusMonitorNowFn,
  postStatusDowntimeFn,
  postStatusDowntimeAsPastIncidentFn,
  snoozeStatusDowntimeFn,
  dismissStatusDowntimeFn,
  undoDismissStatusDowntimeFn,
  updateStatusDowntimeDraftFn,
} from '@/lib/server/functions/status'
import {
  createStatusMaintenanceWindowFn,
  deleteStatusMaintenanceWindowFn,
  setStatusMaintenanceWindowPausedFn,
  updateStatusMaintenanceWindowFn,
} from '@/lib/server/functions/status-maintenance-windows'
import { statusKeys } from '@/lib/client/queries/status'
import type { UpdateStatusSettingsInput } from '@/lib/shared/status-settings'
import { settingsQueries } from '@/lib/client/queries/settings'

/** Merge a mutation response into the incident-detail cache. Merge, don't
 *  replace: the detail read carries fields (e.g. notifiedSubscriberCount)
 *  the mutation responses don't return. */
function mergeIncidentDetail(queryClient: ReturnType<typeof useQueryClient>, data: { id: string }) {
  queryClient.setQueryData(statusKeys.incidentDetail(data.id), (prev: object | undefined) =>
    prev ? { ...prev, ...data } : data
  )
}

// ─── Components / Groups ──────────────────────────────────────────────

/** A service change can also close an unpublished incident or change what visitors see. */
function refreshServiceViews(client: ReturnType<typeof useQueryClient>) {
  return Promise.all([
    client.invalidateQueries({ queryKey: statusKeys.components() }),
    client.invalidateQueries({ queryKey: statusKeys.overview() }),
    client.invalidateQueries({ queryKey: statusKeys.incidents() }),
    client.invalidateQueries({ queryKey: statusKeys.publicPage() }),
  ])
}

export function useCreateStatusComponent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof createStatusComponentFn>[0]['data']) =>
      createStatusComponentFn({ data: input }),
    onSuccess: () => refreshServiceViews(queryClient),
  })
}

export function useUpdateStatusComponent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof updateStatusComponentFn>[0]['data']) =>
      updateStatusComponentFn({ data: input }),
    onSuccess: () => refreshServiceViews(queryClient),
  })
}

export function useDeleteStatusComponent() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => deleteStatusComponentFn({ data: { id } }),
    onSuccess: () => refreshServiceViews(queryClient),
  })
}

export function useReorderStatusComponents() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => reorderStatusComponentsFn({ data: { ids } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.components() }),
  })
}

export function useSetStatusComponentStatus() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof setStatusComponentStatusFn>[0]['data']) =>
      setStatusComponentStatusFn({ data: input }),
    onSuccess: () => refreshServiceViews(queryClient),
  })
}

export function useSetStatusMonitorPaused() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; paused: boolean }) =>
      setStatusMonitorPausedFn({ data: input }),
    onSuccess: () => refreshServiceViews(queryClient),
  })
}

/** Issue a new ping URL; the response carries it this once. */
export function useRotateHeartbeatPingUrl() {
  return useMutation({
    mutationFn: (id: string) => rotateStatusHeartbeatPingUrlFn({ data: { id } }),
  })
}

/** Issue a new webhook URL for an Inbound alert monitor; the response carries it this once. */
export function useRotateInboundWebhookUrl() {
  return useMutation({
    mutationFn: (id: string) => rotateStatusInboundWebhookUrlFn({ data: { id } }),
  })
}

/**
 * Check a file of monitors and, unless it is a dry run, create them. What is
 * wrong comes back in the result, by row; the list is read again once
 * anything was created.
 */
export function useImportStatusMonitors() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof importStatusMonitorsFn>[0]['data']) =>
      importStatusMonitorsFn({ data: input }),
    onSuccess: (result) => {
      if (result.created > 0) void queryClient.invalidateQueries({ queryKey: statusKeys.all })
    },
  })
}

/** Test now: one probe, nothing written; refusals come back as values. */
export function useTestStatusMonitorNow() {
  return useMutation({
    mutationFn: (input: Parameters<typeof testStatusMonitorNowFn>[0]['data']) =>
      testStatusMonitorNowFn({ data: input }),
  })
}

export function useCreateStatusGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof createStatusGroupFn>[0]['data']) =>
      createStatusGroupFn({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.components() }),
  })
}

export function useUpdateStatusGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof updateStatusGroupFn>[0]['data']) =>
      updateStatusGroupFn({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.components() }),
  })
}

export function useDeleteStatusGroup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => deleteStatusGroupFn({ data: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.components() }),
  })
}

export function useReorderStatusGroups() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => reorderStatusGroupsFn({ data: { ids } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.components() }),
  })
}

// ─── Incidents / Maintenance ──────────────────────────────────────────

export function useCreateStatusIncident() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof createStatusIncidentFn>[0]['data']) =>
      createStatusIncidentFn({ data: input }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}

/** Start a scheduled maintenance window immediately. Applies component
 *  statuses server-side, so component + overview caches invalidate too. */
export function useStartStatusMaintenanceNow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => startStatusMaintenanceNowFn({ data: { id } }),
    onSuccess: (data) => {
      mergeIncidentDetail(queryClient, data)
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.components() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}

export function useUpdateStatusIncident() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof updateStatusIncidentFn>[0]['data']) =>
      updateStatusIncidentFn({ data: input }),
    onSuccess: (data) => {
      mergeIncidentDetail(queryClient, data)
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}

export function usePostStatusIncidentUpdate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof postStatusIncidentUpdateFn>[0]['data']) =>
      postStatusIncidentUpdateFn({ data: input }),
    onSuccess: (data) => {
      mergeIncidentDetail(queryClient, data)
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.components() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}

export function useDeleteStatusIncident() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => deleteStatusIncidentFn({ data: { id } }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: statusKeys.incidentDetail(id) })
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}

// ─── Maintenance windows ──────────────────────────────────────────────

/** A window write can create, change or remove its occurrence's incident. */
function invalidateMaintenance(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: statusKeys.maintenanceWindows() })
  queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
  queryClient.invalidateQueries({ queryKey: statusKeys.components() })
  queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
}

export function useCreateStatusMaintenanceWindow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof createStatusMaintenanceWindowFn>[0]['data']) =>
      createStatusMaintenanceWindowFn({ data: input }),
    onSuccess: () => invalidateMaintenance(queryClient),
  })
}

export function useUpdateStatusMaintenanceWindow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof updateStatusMaintenanceWindowFn>[0]['data']) =>
      updateStatusMaintenanceWindowFn({ data: input }),
    onSuccess: () => invalidateMaintenance(queryClient),
  })
}

export function useSetStatusMaintenanceWindowPaused() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { id: string; paused: boolean }) =>
      setStatusMaintenanceWindowPausedFn({ data: input }),
    onSuccess: () => invalidateMaintenance(queryClient),
  })
}

export function useDeleteStatusMaintenanceWindow() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => deleteStatusMaintenanceWindowFn({ data: { id } }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: statusKeys.maintenanceWindow(id) })
      invalidateMaintenance(queryClient)
    },
  })
}

/** Danger-zone: clear resolved incidents + uptime history. Invalidates both
 *  the incident lists and component queries (uptime bars reset). */
export function useClearStatusHistory() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => clearStatusHistoryFn(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.components() })
    },
  })
}

// ─── Templates ─────────────────────────────────────────────────────────

export function useCreateStatusIncidentTemplate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof createStatusIncidentTemplateFn>[0]['data']) =>
      createStatusIncidentTemplateFn({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.templates() }),
  })
}

export function useUpdateStatusIncidentTemplate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: Parameters<typeof updateStatusIncidentTemplateFn>[0]['data']) =>
      updateStatusIncidentTemplateFn({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.templates() }),
  })
}

export function useDeleteStatusIncidentTemplate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => deleteStatusIncidentTemplateFn({ data: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.templates() }),
  })
}

// ─── Subscribers ─────────────────────────────────────────────────────────

/** Manually subscribe a single existing account by email. Invalidates the
 *  subscriber list + counts on success. */
export function useAddStatusSubscriber() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => addStatusSubscriberFn({ data: { email } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.subscribers() }),
  })
}

/** Admin removal of one active subscriber. Invalidates the subscriber list +
 *  counts on success, so the row drops out and the Active count moves. */
export function useRemoveStatusSubscriber() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (principalId: string) => removeStatusSubscriberFn({ data: { principalId } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.subscribers() }),
  })
}

/** Withdraw an email subscription waiting to be confirmed: its link stops working. */
export function useRemoveStatusSubscriptionRequest() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => removeStatusSubscriptionRequestFn({ data: { id } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.subscribers() }),
  })
}

/** Admin CSV bulk import. Invalidates the subscriber list + counts on success;
 *  the caller surfaces the imported/skipped tallies from the response. */
export function useImportStatusSubscribers() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (emails: string[]) => importStatusSubscribersFn({ data: { emails } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKeys.subscribers() }),
  })
}

// ─── Settings ──────────────────────────────────────────────────────────

export function useUpdateStatusSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateStatusSettingsInput) => updateStatusSettingsFn({ data: input }),
    onSuccess: (saved) => {
      queryClient.setQueryData(statusKeys.settings(), saved)
      return queryClient.invalidateQueries({ queryKey: settingsQueries.emailSwitchesKey })
    },
  })
}

// ─── Monitor incidents (Not posted) ───────────────────────────────────

/** What a person can do to a Not posted incident. */
export type StatusDowntimeAction =
  | { action: 'post'; id: string; notifySubscribers?: boolean }
  | { action: 'post_past'; id: string; notifySubscribers?: boolean }
  | { action: 'snooze'; id: string; until: Date }
  | { action: 'dismiss'; id: string }
  | { action: 'undo_dismiss'; id: string }
  | { action: 'draft'; id: string; title: string; body: string }

function runDowntimeAction(input: StatusDowntimeAction) {
  switch (input.action) {
    case 'post':
      return postStatusDowntimeFn({
        data: { id: input.id, notifySubscribers: input.notifySubscribers },
      })
    case 'post_past':
      return postStatusDowntimeAsPastIncidentFn({
        data: { id: input.id, notifySubscribers: input.notifySubscribers },
      })
    case 'snooze':
      return snoozeStatusDowntimeFn({ data: { id: input.id, until: input.until } })
    case 'dismiss':
      return dismissStatusDowntimeFn({ data: { id: input.id } })
    case 'undo_dismiss':
      return undoDismissStatusDowntimeFn({ data: { id: input.id } })
    case 'draft':
      return updateStatusDowntimeDraftFn({
        data: { id: input.id, title: input.title, body: input.body },
      })
  }
}

export type StatusDowntimeActionResult = Awaited<ReturnType<typeof runDowntimeAction>>

/**
 * Post, Snooze, Not an outage and the rest on a Not posted incident. Refusals
 * come back as values (`ok: false` with a code); either way the incident
 * lists, monitors and overview refetch, since a refusal means the row moved.
 */
export function useStatusDowntimeAction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: runDowntimeAction,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: statusKeys.incidents() })
      queryClient.invalidateQueries({ queryKey: statusKeys.components() })
      queryClient.invalidateQueries({ queryKey: statusKeys.overview() })
    },
  })
}
