/**
 * Startup banner -- logs build and runtime info once on first request.
 * Build-time constants are injected via Vite `define`; runtime info is read at call time.
 */
import { logger } from '@/lib/server/logger'
import {
  getProcessRole,
  isRemoteProber,
  shouldRunProber,
  shouldRunWorkers,
  shouldWatchProberCoverage,
} from './process-role'
import { config } from './config'
import { logUnusedRedisUrl } from './unused-env'
import {
  armFirstFloorCheck,
  floorCheckArmed,
  markShuttingDown,
  startAfterFloorCheck,
} from './upgrade/startup-gate'

const log = logger.child({ component: 'startup' })

let _logged = false
let _shutdownWired = false

/**
 * The shutdown steps, in order. The prober goes first: it gives its shard
 * leases up before anything else so a successor can claim them at once
 * (`stopJobWorker` waits for running jobs, and releasing after it could miss
 * the force-exit window); its in-flight checks settle and its final flush is
 * best effort. The prober coverage watch (a worker on `auto`) stops with it.
 * Ingest liveness stops stamping next, so a process on its way out stops
 * vouching for heartbeat pings. The job-wake publisher stops after it, so a
 * transition the prober commits while settling still wakes the worker. Then the job worker
 * drains (and the instance lease is given up after everything else, so the
 * process stays visible to an upgrade for as long as it can still run a
 * query): a job left mid-flight is not lost (its lease lapses and the reaper
 * adjudicates it, which for a no-retry job means terminal rather than a
 * second run), but draining avoids abandoning work seconds from finishing.
 * The conversation pub/sub subscriber is a separate long-lived socket and
 * closes last.
 */
export function shutdownSteps(): Array<{ name: string; run: () => Promise<void> }> {
  return [
    {
      name: 'prober',
      run: () => import('./domains/status/prober').then(({ stopProber }) => stopProber()),
    },
    {
      name: 'prober-coverage-watch',
      run: () =>
        import('./domains/status/prober/prober-coverage').then(({ stopProberCoverageWatch }) =>
          stopProberCoverageWatch()
        ),
    },
    {
      name: 'ingest-liveness',
      run: () =>
        import('./domains/status/status.ingest-liveness').then(({ stopIngestLivenessStamps }) =>
          stopIngestLivenessStamps()
        ),
    },
    {
      name: 'fleet-state-check',
      run: () =>
        import('./domains/status/status.fleet-state-check').then(({ stopFleetStateChecks }) =>
          stopFleetStateChecks()
        ),
    },
    {
      name: 'job-wake-publisher',
      run: () => import('./jobs/wake').then(({ stopJobWakePublisher }) => stopJobWakePublisher()),
    },
    {
      name: 'job-worker',
      run: () => import('./jobs/worker').then(({ stopJobWorker }) => stopJobWorker()),
    },
    {
      // After the job worker, which reads the directory while it drains.
      name: 'fleet-directory',
      run: () => import('./workspaces/directory').then(({ stopDirectory }) => stopDirectory()),
    },
    {
      name: 'pubsub',
      run: () => import('./realtime/pubsub').then(({ closeSubscriber }) => closeSubscriber()),
    },
    {
      name: 'instance-lease',
      // Only a process that took a lease has one to give up. A pooled replica
      // and a remote prober (no database at all) never load the module.
      run: () =>
        floorCheckArmed()
          ? import('./upgrade/instance-lease').then(({ stopInstanceLease }) => stopInstanceLease())
          : Promise.resolve(),
    },
  ]
}

/**
 * Wire SIGTERM/SIGINT to run `shutdownSteps` and exit.
 *
 * 30s overall budget — if a handler hangs (e.g. a 60s AI call), we force-exit
 * so the supervisor doesn't SIGKILL us mid-cleanup.
 */
function wireGracefulShutdown(): void {
  if (_shutdownWired) return
  _shutdownWired = true

  let inProgress = false
  const shutdown = (signal: string) => {
    if (inProgress) return
    inProgress = true
    markShuttingDown()
    log.info({ signal }, 'shutdown signal received, draining queues')

    // Hard timeout: if any close hangs, force-exit. The deadline starts
    // ticking the moment we receive the signal, not after closes resolve.
    const forceExit = setTimeout(() => {
      log.error({ timeout_ms: 30_000 }, 'shutdown timeout exceeded, force exiting')
      process.exit(1)
    }, 30_000)
    forceExit.unref?.()

    void (async () => {
      // A failed step is logged and the rest still run: a prober that could
      // not stop cleanly must not keep the job worker from draining.
      let failed = false
      for (const step of shutdownSteps()) {
        try {
          await step.run()
        } catch (err) {
          failed = true
          log.error({ err, step: step.name }, 'shutdown step failed')
        }
      }
      clearTimeout(forceExit)
      log.info({ failed }, 'shutdown complete')
      process.exit(failed ? 1 : 0)
    })()
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

/**
 * Run one cron job to completion, then exit with a status the platform can see.
 *
 * An unknown job name exits 1 rather than 0: a cron service pointed at a job
 * that no longer exists would otherwise report a green history forever while
 * sweeping nothing, which is the one failure mode a cron service really has.
 */
export async function runCronJobAndExit(
  name: string,
  exit: (code: number) => never = (code) => process.exit(code)
): Promise<never> {
  let ok = false
  try {
    const { isFleetCronJobName, runFleetCronJob, FLEET_CRON_JOBS } =
      await import('@/lib/server/cron/fleet-jobs')
    if (isFleetCronJobName(name)) {
      ok = await runFleetCronJob(name)
    } else {
      log.error(
        { job: name, known: Object.keys(FLEET_CRON_JOBS) },
        'QUACKBACK_CRON_JOB names no known job'
      )
    }
  } catch (err) {
    log.error({ err, job: name }, 'cron job failed')
  }
  // A one-shot job took a lease for its floor check like any other process on
  // a single-database install. Give it up on every way out, or the row would
  // go on vouching for a process that has exited until the lease expires.
  await releaseInstanceLeaseBeforeExit()
  return exit(ok ? 0 : 1)
}

/** Never throws: a lease that could not be released expires on its own. */
async function releaseInstanceLeaseBeforeExit(): Promise<void> {
  if (!floorCheckArmed()) return
  try {
    const { stopInstanceLease } = await import('./upgrade/instance-lease')
    await stopInstanceLease()
  } catch (err) {
    log.debug({ err }, 'could not release the instance lease')
  }
}

let emailSettingsInstalled: Promise<void> | null = null

/**
 * Installs the email log sink, default From, SES tenant hooks and the rest
 * (see ensureEmailLogSink). The module loads lazily, so this is async; every
 * path that can send mail waits on it, so a send never goes out with the
 * resolvers missing. Idempotent, and never rejects: a failed install is logged
 * and the process carries on.
 */
export function installEmailSettings(): Promise<void> {
  emailSettingsInstalled ??= import('@/lib/server/email/email-log.sink')
    .then(({ ensureEmailLogSink }) => ensureEmailLogSink())
    .catch((err) => log.error({ err }, 'failed to install the email settings'))
  return emailSettingsInstalled
}

/** Starts the job worker once the email settings are in place. */
export function startJobWorkerAfterEmailSettings(): Promise<void> {
  return installEmailSettings()
    .then(() => import('./jobs/worker'))
    .then(({ startJobWorker }) => startJobWorker())
    .catch((err) => log.error({ err }, 'failed to start the job worker'))
}

export function logStartupBanner(): void {
  // Build evaluation is explicitly selected by the build script. A missing
  // runtime secret must never be mistaken for build mode.
  if (process.env.QUACKBACK_BUILD === '1') return

  if (_logged) return
  _logged = true

  const runtime =
    typeof globalThis.Bun !== 'undefined' ? `bun ${Bun.version}` : `node ${process.version}`
  const port = process.env.PORT ?? '3000'
  const baseUrl = process.env.BASE_URL ?? `http://localhost:${port}`

  log.info(
    {
      version: __APP_VERSION__,
      commit: __GIT_COMMIT__,
      runtime,
      port,
      base_url: baseUrl,
      role: getProcessRole(),
      built: __BUILD_TIME__,
    },
    'server started'
  )

  logUnusedRedisUrl(log)

  // A prober in another place has no database: it checks monitors through
  // QUACKBACK_PROBER_API_URL and starts nothing else.
  if (isRemoteProber()) {
    wireGracefulShutdown()
    import('./domains/status/prober')
      .then(({ startProber }) => startProber())
      .catch((err) => log.error({ err }, 'failed to start the prober'))
    log.info('QUACKBACK_PROBER_API_URL is set: this process runs monitor checks only, over HTTP')
    return
  }

  // Self-hosted first boot only: one line pointing at the repo, while setup is
  // unfinished, so it shows during the first `docker compose up` and never again.
  if (!config.isPooledTenancy) {
    import('@/lib/server/github-star-prompt')
      .then(({ logFirstBootStarLine }) => logFirstBootStarLine(log))
      .catch((err) => log.debug({ err }, 'first boot star line skipped'))
  }

  // This process's lease on the database and its app-floor check: a build older
  // than the database allows exits here rather than serving. Single-database
  // installs only; a pooled replica checks the floor per workspace at pool
  // checkout and takes no lease (see upgrade/instance-lease.ts for why).
  //
  // `floorChecked` resolves when the first check has an answer. The heavy
  // writers start after it: a one-shot cron job, the startup backfills, the job
  // worker and the sweeps. A build the database refuses exits before any of
  // them runs. The small starters below it (config validation, the wake
  // publisher, liveness stamps, the prober, the config-file watcher, the setup
  // token) do not wait: they start within the one round trip the check takes.
  // It never rejects, and a check that could not reach the database still
  // resolves: only a verdict stops a server.
  const floorChecked: Promise<void> = config.isPooledTenancy
    ? Promise.resolve()
    : import('./upgrade/instance-lease')
        .then(({ startInstanceLease }) => startInstanceLease())
        .catch((err) => log.error({ err }, 'failed to start the instance lease'))
  // Armed here, in the same turn, and not by the lease module once it has
  // loaded: that load takes a moment (the database client and the schema come
  // with it), and a request arriving meanwhile must already wait.
  if (!config.isPooledTenancy) armFirstFloorCheck(floorChecked)

  // One-shot override: run a named fleet job and exit. The live fleet does
  // not use this — hourly and daily sweeps run on the always-on worker — but
  // a container that should do one pass and stop still needs a way to say so.
  // Start none of the long-lived work below, or the process would never exit.
  const cronJob = process.env.QUACKBACK_CRON_JOB?.trim()
  if (cronJob) {
    // After the floor check, like every other writer below: a one-shot job on
    // a build the database refuses must not run either.
    void startAfterFloorCheck(floorChecked, () => runCronJobAndExit(cronJob))
    return
  }

  // A pooled process with a fleet id serves from its fleet directory, pulled
  // every 30 seconds (workspaces/directory.ts); readiness waits for the first
  // pull. Without a fleet id this starts nothing. A one-shot job above does not
  // need it: its listing reads the registry, narrowed to the fleet.
  if (config.isPooledTenancy) {
    import('@/lib/server/workspaces/directory')
      .then(({ startDirectory }) => startDirectory())
      .catch((err) => log.error({ err }, 'failed to start the fleet directory'))
  }

  // Surface a mail domain that names no domain, for the same reason as the AI
  // check below: the failure is otherwise entirely silent. Every reader treats
  // an unusable value as absent, which is the safe behaviour — nothing is minted
  // and inbound mail is deferred rather than bounced — and safe here means the
  // channel simply stops working with no line anywhere saying why. A stray comma
  // in the domain a cutover is being carried on is exactly the typo this catches.
  import('@/lib/server/domains/conversation/conversation.email-channel')
    .then(({ invalidInboundDomainValues }) => {
      for (const { variable, value } of invalidInboundDomainValues()) {
        log.error(
          { variable, value },
          'inbound mail domain names no usable domain, so it is being ignored: no reply ' +
            'address is minted on it and no mail is accepted for it'
        )
      }
    })
    .catch((err) => log.error({ err }, 'inbound mail domain validation failed'))

  // Surface half-configured AI loudly instead of failing silently (see #180).
  import('@/lib/server/domains/ai/config')
    .then(({ validateAiConfig }) => validateAiConfig())
    .catch((err) => log.error({ err }, 'ai config validation failed'))

  // Reads the workspace's integration rows, so it is per-database work. Under
  // pooled tenancy it runs once per workspace — and, like the startup backfill
  // below, only on a replica that already does background work. A fleet-wide
  // read on every web boot would be extra connections from the HTTP tier.
  //
  // This one was found by the `db` proxy's own scope tripwire rather than by the
  // sweep that preceded it: it is a boot-time configuration warning, which is
  // not where anyone looks for a database query.
  if (config.isPooledTenancy && !shouldRunWorkers()) {
    log.info(
      'pooled tenancy on a web replica — integration config validation runs on the worker tier'
    )
  } else {
    Promise.all([
      import('@/integrations/segment/server/user-sync'),
      import('@/lib/server/workspaces/fleet'),
    ])
      .then(([{ warnIfSegmentInboundIsInsecure }, { runFleetPass }]) =>
        runFleetPass('sweep', () => warnIfSegmentInboundIsInsecure())
      )
      .catch((err) => log.error({ err }, 'failed to validate Segment inbound configuration'))
  }

  // Wire SIGTERM/SIGINT once — the rest of this function spawns
  // long-lived workers + sweepers, so register the drain handler before
  // any of them start so a fast Ctrl-C in dev still gets a clean exit.
  wireGracefulShutdown()

  // One-time in-place data backfills (idempotent, advisory-locked). Runs the
  // custom-oidc → identity_provider migration that needs SECRET_KEY to decrypt
  // its credential and so can't live in the SQL migration bundle.
  //
  // Per-database work, so under pooled tenancy it runs once per workspace — but
  // only on a replica that already runs background work. A fleet-wide backfill
  // on every web boot would open a connection to every workspace database from
  // the HTTP tier; one-shot per-database work belongs with the worker. The
  // backfill is idempotent and advisory-locked, which is what makes fanning it
  // out safe rather than merely convenient.
  if (config.isPooledTenancy && !shouldRunWorkers()) {
    log.info('pooled tenancy on a web replica — startup backfills are left to the worker tier')
  } else {
    // Backfills over hot tables and background indexes are jobs. Startup only
    // enqueues them, after the one-time backfills above have committed, and
    // each job's schedule pass enqueues for a workspace that slept through it.
    // The fleet pass skips parked workspaces; a visit enqueues for those
    // (`jobs/parked-visits.ts`).
    startAfterFloorCheck(floorChecked, () =>
      Promise.all([
        import('@/lib/server/auth/backfill-custom-oidc-provider'),
        import('@/lib/server/backfills/upgrade-done'),
        import('@/lib/server/workspaces/fleet'),
      ])
    )
      .then((loaded) => {
        // Shutdown began during the floor check: start nothing.
        if (!loaded) return
        const [{ runStartupBackfills }, { enqueueUpgradeWork }, { runFleetPass }] = loaded
        return runFleetPass('sweep', async () => {
          await runStartupBackfills()
          await enqueueUpgradeWork()
        })
      })
      .catch((err) => log.error({ err }, 'failed to run startup backfills'))
  }

  // First-run setup token: on an install that still has no admin, either note
  // that SETUP_TOKEN is live or print a generated one once. Self-hosted only:
  // a pooled workspace is provisioned for a named owner and never takes one.
  if (!config.isPooledTenancy) {
    import('@/lib/server/domains/onboarding/headless-setup')
      .then(({ ensureBootSetupToken }) => ensureBootSetupToken())
      .catch((err) => log.error({ err }, 'failed to prepare the first-run setup token'))
  }

  // Try SECRET_KEY against data this database already holds. A key that has
  // changed breaks every stored secret separately and quietly, so one line here
  // names the cause. It only logs: the process starts either way.
  if (!config.isPooledTenancy) {
    import('@/lib/server/secret-key-check')
      .then(({ checkSecretKeyAgainstStoredData }) => checkSecretKeyAgainstStoredData())
      .catch((err) => log.debug({ err }, 'SECRET_KEY start-up check skipped'))
  }

  // Quackback config file watcher — reconciles managed fields from
  // /etc/quackback/config.yaml on every change. No-op when the file
  // is absent (self-host default).
  //
  // Deliberately NOT started under pooled tenancy. The mechanism is a single
  // file at a single path with no workspace parameter anywhere in `ReconcileDeps`,
  // and you cannot mount N files at one path — so it has to be replaced by a
  // workspace-keyed entrypoint behind an authenticated control-plane route, not
  // adapted. Starting it here would reconcile whichever workspace the fleet pass
  // happened to visit with one file's contents (SAAS-HOSTING-STACK.md §8).
  if (config.isPooledTenancy) {
    log.info(
      'pooled tenancy — the /etc/quackback/config.yaml watcher is not started; ' +
        'per-workspace config arrives through the control plane'
    )
  } else {
    import('@/lib/server/config-file')
      .then(({ startQuackbackConfigWatcher }) => startQuackbackConfigWatcher())
      .catch((err) => log.error({ err }, 'failed to start config-file watcher'))
  }

  // Background processing is role-gated: QUACKBACK_ROLE=web replicas serve
  // HTTP and enqueue only. Cloud runs a dedicated worker replica.
  import('./jobs/wake')
    .then(({ startJobWakePublisher }) => startJobWakePublisher())
    .catch((err) => log.error({ err }, 'failed to start job-wake publisher'))

  // With a fleet id, uptime state is kept per fleet in tables the registry
  // migration creates; every pooled process looks for them each minute so
  // readiness reports a missing one (a no-op without a fleet id).
  if (config.isPooledTenancy) {
    import('./domains/status/status.fleet-state-check')
      .then(({ startFleetStateChecks }) => startFleetStateChecks())
      .catch((err) => log.error({ err }, 'failed to start the per-fleet uptime table check'))
  }

  // Processes that serve user traffic accept heartbeat pings, and stamp that
  // they do, so a miss during our own outage is held rather than confirmed.
  const role = getProcessRole()
  if (role === 'web' || role === 'all') {
    import('./domains/status/status.ingest-liveness')
      .then(({ startIngestLivenessStamps }) => startIngestLivenessStamps())
      .catch((err) => log.error({ err }, 'failed to start ingest liveness stamps'))
  }

  // Uptime checks run in their own role, in `all`, and in a worker that opts in.
  if (shouldRunProber()) {
    import('./domains/status/prober')
      .then(({ startProber }) => startProber())
      .catch((err) => log.error({ err }, 'failed to start the prober'))
  } else if (shouldWatchProberCoverage(config.isPooledTenancy)) {
    // A web + worker split checks nothing unless a prober replica runs or one
    // worker opts in, so this worker says so when monitors go unchecked.
    import('./domains/status/prober/prober-coverage')
      .then(({ startProberCoverageWatch }) => startProberCoverageWatch())
      .catch((err) => log.error({ err }, 'failed to start the prober coverage watch'))
  }

  if (shouldRunWorkers()) {
    void startAfterFloorCheck(floorChecked, () => startBackgroundProcessing())
  } else if (getProcessRole() === 'prober') {
    log.info(
      'QUACKBACK_ROLE=prober runs monitor checks only; jobs, sweeps and event delivery ' +
        'run on a worker (or role=all) replica'
    )
  } else {
    // Web replicas write domain events and enqueue jobs but do NOT claim them.
    // Since EVENTING-V2's cutover made the job-owned outbox the SOLE delivery
    // path, a deployment that scales web replicas MUST also run at least one
    // worker-role (or 'all') replica, or every webhook / notification /
    // workflow will pile up unpublished. Warn (not info) so a web-only
    // topology is loud in the logs.
    log.warn(
      'QUACKBACK_ROLE=web — queue workers are worker-side; ' +
        'ensure a worker (or role=all) replica is running or events will not be delivered'
    )
  }
}

/**
 * Boot the background tiers and the periodic sweepers. Runs under
 * `QUACKBACK_ROLE=worker` and the single-process default (`all`), never on
 * web-role replicas. Every sweeper holds a cross-instance sweep lock, so
 * multiple worker replicas stay safe.
 *
 * Under pooled tenancy the same timers run: compute and Postgres stay up, so
 * fanning a tick across the fleet is just the work, not a reason to park it
 * on a cron container that starts, sweeps, and exits.
 */
function startBackgroundProcessing(): void {
  // The job worker — every background queue in the process. It runs
  // under BOTH tenancy modes, because a job row lives in the workspace's own
  // database and the job worker opens a real workspace scope around every claim.
  void startJobWorkerAfterEmailSettings()

  // Boot-time page_views partition ensure. It stays at boot rather than
  // waiting for the 02:30 slot because beacons are dropped while a day has no
  // partition, and an instance that was down long enough to exhaust its
  // week-ahead window would otherwise lose a day of them.
  Promise.all([
    import('./domains/analytics/partition-maintenance-queue'),
    import('@/lib/server/workspaces/fleet'),
  ])
    .then(([{ ensurePageViewPartitionsAtBoot }, { runFleetPass }]) =>
      runFleetPass('sweep', () => ensurePageViewPartitionsAtBoot())
    )
    .catch((err) => log.error({ err }, 'boot-time partition ensure failed'))

  // Telemetry used to live on the daily cron container (a web replica does
  // not arm it from bootstrap). The always-on worker owns it now. Detach
  // from any inherited request scope so withSweepLock fans out fleet-wide.
  import('@/lib/server/log-context')
    .then(({ runWithoutLogContext }) =>
      runWithoutLogContext(async () => {
        const { startTelemetry } = await import('@/lib/server/telemetry')
        await startTelemetry()
      })
    )
    .catch((err) => log.error({ err }, 'failed to start telemetry'))

  // One-time copy of files stored before the workspace storage layout into it
  // (`storage/legacy-relocation.ts`). Single-workspace only: under pooled
  // tenancy the bucket is shared and a bare key belongs to nobody. Runs in the
  // background so readiness never waits on a bucket listing.
  if (!config.isPooledTenancy) {
    import('@/lib/server/storage/legacy-relocation')
      .then(({ armLegacyStorageRelocation }) => armLegacyStorageRelocation())
      .catch((err) => log.error({ err }, 'failed to arm the storage relocation'))
  }

  // The scheduled sweeps. Bodies live in `cron/fleet-jobs.ts` so a one-shot
  // `QUACKBACK_CRON_JOB` run and this timer schedule execute the same code.
  import('@/lib/server/cron/fleet-jobs')
    .then((jobs) => {
      // Space reclamation for the tables that replaced Redis (kv_store,
      // rate_bucket, kv_set_member, presence_stream, realtime_overflow).
      // Hourly rather than daily because rate buckets churn per request.
      setTimeout(() => void jobs.runKvSweep(), 45_000)
      setInterval(() => void jobs.runKvSweep(), 60 * 60 * 1000)

      // Daily maintenance: audit prune, invite sweep, outbox retention, logs.
      setTimeout(() => void jobs.runDailyMaintenance(), 30_000)
      setInterval(() => void jobs.runDailyMaintenance(), 24 * 60 * 60 * 1000)

      // Stale/missing post summaries. AI calls are expensive, so the sweep lock
      // keeps it to one replica per tick. 5s delay lets other startup finish.
      setTimeout(() => void jobs.runSummarySweep(), 5_000)
      setInterval(() => void jobs.runSummarySweep(), 30 * 60 * 1000)

      // Duplicate-post detection. 15s delay staggers after summary's 5s.
      setTimeout(() => void jobs.runMergeSweep(), 15_000)
      setInterval(() => void jobs.runMergeSweep(), 30 * 60 * 1000)

      // Changelog publish-notification reconciler: announces any live entry
      // whose notification was missed (a dropped delayed-publish job, or a
      // dispatch that failed after the synchronous publish).
      setTimeout(() => void jobs.runChangelogNotifyReconcile(), 25_000)
      setInterval(() => void jobs.runChangelogNotifyReconcile(), 5 * 60 * 1000)

      // Same shape, for status_incidents.notified_at.
      setTimeout(() => void jobs.runStatusNotifyReconcile(), 28_000)
      setInterval(() => void jobs.runStatusNotifyReconcile(), 5 * 60 * 1000)

      // Scheduled-maintenance boot sweep: catches window start/complete
      // transitions missed while the process was down. Each handler is
      // idempotent, so overlap with a live delayed job is harmless.
      setTimeout(() => void jobs.runStatusMaintenanceSweep(), 31_000)
      setInterval(() => void jobs.runStatusMaintenanceSweep(), 5 * 60 * 1000)

      // Walks the workspace registry, which only exists under pooled tenancy.
      if (config.isPooledTenancy) {
        setTimeout(() => void jobs.runFleetMigratorPass(), 90_000)
        setInterval(() => void jobs.runFleetMigratorPass(), 60 * 60 * 1000)
      }

      log.info({ event: 'sweeps.armed' }, 'scheduled sweeps armed')
    })
    .catch((err) => log.error({ err }, 'failed to init the scheduled sweeps'))
}
