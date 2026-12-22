import { lazy } from 'react'
import { isDynamicImportError } from '@/lib/shared/describe-error'

// Only imports with fresh lazy handles on retry can recover at widget level.
// A nested editor with its own module-level lazy still needs the route boundary.
export class WidgetViewLoadError extends Error {
  constructor(readonly failure: Error) {
    super(failure.message, { cause: failure })
  }
}

export const lazyWidgetView: typeof lazy = (load) =>
  lazy(async () => {
    try {
      return await load()
    } catch (error) {
      if (error instanceof Error && isDynamicImportError(error.message)) {
        throw new WidgetViewLoadError(error)
      }
      throw error
    }
  })
