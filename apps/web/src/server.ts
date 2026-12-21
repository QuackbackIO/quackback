import '@/lib/shared/intl-calendar-install'
import '@/lib/shared/intl-data/all'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { assertBootConfigurationOrExit } from '@/lib/server/boot-config'
import { installEmailSettings, logStartupBanner } from '@/lib/server/startup'
import { finishResponse } from '@/lib/server/finish-response'
import { withRequestBodyLimit } from '@/lib/server/request-body-limit'
import { installRuntimeErrorLog } from '@/lib/server/runtime-error-log'
import { isRemoteProber } from '@/lib/server/process-role'
import { instanceLeaseSettled } from '@/lib/server/upgrade/startup-gate'
import { asDatabaseUnavailable, trackDatabaseAvailability } from '@/lib/server/database-unavailable'

// FIRST, and above the warmup below on purpose. A misconfigured process must
// refuse before it opens a single socket, and the warmup opens several. This
// used to live inside logStartupBanner() — after the warmup — where it was
// correct only because a synchronous throw beat a microtask by 115 ms. It now
// exits non-zero instead of throwing: a throw at module scope is cached by ESM,
// so every route 500s forever while the process stays up and keeps dialling.
assertBootConfigurationOrExit()

// Cold-start optimization: eagerly warm the database connections AND preload
// the modules that bootstrap.ts dynamically imports on first SSR. The
// underlying TCP+TLS handshakes happen in parallel with Bun's module load
// + Knative's pod-readiness propagation, so by the time the first request
// reaches the handler, the import cache is warm and the connection pools
// are established. All probes are fire-and-forget; the actual query path
// retries from cold if the warmup fails. A prober in another place has no
// database to warm.
if (process.env.QUACKBACK_BUILD !== '1' && !isRemoteProber()) {
  Promise.all([
    import('@/lib/server/db').then(({ db, sql }) => db.execute(sql`SELECT 1`)),
    import('@/lib/server/auth/index'),
    import('@/lib/server/domains/settings/settings.service'),
    import('@/lib/server/config'),
    import('@tanstack/react-start/server'),
    installEmailSettings(),
  ]).catch(() => {
    // Pool initialization happens inside getDatabase(); if the
    // first probe fails the next real query will retry from cold.
  })
}

logStartupBanner()

// The runtime prints errors that escape a request as raw multi-line dumps;
// send them through pino as one line instead (see runtime-error-log.ts).
installRuntimeErrorLog()

export default createServerEntry({
  // The framework's final response, finished (body-end hooks, compression)
  // out here rather than in request middleware: see finish-response.ts.
  async fetch(request) {
    // Settled long before the first request in practice; awaited so a request
    // that wins the race still sends with the installed email settings.
    await installEmailSettings()
    // The first app-floor check. A build older than the database allows exits
    // there, so it must not answer a request first. Resolved for good within
    // moments of boot, and bounded when the database is slow to answer. It
    // reads nothing of the request, so the body is still untouched when the
    // cap below wraps it.
    await instanceLeaseSettled()
    // Every body is capped for its path before anything reads it (see
    // request-body-limit.ts).
    // A request that failed because the database was restarting answers 503
    // with Retry-After, whichever way the failure left the framework (see
    // database-unavailable.ts).
    const { result: response, databaseUnavailable } = await trackDatabaseAvailability(() =>
      withRequestBodyLimit(request, async (limited) => handler.fetch(limited))
    )
    return finishResponse(
      request,
      databaseUnavailable ? asDatabaseUnavailable(request, response) : response
    )
  },
})
