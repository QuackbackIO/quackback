/**
 * Where the prober's HTTP interface is served: one POST per backend method
 * at `/api/internal/prober/<method>` (`prober-api.ts`). Kept free of imports
 * so request routing can list the paths.
 */
export const PROBER_API_METHODS = [
  'lease',
  'workspaces',
  'assignments',
  'verdict',
  'breaker',
  'flush',
  'fresh-checks',
] as const
export type ProberApiMethod = (typeof PROBER_API_METHODS)[number]

export const PROBER_API_PATH = '/api/internal/prober/'
export const PROBER_API_PATHS = PROBER_API_METHODS.map((m) => `${PROBER_API_PATH}${m}`)

/** The header naming the source a request acts for. */
export const PROBER_SOURCE_HEADER = 'x-quackback-prober-source'
