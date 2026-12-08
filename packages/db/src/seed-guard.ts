/**
 * The demo seed creates sample content and a demo admin whose password is
 * public, so it refuses a production install unless the operator says the
 * install is a throwaway demo.
 */

/** Why the seed must not run in this environment, or null when it may. */
export function seedRefusal(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV !== 'production') return null
  if (env.SEED_ALLOW_PRODUCTION === 'true') return null
  return (
    'Refusing to seed: NODE_ENV is production. The seed creates demo data and a demo admin ' +
    'with a publicly known password, so it is never for a real install. For a throwaway ' +
    'demo, set SEED_ALLOW_PRODUCTION=true as well.'
  )
}
