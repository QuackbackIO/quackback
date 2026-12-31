/**
 * The REST surface of a monitor's incident before and around Post: list a
 * monitor's downtimes, and Post, Post as past incident, Snooze, Not an
 * outage and its undo. Each needs status_page.publish, like the admin. No
 * person is looking at the incident, so Post and Post as past incident go
 * through the unattended post guard (status.monitor-agent-post.ts). A
 * refusal (already posted, dismissed, recovered, BLOCKED by the guard with
 * its reason) is a 409 with its own code; a time out of range is a 400.
 */
import { z } from 'zod'
import type { StatusComponentId, StatusMonitorDowntimeId } from '@quackback/ids'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { readOffsetPage } from '@/lib/server/domains/api/offset-page'
import {
  badRequestResponse,
  errorResponse,
  handleDomainError,
  parsePaginationParams,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { parseStrictCursor, readJsonBody } from '@/lib/server/domains/api/request'
import { isStorableDate } from '@/lib/server/domains/api/date-input'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type {
  DowntimeActionResult,
  GuardedPostResult,
  MonitorDowntimeRow,
} from '@/lib/server/domains/status'

const iso = (value: Date | null) => value?.toISOString() ?? null

/** A downtime for people who post on the status page: its draft included. */
export function serializeDowntime(row: MonitorDowntimeRow) {
  return {
    id: row.id,
    monitorId: row.componentId,
    state: row.state,
    startedAt: row.startedAt.toISOString(),
    confirmedAt: iso(row.confirmedAt),
    endedAt: iso(row.endedAt),
    endReason: row.endReason,
    rootCause: row.rootCause,
    postAt: row.state === 'not_posted' && !row.endedAt ? iso(row.postAt) : null,
    snoozedUntil: iso(row.snoozedUntil),
    snoozedBy: row.snoozedBy,
    dismissedAt: iso(row.dismissedAt),
    dismissedBy: row.dismissedBy,
    postedAt: iso(row.postedAt),
    postedBy: row.postedBy,
    incidentId: row.incidentId,
    postBlockedReason: row.postBlockedReason,
    draftTitle: row.draftTitle,
    draftBody: row.draftBody,
  }
}

/** The HTTP answer to a person's action on a downtime. */
function actionResponse(result: GuardedPostResult | DowntimeActionResult): Response {
  if (result.ok) {
    return successResponse(
      'incidentId' in result ? { incidentId: result.incidentId, emailed: result.emailed } : {}
    )
  }
  if (result.code === 'NOT_FOUND') return errorResponse('NOT_FOUND', result.message, 404)
  if (result.code === 'INVALID_TIME') return errorResponse(result.code, result.message, 400)
  return errorResponse(
    result.code,
    result.message,
    409,
    result.code === 'ALREADY_POSTED'
      ? { postedAt: iso(result.postedAt) }
      : result.code === 'BLOCKED'
        ? { reason: result.reason, postAt: iso(result.postAt) }
        : result.code === 'HELD'
          ? { reason: result.reason }
          : undefined
  )
}

function downtimeId(id: string): StatusMonitorDowntimeId {
  return parseTypeId<StatusMonitorDowntimeId>(id, 'status_downtime', 'downtime ID')
}

/** GET /api/v1/status/monitors/:monitorId/downtimes */
export async function listDowntimesHandler(request: Request, monitorId: string) {
  try {
    await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const id = parseTypeId<StatusComponentId>(monitorId, 'status_component', 'monitor ID')
    const { listMonitorDowntimes } = await import('@/lib/server/domains/status')
    const url = new URL(request.url)
    const { items, pagination } = await readOffsetPage(
      { ...parsePaginationParams(url), strictCursor: parseStrictCursor(url) },
      (page) => listMonitorDowntimes(id, page),
      (row) => row.id
    )
    return successResponse(items.map(serializeDowntime), { pagination })
  } catch (error) {
    return handleDomainError(error)
  }
}

const notifySchema = z.object({ notifySubscribers: z.boolean().optional() })
const snoozeSchema = z.object({
  until: z.iso.datetime({ offset: true }).refine((value) => isStorableDate(new Date(value)), {
    message: 'Date must be between the years 0100 and 9999',
  }),
})

async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T | Response> {
  // No body reads as {}; a body that is not JSON is refused (readJsonBody throws a 400).
  const body = await readJsonBody(request)
  const parsed = schema.safeParse(body ?? {})
  if (!parsed.success) {
    return badRequestResponse('Invalid request body', {
      errors: parsed.error.flatten().fieldErrors,
    })
  }
  return parsed.data
}

/** The actions on a downtime, by the path word after its id. */
export type DowntimeAction = 'post' | 'past-incident' | 'snooze' | 'dismiss' | 'undo-dismiss'

export async function downtimeActionHandler(
  request: Request,
  id: string,
  action: DowntimeAction
): Promise<Response> {
  try {
    const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const downtime = downtimeId(id)
    const status = await import('@/lib/server/domains/status')
    switch (action) {
      case 'post':
      case 'past-incident': {
        const body = await parseBody(request, notifySchema)
        if (body instanceof Response) return body
        const run =
          action === 'post' ? status.postDowntimeGuarded : status.postDowntimeAsPastIncidentGuarded
        return actionResponse(await run(downtime, body))
      }
      case 'snooze': {
        const body = await parseBody(request, snoozeSchema)
        if (body instanceof Response) return body
        return actionResponse(
          await status.snoozeDowntime(downtime, auth.principalId, new Date(body.until))
        )
      }
      case 'dismiss':
        return actionResponse(await status.dismissDowntime(downtime, auth.principalId))
      case 'undo-dismiss':
        return actionResponse(await status.undoDismissDowntime(downtime))
    }
  } catch (error) {
    return handleDomainError(error)
  }
}
