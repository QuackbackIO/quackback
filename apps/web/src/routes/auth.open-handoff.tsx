import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { createServerOnlyFn } from '@tanstack/react-start'
import { getRequestHeaders, setResponseHeader } from '@tanstack/react-start/server'
import { z } from 'zod'
import { locationReplaceScript } from '@/lib/shared/safe-inline-content'
import type { OriginTransferResult } from '@/lib/server/functions/origin-transfer'

const searchSchema = z.object({
  ott: z.string().optional(),
  returnTo: z.string().optional(),
})

/**
 * Consume on this request. An RPC server fn would drop the workspace Host;
 * a `*.server.ts` import is denied in the client-bundled route.
 */
const consumeOpenHandoffOnRequest = createServerOnlyFn(
  async (search: z.infer<typeof searchSchema>): Promise<OriginTransferResult> => {
    const { consumeOpenHandoff } = await import('@/lib/server/functions/origin-transfer')
    const result = await consumeOpenHandoff({
      ...search,
      headers: getRequestHeaders(),
    })
    if (result.kind === 'redirect') {
      ;(setResponseHeader as (name: string, value: string | string[]) => void)(
        'Set-Cookie',
        result.cookies
      )
    }
    return result
  }
)

export const Route = createFileRoute('/auth/open-handoff')({
  validateSearch: searchSchema.parse,
  // The token is spent by the request that renders this page, and the
  // consume is server-only. The router can still reload the match in the
  // browser after hydration (it rewrites a returnTo with a space or
  // parentheses into its own encoding), which would crash the page.
  shouldReload: false,
  loader: async ({ location }): Promise<OriginTransferResult> => {
    // A load in the browser (Back after signing in, which invalidates every
    // cached match) cannot spend a token: by then the page request has.
    if (typeof window !== 'undefined') return { kind: 'error', status: 'invalid' }
    const search = location.search as z.infer<typeof searchSchema>
    return consumeOpenHandoffOnRequest(search)
  },
  component: OpenHandoffPage,
})

function OpenHandoffPage() {
  const result = Route.useLoaderData()
  if (result.kind === 'redirect') return <HandoffContinue to={result.to} />
  return <OpenHandoffError />
}

function HandoffContinue({ to }: { to: string }) {
  const nonce = useRouter({ warn: false })?.options.ssr?.nonce
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <meta httpEquiv="refresh" content={`0;url=${encodeURI(to)}`} />
      <p className="text-sm text-muted-foreground">Opening your workspace…</p>
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: locationReplaceScript(to) }} />
    </main>
  )
}

function OpenHandoffError() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4">
      <section className="w-full max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">
        <h1 className="text-xl font-semibold">This sign-in link is no longer valid</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          It may have been used already or expired. Open the workspace again from the control plane.
        </p>
        <Link
          to="/auth/login"
          className="mt-5 inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
        >
          Sign in
        </Link>
      </section>
    </main>
  )
}
