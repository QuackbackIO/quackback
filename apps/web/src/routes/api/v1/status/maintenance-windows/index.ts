import { createFileRoute } from '@tanstack/react-router'
import {
  createMaintenanceWindowHandler,
  listMaintenanceWindowsHandler,
} from '../-maintenance-window-handlers'

export const Route = createFileRoute('/api/v1/status/maintenance-windows/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/maintenance-windows
       */
      GET: async ({ request }) => listMaintenanceWindowsHandler(request),

      /**
       * POST /api/v1/status/maintenance-windows
       */
      POST: async ({ request }) => createMaintenanceWindowHandler(request),
    },
  },
})
