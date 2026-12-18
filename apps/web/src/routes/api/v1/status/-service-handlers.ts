/**
 * Shared handler bodies for the status monitor REST surface.
 *
 * A status component is a monitor. `/status/monitors*` is the main resource;
 * `/status/services*` (the workspace's public wording) and the legacy
 * `/status/components*` delegate to the same functions here, so the three
 * stay byte-identical. Only URL paths, the noun in a not-found message and
 * the OpenAPI docs differ. JSON payload property names (`groupId`,
 * `segmentIds`, `checkType`, etc.) never change.
 *
 * - Hidden monitors are left out of lists unless `?include=hidden`.
 * - `checkConfig` (what a checked monitor checks, with the names of its
 *   secret headers) is returned only to keys that hold
 *   `status_page.manage`. Secret header values are never returned.
 * - A Heartbeat monitor's `pingUrl` and an Inbound alert monitor's
 *   `webhookUrl` are returned once, on the write that issued them (create, a
 *   switch to that type, or the rotate route).
 *
 * Not a route itself (the `-` prefix opts it out of file-based routing).
 */
import { z } from 'zod'
import {
  apiKeyHolds,
  assertApiReadAccess,
  withApiKeyAuth,
  type ApiAuthContext,
} from '@/lib/server/domains/api/auth'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  noContentResponse,
  notFoundResponse,
  handleDomainError,
  errorResponse,
} from '@/lib/server/domains/api/responses'
import { parseTypeId, parseTypeIdArray } from '@/lib/server/domains/api/validation'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  monitorSettingsSchema,
  type MonitorSettingsInput,
} from '@/lib/shared/status-monitor-config'
import { monitorImportSchema } from '@/lib/shared/status-monitor-import'
import { serializeStatusComponent, STATUS_PAGE_READ_PERMISSIONS } from './-serialize'
import { STATUS_COMPONENT_STATUSES, parseNullableTypeId } from './-validation'
import type { StatusComponentId, StatusComponentGroupId, SegmentId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'

const createComponentSchema = monitorSettingsSchema.extend({
  name: z.string().min(1, 'Name is required').max(200),
  description: z.string().max(2000).nullable().optional(),
  groupId: z.string().nullable().optional(),
  status: z.enum(STATUS_COMPONENT_STATUSES).optional(),
  showUptime: z.boolean().optional(),
  segmentIds: z.array(z.string()).optional(),
})

const patchComponentSchema = monitorSettingsSchema.extend({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  groupId: z.string().nullable().optional(),
  showUptime: z.boolean().optional(),
  segmentIds: z.array(z.string()).optional(),
  // A manual monitor's status (manual_status); a checked monitor refuses it.
  status: z.enum(STATUS_COMPONENT_STATUSES).optional(),
  // Pause or resume a checked monitor's checks.
  paused: z.boolean().optional(),
})

const MONITOR_KEYS = Object.keys(monitorSettingsSchema.shape) as (keyof MonitorSettingsInput)[]

/** The monitor settings in a flat request body, or undefined when it has none. */
function monitorSettingsOf(body: Record<string, unknown>): MonitorSettingsInput | undefined {
  const picked = Object.fromEntries(
    MONITOR_KEYS.filter((key) => body[key] !== undefined).map((key) => [key, body[key]])
  )
  return Object.keys(picked).length > 0 ? (picked as MonitorSettingsInput) : undefined
}

function holdsManage(auth: ApiAuthContext): boolean {
  return apiKeyHolds(auth, PERMISSIONS.STATUS_PAGE_MANAGE)
}

/**
 * GET /api/v1/status/monitors (aliased at /status/services and /status/components)
 * List all monitors (grouped + ungrouped), flattened into a single array.
 * Use `groupId` to reconstruct grouping client-side.
 */
export async function listStatusComponentsHandler({ request }: { request: Request }) {
  try {
    const auth = await withApiKeyAuth(request)
    assertApiReadAccess(auth, 'read:feedback', STATUS_PAGE_READ_PERMISSIONS)
    const includeHidden = new URL(request.url).searchParams
      .getAll('include')
      .flatMap((value) => value.split(','))
      .includes('hidden')

    const { listStatusComponentGroupsWithComponents, listUngroupedStatusComponents } =
      await import('@/lib/server/domains/status')

    const [groups, ungrouped] = await Promise.all([
      listStatusComponentGroupsWithComponents(),
      listUngroupedStatusComponents(),
    ])

    const manage = holdsManage(auth)
    const components = [...groups.flatMap((g) => g.components), ...ungrouped]
      .filter((c) => includeHidden || c.visibility !== 'hidden')
      .map((c) => serializeStatusComponent(c, { manage }))

    return successResponse(components)
  } catch (error) {
    return handleDomainError(error)
  }
}

/**
 * POST /api/v1/status/monitors (aliased at /status/services and /status/components)
 * Create a monitor. A visible one is subject to the plan's
 * `maxStatusComponents`; a checked one to `maxStatusMonitors`.
 */
export async function createStatusComponentHandler({ request }: { request: Request }) {
  try {
    const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })

    const body = await readJsonBody(request)
    const parsed = createComponentSchema.safeParse(body)
    if (!parsed.success) {
      return badRequestResponse('Invalid request body', {
        errors: parsed.error.flatten().fieldErrors,
      })
    }

    const groupId = parseNullableTypeId<StatusComponentGroupId>(
      parsed.data.groupId,
      'status_group',
      'groupId'
    )
    const segmentIds = parseTypeIdArray<SegmentId>(parsed.data.segmentIds, 'segment', 'segmentIds')

    if (parsed.data.visibility !== 'hidden') {
      const { enforceStatusComponentLimit } =
        await import('@/lib/server/domains/settings/tier-enforce')
      await enforceStatusComponentLimit()
    }

    const { createStatusComponent } = await import('@/lib/server/domains/status')

    const component = await createStatusComponent({
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      groupId,
      status: parsed.data.status,
      showUptime: parsed.data.showUptime,
      segmentIds,
      monitor: monitorSettingsOf(parsed.data),
      source: 'api',
    })

    return createdResponse(serializeStatusComponent(component, { manage: holdsManage(auth) }))
  } catch (error) {
    return handleDomainError(error)
  }
}

/** What the caller's path calls the thing: "monitor", "service", or the legacy "component". */
export type ServiceNoun = 'monitor' | 'service' | 'component'

interface ServiceRequest {
  request: Request
  id: string
  noun: ServiceNoun
}

function parseServiceId(id: string, noun: ServiceNoun): StatusComponentId {
  return parseTypeId<StatusComponentId>(id, 'status_component', `${noun} ID`)
}

function serviceNotFound(noun: ServiceNoun): Response {
  return notFoundResponse(`Status ${noun}`)
}

/** handleDomainError, with a missing service named the way the path names it. */
function serviceError(error: unknown, noun: ServiceNoun): Response {
  if (error instanceof NotFoundError && error.code === 'STATUS_COMPONENT_NOT_FOUND') {
    return serviceNotFound(noun)
  }
  // Clients branch on these: the monitor's check sets its status, or the
  // monitor changed while the request was applied.
  if (
    error instanceof ConflictError &&
    (error.code === 'MONITOR_CONTROLLED' || error.code === 'STATUS_MONITOR_CHANGED')
  ) {
    return errorResponse(error.code, error.message, 409)
  }
  return handleDomainError(error)
}

/**
 * GET /api/v1/status/monitors/:monitorId (aliased at /status/services/:serviceId
 * and /status/components/:componentId). A hidden monitor is returned by id.
 */
export async function getStatusComponentHandler({ request, id, noun }: ServiceRequest) {
  try {
    const auth = await withApiKeyAuth(request)
    assertApiReadAccess(auth, 'read:feedback', STATUS_PAGE_READ_PERMISSIONS)

    const componentId = parseServiceId(id, noun)

    const { findStatusComponentRow } = await import('@/lib/server/domains/status')
    const row = await findStatusComponentRow(componentId)
    if (!row) return serviceNotFound(noun)

    return successResponse(serializeStatusComponent(row, { manage: holdsManage(auth) }))
  } catch (error) {
    return serviceError(error, noun)
  }
}

/**
 * PATCH /api/v1/status/monitors/:monitorId (aliased at /status/services/:serviceId
 * and /status/components/:componentId)
 * Updates details and settings, pauses or resumes the check, and/or sets a
 * manual monitor's status, in one call. A checked monitor refuses `status`
 * with 409 MONITOR_CONTROLLED before anything is written.
 */
export async function patchStatusComponentHandler({ request, id, noun }: ServiceRequest) {
  try {
    const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })

    const componentId = parseServiceId(id, noun)

    const body = await readJsonBody(request)
    const parsed = patchComponentSchema.safeParse(body)
    if (!parsed.success) {
      return badRequestResponse('Invalid request body', {
        errors: parsed.error.flatten().fieldErrors,
      })
    }

    const { status, paused, name, description, groupId, showUptime, segmentIds } = parsed.data
    const monitor = monitorSettingsOf(parsed.data)
    const hasDetailsUpdate =
      name !== undefined ||
      description !== undefined ||
      groupId !== undefined ||
      showUptime !== undefined ||
      segmentIds !== undefined ||
      monitor !== undefined

    if (!hasDetailsUpdate && status === undefined && paused === undefined) {
      return badRequestResponse('At least one field is required')
    }

    const {
      updateStatusComponent,
      setManualStatus,
      assertStatusSettableByHand,
      setStatusMonitorPaused,
      findStatusComponentRow,
    } = await import('@/lib/server/domains/status')

    // A checked monitor refuses a status before its details are touched.
    if (status !== undefined) await assertStatusSettableByHand(componentId)

    const editTogether = hasDetailsUpdate || (status !== undefined && paused !== undefined)
    const updated = editTogether
      ? await updateStatusComponent(componentId, {
          name,
          description,
          groupId: parseNullableTypeId<StatusComponentGroupId>(groupId, 'status_group', 'groupId'),
          showUptime,
          segmentIds: parseTypeIdArray<SegmentId>(segmentIds, 'segment', 'segmentIds'),
          monitor,
          manualStatus: status,
          paused,
          source: 'api',
        })
      : null

    if (!editTogether) {
      if (paused !== undefined) await setStatusMonitorPaused(componentId, paused, 'api')
      if (status !== undefined) await setManualStatus(componentId, status, 'api')
    }

    const row = updated ?? (await findStatusComponentRow(componentId))
    if (!row) return serviceNotFound(noun)
    return successResponse(serializeStatusComponent(row, { manage: holdsManage(auth) }))
  } catch (error) {
    return serviceError(error, noun)
  }
}

/**
 * POST /api/v1/status/monitors/:monitorId/ping-url
 * Issue a new ping URL for a Heartbeat monitor. The old one stops working at
 * once; the new one is returned this once.
 */
export async function rotatePingUrlHandler({ request, id, noun }: ServiceRequest) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const componentId = parseServiceId(id, noun)
    const { rotateHeartbeatPingUrl } = await import('@/lib/server/domains/status')
    return successResponse(await rotateHeartbeatPingUrl(componentId))
  } catch (error) {
    return serviceError(error, noun)
  }
}

/**
 * POST /api/v1/status/monitors/:monitorId/webhook-url
 * Issue a new webhook URL for an Inbound alert monitor. The old one stops
 * working at once; the new one is returned this once.
 */
export async function rotateWebhookUrlHandler({ request, id, noun }: ServiceRequest) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const componentId = parseServiceId(id, noun)
    const { rotateInboundWebhookUrl } = await import('@/lib/server/domains/status')
    return successResponse(await rotateInboundWebhookUrl(componentId))
  } catch (error) {
    return serviceError(error, noun)
  }
}

/**
 * POST /api/v1/status/monitors/import
 * Check a CSV or JSON file of monitors and, unless `dryRun`, create them.
 * Answers 200 with every row and what is wrong with it; nothing is created
 * unless every row and the plan limits pass.
 */
export async function importMonitorsHandler({ request }: { request: Request }) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const parsed = monitorImportSchema.safeParse(await readJsonBody(request))
    if (!parsed.success) {
      return badRequestResponse('Invalid request body', {
        errors: parsed.error.flatten().fieldErrors,
      })
    }
    const { importStatusMonitors } = await import('@/lib/server/domains/status')
    return successResponse(await importStatusMonitors(parsed.data))
  } catch (error) {
    return handleDomainError(error)
  }
}

/**
 * DELETE /api/v1/status/monitors/:monitorId
 * Deletes a monitor. Its incident history stays readable; a checked
 * monitor's checks stop.
 */
export async function deleteStatusComponentHandler({ request, id, noun }: ServiceRequest) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_MANAGE })
    const componentId = parseServiceId(id, noun)
    const { deleteStatusComponent } = await import('@/lib/server/domains/status')
    await deleteStatusComponent(componentId)
    return noContentResponse()
  } catch (error) {
    return serviceError(error, noun)
  }
}
