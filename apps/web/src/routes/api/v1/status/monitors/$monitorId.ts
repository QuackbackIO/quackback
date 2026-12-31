import { createFileRoute } from '@tanstack/react-router'
import {
  deleteStatusComponentHandler,
  getStatusComponentHandler,
  patchStatusComponentHandler,
} from '../-service-handlers'

// The main monitor resource. `monitorId` is the status-component TypeID; the
// services and components paths delegate to the same handlers.
export const Route = createFileRoute('/api/v1/status/monitors/$monitorId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/monitors/:monitorId
       */
      GET: async ({ request, params }) =>
        getStatusComponentHandler({ request, id: params.monitorId, noun: 'monitor' }),

      /**
       * PATCH /api/v1/status/monitors/:monitorId
       */
      PATCH: async ({ request, params }) =>
        patchStatusComponentHandler({ request, id: params.monitorId, noun: 'monitor' }),

      /**
       * DELETE /api/v1/status/monitors/:monitorId
       */
      DELETE: async ({ request, params }) =>
        deleteStatusComponentHandler({ request, id: params.monitorId, noun: 'monitor' }),
    },
  },
})
