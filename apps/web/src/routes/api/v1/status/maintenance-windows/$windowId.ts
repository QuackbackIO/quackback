import { createFileRoute } from '@tanstack/react-router'
import {
  deleteMaintenanceWindowHandler,
  getMaintenanceWindowHandler,
  updateMaintenanceWindowHandler,
} from '../-maintenance-window-handlers'

export const Route = createFileRoute('/api/v1/status/maintenance-windows/$windowId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/maintenance-windows/:windowId
       */
      GET: async ({ request, params }) => getMaintenanceWindowHandler(request, params.windowId),

      /**
       * PATCH /api/v1/status/maintenance-windows/:windowId
       * Edit any field, or pause and resume with `paused`.
       */
      PATCH: async ({ request, params }) =>
        updateMaintenanceWindowHandler(request, params.windowId),

      /**
       * DELETE /api/v1/status/maintenance-windows/:windowId
       */
      DELETE: async ({ request, params }) =>
        deleteMaintenanceWindowHandler(request, params.windowId),
    },
  },
})
