# The Postgres job queue

Background work on Postgres, per workspace, with leases. This is the substrate that
replaces Redis for the background tier (`SAAS-HOSTING-STACK.md` §7).

`QUACKBACK_TENANCY=single` — the default and every self-hosted install — gets one
loop, no workspace scope, and the same scheduled jobs on the cadences they have
always run on. Nothing here needs a registry or a control plane.

---

## 1. Why a lease, and not just `SKIP LOCKED`

`SELECT … FOR UPDATE SKIP LOCKED` is the standard Postgres queue claim, and on
its own it is not enough for this application. **The row lock releases the
instant the claiming transaction commits**, so the only way to hold a job for the
duration of the work is to keep that transaction open — which pins vacuum,
occupies a pooler slot, and turns a slow AI call into a database problem.
`help-center-translate` already needs a 120-second lock today; an export build or
a large import needs far more.

So the claim and the work are separated:

```
claimJobs()      short transaction: pending -> running, stamp lease + fencing token   COMMIT
<handler runs>   NO transaction open. Any duration.
heartbeatJob()   pushes locked_until forward, guarded by the fencing token
completeJob()    short transaction: running -> succeeded
```

and `reapExpiredLeases()` adjudicates leases whose owner died.

Measured, not asserted: a claimed row can be taken `FOR UPDATE NOWAIT` from
another connection while the job is still leased (`__tests__/job-queue.test.ts`),
and `pg_stat_activity` shows zero backends in a transaction while a job is held
across minutes of work (`scripts/job-lease-proof.ts long-lease`).

## 2. The reaper, and the thing it must never do

`import` and `export` deliberately run with one attempt, because a retry would
**double-import a customer's data**. A reaper that returned every expired lease
to `pending` would silently convert _"this job must run at most once"_ into
_"this job runs again whenever a process dies mid-work"_ — the same defect, with
no error and no log, arriving only under the failure it was meant to survive.

Two rules make at-most-once expressible. They are the same rule stated twice on
purpose, so neither is the only one:

1. **`attempts` is incremented by the CLAIM**, never by completion. A job with
   `maxAttempts: 1` that was claimed even once already reads `attempts = 1`, so
   it is spent whether or not anything ever reported back.
2. **`attempts < max_attempts` gates both the claim and the reaper's requeue.** A
   spent job is not claimable and is not requeueable; an expired lease on one
   becomes terminal `failed` with a named reason.

There is also a database-level `CHECK` that a `running` row carries a lease and a
non-`running` row does not, so a NULL `locked_until` can never read as "expired".

**At-most-once means exactly that.** A killed no-retry job may end up having run
zero times or once — never twice. "Always exactly once" is available to nobody:
it would require the side effect and the bookkeeping to commit together, and the
side effect is usually not in this database.

### Measured, at every kill point

`scripts/job-lease-proof.ts kill-matrix` SIGKILLs a worker at each of four
stages, then lets the reaper and a fresh worker do whatever they will.

| kill point                                             | maxAttempts=1 executions | maxAttempts=3 executions |
| ------------------------------------------------------ | ------------------------ | ------------------------ |
| after the claim commits                                | 0                        | 1                        |
| after the side effect is written                       | **1**                    | **2**                    |
| after the work finishes, before completion is recorded | **1**                    | **2**                    |
| after completion is recorded                           | 1                        | 1                        |

The right-hand column is the point of the table. It is a **positive control**: it
proves the harness can see a double execution. Without it, the left-hand column
of ones would be equally consistent with a harness that observes nothing, and the
run refuses to report a pass if the control does not fire.

## 3. The fencing token

Every write after the claim is guarded by `lease_token`. A process that stalls
past its lease, has its job reaped, then resumes and reports success updates zero
rows and is told its lease was lost. Without the token it would overwrite
whatever the job's new owner had done.

`heartbeatJob` returning `false` is the same signal arriving earlier: the reaper
decided this worker was dead while it was still working. That means either a
lease shorter than the work or a stalled process, and both are worth seeing, so
it logs at error rather than retrying quietly.

## 4. The workspace boundary

The queue is per-workspace **because the table lives in the workspace's own database**.
There is no shared queue, so there is no routing decision to get wrong and no
workspace parameter on `enqueueJob` — to enqueue for a workspace you must be in that
workspace's scope, at which point you are writing into its database.

That is a structural argument, and §3 of the plan is precisely the observation
that a wrong-workspace answer passes every structural check without erroring. So the
structure is not trusted on its own:

- every row is stamped with the workspace that enqueued it;
- **every claim asserts that stamp against the ambient scope**, and a mismatch is
  refused loudly and made terminal — never executed;
- the assertion lives inside `claimJobs`, not in each caller, so there is no
  version of "forgot to assert".

Demonstrated on a live two-workspace fleet with a database per workspace
(`scripts/job-workspace-proof.ts run`): jobs enqueued for each workspace executed only
against that workspace's own database (confirmed by `current_database()`, not by name),
zero cross-workspace observations in both orderings, and a row planted in one
workspace's queue but stamped for the other was refused:

```
job REFUSED: row workspace does not match the workspace scope that claimed it
last_error = workspace mismatch: row is stamped inst_…bravo, scope is inst_…alpha
```

## 5. Start-by-id, and the sweeper

Happy-path dispatch is **claim this `job_id` now**. After a `job_queue` insert
commits, `noteDurableWork` carries the id. Self-host `ROLE=all` / the worker
calls `claimById` (same lease stamp as `claimJobs`) and `runJob`. Cloud
`ROLE=web` POSTs `{ workspaceKey, jobIds }` to
`QUACKBACK_JOB_WORKER_URL/api/internal/job-wake`; the worker does the same
claim. A parked workspace's loop is started, then the id is claimed.

The poll loop is the **sweeper**, not how Slack work starts. Lost HTTP, a
full concurrency slot, or a worker restart still drain on
`JOB_POLL_INTERVAL_MS`. There is no second scheduler.

### An idle loop wakes when it has something to do

After a pass that claims nothing, a loop sleeps until the first of: its next
schedule slot, the `run_at` of its next delayed job, or the poll interval. The
poll interval is a ceiling, not a beat.

Under pooled tenancy that is a resource decision, not a latency one. Every wake
is a connection to the workspace's database, and a connection the pooler has
closed since the last one is a new server process with its own memory. A loop
that slept the poll interval whatever its slots were woke on its poll and again
on its slot; every loop booted at the same moment polled in step with the
others, so the whole fleet's connections opened together and closed together.
Sleeping to the slot puts each loop's wake at its own offset (§6), so they are
spread across the slot instead.

- A delayed job runs at its `run_at` instead of at the poll after it. The loop
  asks for the next one only when it is about to sleep for more than a few
  seconds; a loop that polls every second finds it anyway.
- A pass that fails sleeps the whole poll interval. Its schedule may not have
  moved past the slot it was working on, and sleeping to that slot would retry
  a failing database at once, for ever.
- The reaper and prune ride whichever pass comes first after they fall due. They
  never wake a loop on their own.

**LISTEN/NOTIFY is not the doorbell.** It does not survive a transaction-mode
pooler (measured: pooled endpoint delivered 0/N while `pg_listening_channels()`
lied green), and a parked loop has nothing listening. HTTP can both nudge an
awake loop and start a dormant one. The historical `WakeListener` / `job_queue_wake_trg`
path is not shipped on the pooled worker.

`queued_ms` on `job.started` is `claim_instant - run_at`. That is the SLO field
for enqueue → begin processing.

## 6. Scheduling

Cron schedules live on the job definition. On each schedule pass the runner
computes the **most recent slot at or before now** and enqueues it with a dedupe
key of `<queue>:<slot>`; the unique index on `(queue, dedupe_key)` is what makes a
slot spendable exactly once, decided by the database rather than by a lock.

Two properties follow, and both match what the repeatable jobs did:

- **No backfill.** A worker down for three hours runs an hourly sweep once on
  restart, not three times.
- **No duplicate on a race.** Two replicas ticking the same slot produce one row.

A worker that is running but behind does not build a backlog either. A slot is
not written while an earlier slot of the same schedule is due and has not had its
first run: a scheduled handler works on the state it finds, so the waiting row
does the later slot's work too. Schedules that share a queue (one per segment,
say) are told apart by their payload, and a row waiting to retry does not hold
the next slot back.

A scheduler's first pass adopts the slot in progress rather than running it, so a
restart does not replay one of everything. A job that sets `runOnFirstPass` runs
that slot instead, and the dedupe key makes it a no-op when the slot already ran.
`page-view-partitions` sets it: a parked workspace has no loop, so its partition
window can run out while it sleeps, and the loop that wakes it must not wait for
the next 02:30. So does `workflow-sweep`, which sends the warning that a deadline
is near: a workspace wakes a few minutes before one, and the next five-minute slot
can come after it.

The runner then sleeps to the next slot rather than re-asking every second — the
schedule is deterministic, and a tick that finds nothing is pure traffic against
a per-workspace database.

`cron.ts` supports the standard five-field syntax and **throws on anything else**
rather than falling back to a permissive reading. A mis-parsed cron expression
changes a sweep's cadence with no error anywhere, which is not a failure mode a
scheduler should be able to have.

### A fleet does not start a slot on the same second

Every pooled workspace loop evaluates the same crons, so a plain slot is a
fleet-wide starting gun: an hourly sweep starts in every workspace at once and
the shared database takes the whole fleet's work in one burst. Measured on a
fleet of about two hundred workspaces, every hourly `analytics` refresh started
inside one minute and the database ran out of memory.

So a pooled loop's scheduler carries a **spread key** (its workspace key) and
evaluates each cron a fixed offset behind real time. `scheduleOffsetMs` derives
the offset from a stable hash of the key, scaled into the
schedule's spread window: the smallest gap between two of its slots, capped at an hour.
A per-minute sweep therefore starts somewhere inside its minute, a five-minutely
one inside its five minutes, and an hourly or daily one somewhere inside an
hour.

- **The slot does not move.** The dedupe key and `scheduledFor` are the slot's
  instant, so each slot still runs once, and a replica that computes a
  different offset (or none) dedupes against this one.
- **The offset is stable**, so a workspace starts a schedule at the same point
  in every slot and replicas agree without coordinating.
- **A workspace's schedules on one cadence share its offset**, so its loop
  still wakes once a minute for its per-minute sweeps. Each tick asks every
  schedule's gate, and some gates query the database; an offset per schedule
  would multiply those queries across the fleet.
- **A single-workspace install has no spread key** and runs on the cron's own
  minute, exactly as before.

### The scheduler's memory is per workspace, and that is structural

`ScheduleState` is created by each workspace loop and **passed in**. It was a
module-scope `Map` keyed on the schedule name, and that is a cross-workspace defect:
one process runs one loop per workspace, so whichever workspace reached a slot first
advanced a counter every other workspace then read as "already done". Measured live
on two workspaces, each minute's sweep landed on exactly one of them. It
affected every scheduled sweep, and only `page-view-partitions` had a backstop.

Keying the map by workspace would have fixed the instance. Making the state a
parameter fixes the class — there is no shared object left to key wrongly, and
the compiler names every caller that has to decide whose state it is.

`ScheduleTickResult` reports `attempted` alongside `enqueued` for the same
reason. `enqueued` is what the database accepted, so it is 0 when another replica
won the slot — a healthy race. `attempted` is this scheduler's own decision, and
it is the only thing that separates "another replica got there first" from
"this scheduler never considered the slot due", which is what shared state
produced.

### Daylight saving

Both transitions were regressions against the repeatable jobs and both are now
covered by `__tests__/cron-dst.test.ts`, driven tick by tick under
`America/New_York`.

**Spring forward.** The slot search walks _absolute_ time, one minute of real
elapsed time per step, and only interprets each instant locally when asking
whether it matches. Walking wall-clock fields instead — the obvious
implementation — livelocks in the gap: stepping back from 03:00 asks for 02:59,
which does not exist, so the runtime normalises it _forward_ to 03:59 and the
walk oscillates until its budget runs out. `30 2 * * *`, which is
`page-view-partitions`, returned "no slot" on the transition day.

**Fall back.** The slot key is the **instant** (`toISOString()`), not the wall
clock. 01:30 EDT and 01:30 EST are different instants with the same wall clock, so
a local-time key collapsed the repeated hour onto one string and the unique index
threw the second pass away as a duplicate. An hourly schedule produced 7 slots
across 8 hours; a five-minutely one produced 48 where 60 were due.

The tests assert slots per **local calendar day** — 23 on the spring-forward day,
25 on the fall-back day, with the neighbouring days as controls — because a
window with arbitrary bounds cannot state that property.

A schedule whose wall-clock time does not occur on the spring-forward day (02:30)
still does not run that day.

Two things about that residual are worth stating precisely, because the obvious
justifications for it are both wrong. **It is not "what cron does"** — Vixie cron
explicitly runs fixed-time jobs from the skipped interval right after the jump.
It _is_ what the reference does: BullMQ on cron-parser, which is the behaviour
this piece is held to. **And the boot-time partition ensure does not cover it**,
because that only fires at boot and a long-lived process crossing the transition
never boots. What actually makes it harmless is that `ensurePageViewPartitions`
builds a **week ahead**, so a missed day costs one of seven days of runway and
the next day's run restores it.

## 7. Shape of the worker

`loops.ts` runs **one poll loop per workspace**. `workspaces/fleet.ts` already
answers "iterate all workspaces per tick", and that is the right answer for a
periodic sweep and the wrong one for a queue: the latency of an on-demand job
would become the tick interval times the workspace count.

`QUACKBACK_ROLE=web` does not start the job worker. Cloud runs a dedicated
`QUACKBACK_ROLE=worker` replica with a loop per active workspace. Unset
`QUACKBACK_ROLE` still means `all` (self-host).

A workspace whose database has not yet run the job-queue migration is
**skipped with a warning**, not crash-looped.

### A worker that starts parks idle workspaces unopened

When a worker starts, no workspace has a loop. It starts the loops of the
workspaces in use and parks the idle ones as they are, without opening their
databases. The **clock lane** (`clock-lane.ts`) then asks each parked one whether
it has a delayed job or a deadline, and the workspace is woken in time for it.

It asks one workspace at a time, in random order, with a rest of twice the last
question, between half a second and 30 seconds, so a start does not open every
idle database at once and a slow database slows the lane. A workspace that cannot
answer, or takes longer than a minute, is woken. A slow answer never replaces a
later one.

The price is that work in an idle workspace that falls due before its turn waits
for that turn, whether it was overdue at the start or came due since. With
questions of half a second a turn is a second and a half, so 400 idle workspaces
take about ten minutes, and longer when the database is slow. A job-wake still starts a parked loop at once, and a
request that counts as use starts it on the next refresh pass.

### Notifications that keep an idle workspace awake

The per-minute SLA sweep records a breach for reporting. The five-minute
`workflow-sweep` still owes a separate `sla.breached` event. Its deadline
checks the same unsettled clocks and time window as the sweep, from the
later of the first sweep and 24 hours ago. The deadline clears when the
sweep marks the clock, it pauses or settles, or it leaves the window.
Deleted tickets count toward neither sweep. Tickets without a customer
conversation get a marker without an event.

The same probe checks when each running clock first needs a warning.
It subtracts the widest live workflow lead, at least 15 minutes, from
the earliest unhandled clock. The worker wakes ahead of that instant.
After the warning fires the workspace can park until the breach is near.
Overdue clocks have no warning left to send.
The deadline only controls parking. The workflow schedule still runs its
other checks every five minutes.

The `events` deadline is the earliest publication time of a changelog entry
that requests an announcement and has no publication claim. This wakes the
workspace for the fleet reconciler even if the delayed job is missing.
Drafts, deleted entries, quiet publications and entries awaiting a choice
have no announcement deadline. An announcement can keep the workspace
awake for up to 24 hours after publication. The reconciler still tries
older entries whenever the workspace is awake.

### Draining a loop

When a workspace leaves the registry or parks, the worker removes its loop
and drains it alongside the refresh pass. Other workspaces can still wake
on later passes. A replacement starts immediately, but its polls and
starts by ID wait for that workspace's drains. The last drain wakes the
replacement so a serial queue still runs one job at a time.

An outstanding claim counts as work when deciding whether to park. After
a parked loop drains, the worker checks its deadlines and pending jobs
again to catch retries left behind since the parking probe.

Shutdown waits for retired and active loops. Closing a pool stops new
claims, including polls and starts by ID waiting for the claim lock.
A peek spends no attempt and can finish after shutdown. The pool waits
for claims sent to the database and drains the jobs they return. A claim spends an attempt (§2), which can be the job's
only one.

### A parked workspace is visited, not woken, for its upkeep

A pooled worker parks a workspace nobody has used for a while: it has no loop, so
nothing ticks its schedules. Some upkeep is owed all the same: last month's usage
report (when hosted billing is configured), the background work of an upgrade
(startup backfills and background indexes) and the page-view partition window.
It falls due for every parked workspace at the same moment, and a loop started
for it would start every schedule the workspace has.

So the worker **visits** (`parked-visits.ts`). A visit reclaims expired leases,
queues the upkeep under its usual dedupe keys, runs what is due on a pool of its
own, and leaves the workspace parked.

- **Upkeep queues only.** `concurrency` is counted per pool, and a loop that
  starts during a visit has a pool of its own. A queue that depends on that count
  for its order is therefore never run by a visit. Two pools may run the upkeep
  queues of one workspace at once, as two worker processes may: a batch of a
  backfill takes a lock, an index build and a report each have one row under one
  key, and the partition job creates the days that are missing and drops those
  past retention, which ends the same when it runs twice.
- **One at a time.** The next visit starts after a rest of four times the last
  one, between 30 seconds and 10 minutes, so a slow database slows the lane. The
  refresh pass never waits for a visit.
- **A long visit is left behind.** After 10 minutes a visit claims nothing more
  and the lane moves on, with a warning. Its job is not cancelled and keeps its
  `fleetConcurrency` slot. With two such visits unfinished
  (`VISITS_LEFT_BEHIND_MAX`) the lane logs a warning and visits nobody until one
  of them ends. No workspace has two visits at once.
- **Scheduled work waits for a turn (§10).** When other workspaces have every
  turn, the visit waits in line, within those 10 minutes.
- **Once per reported month and process.** A visit that fails, or leaves upkeep
  unfinished, is made again after an hour, and the wait doubles each time in a row
  up to a day. Workspaces not yet visited go first, in random order.
- **A report is owed until it is sent.** A new month is due at once, whatever
  retry is waiting. A visit also queues again any report that failed for good,
  whatever its month. It finds them in the queue, so a restart forgets none until they are
  pruned (45 days). An
  earlier month with no row is not queued: a report carries the counts of the day
  it is sent.
- **Settled means done.** Every monthly report's job row has succeeded, every
  backfill and follow-up has its done marker, no background index is missing, and
  no row of these queues is waiting. A paused queue is not asked about, which hides
  nothing of the others.
- **No wake for upkeep.** What the visit queues does not ring the scheduler
  (`withWorkSignalHeld`), nor does what an upgrade job enqueues: the delayed
  follow-up of a backfill waits for the next visit. A job any other handler
  enqueues wakes the workspace as it always would.
- **The clock is asked again.** A job can create a deadline (the report checks
  plan limits) or leave other work pending. So when a visit is left behind, and
  again when it ends, the worker asks when the workspace is next due. Work a
  hanging job commits after the first of these waits for the second.
  Upkeep left pending does not count, there or when the clock lane asks: the
  visit lane comes back for it.
- **A wake wins.** A workspace that wakes before its visit is skipped. One that
  wakes during it gets its loop at once, and the visit claims nothing more.
  Only upkeep queues can overlap a loop or a drain this way. None relies
  on the order in which a single pool runs its jobs.
- **Stopping waits.** `stopJobWorker()` starts no further visit and waits for
  any in flight, those left behind included, as it does for running jobs.

## 8. Configuration

Read from `process.env` directly rather than through the zod config, matching
`process-role.ts`: these must work in any context, including a worker process that
has not loaded the full application config.

| Variable                       | Default | Meaning                                                                                                                                                                                 |
| ------------------------------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JOB_POLL_INTERVAL_MS`         | 1000    | Longest an idle workspace loop sleeps. It wakes sooner for its next schedule slot or a delayed job (§5). Under pooled tenancy, a minute keeps each loop to one wake per slot            |
| `JOB_BATCH_SIZE`               | 5       | Jobs claimed per drain pass                                                                                                                                                             |
| `JOB_REAP_INTERVAL_MS`         | 15000   | How often expired leases are adjudicated                                                                                                                                                |
| `JOB_PRUNE_INTERVAL_MS`        | 1 hour  | How often terminal rows past retention are dropped (a per-workspace table scan; keep it slow)                                                                                           |
| `JOB_RETENTION_MS`             | 7 days  | How long terminal rows are kept. Must exceed any live cron slot key                                                                                                                     |
| `JOB_MAX_SCHEDULED_WORKSPACES` | 16      | Under pooled tenancy, how many workspaces run scheduled jobs at once in one worker process (§10)                                                                                        |
| `QUACKBACK_DISABLED_JOBS`      | unset   | Comma list of job names to pause, e.g. `spam-retention,file-retention`. See below                                                                                                       |
| `QUACKBACK_JOB_WORKER_URL`     | unset   | Cloud web only: origin of the worker (`http://worker.railway.internal:3000`). Publisher also requires `QUACKBACK_FLEET_INTERNAL_TOKEN`. Unset, rejected, or token-missing = poll floor. |

### Pausing a job

`QUACKBACK_DISABLED_JOBS=name,name` pauses the named jobs; the names are the
queue names in §10. A paused schedule writes no row, as a shut `cronEnabled`
gate does. A paused queue's rows stay `pending` with no attempt spent: no claim
path takes them (the poll or start-by-id), and they never fail because of the
pause. Neither its rows nor its schedule's deadline keep a parked workspace
awake or wake it. Take the name off the list and restart, and the rows run.

Pausing `workflow-dispatch` also pauses `workflow-sla-warning`,
`workflow-assistant-turn`, `workflow-email`, `workflow-notification`,
`workflow-ticket` and `workflow-ticket-notification`. The `assistant-handoff` queue can still route
chats and publish events. Pause it separately to hold handoffs.

Pausing `workflow-wait` also pauses `workflow-rating` and
`workflow-ticket-wait`. If a customer answers
while a workflow is saving its wait, the new rating job carries on from the
saved score. Workers that predate this queue leave those jobs pending. New
workers also read pending scores on `workflow-wait`. Pausing just
`workflow-rating` leaves timers and older jobs on `workflow-wait` running.

The three `workflow-ticket` queues hold work for tickets with no conversation.
Workers that predate them leave those jobs pending, and so does a server that
was rolled back. They run when a newer worker starts.

Each worker start logs one `job paused` line per paused job, and a warning for
a name that matches no job (which is ignored), so a forgotten pause shows up in
the boot log.

**A screen that shows a job's status shows a `pending` row as "Queued", never as
running.** A paused job's rows are `pending` with no end time; showing them as
active would hide the pause from the person waiting on the work.

### Older workflow timers

On claim and retry, `workflow-wait` checks older inactivity timers without
a saved reply count under the conversation lock. It reads `sinceAt` from
the latest matching `events` row for this conversation and workflow in the
week up to and including the run start. A run started by hand has no
subject. Only replies from its own start count. The check excludes the
millisecond of the original message because `sinceAt` loses microseconds.

Public human teammate replies after `sinceAt` end either reminder. Visitor
replies count after `sinceAt` for `customer_unresponsive` and from the run
start for `teammate_unresponsive`. Without an event, the worker looks back
one minute, still ignoring pre-start visitor follow-ups for teammate waits.
The shortest rule excludes its exact one-minute boundary. Deleted replies
count. Quiet runs save the count before continuing.

When the worker puts a timer on hold, it logs the run ID and reason.
The sweep skips held timers and reports `heldCount` and `oldestHeldAgeMs`
in its completion log. See the
[review commands](../../../../../../deploy/self-hosted/README.md#check-older-inactivity-reminders).

### Updating web and workers

Stop all old web and worker processes, including every `all` replica,
before starting the new version. Mixing versions can cause deadlocks,
missed handoffs and skipped SLA reminders. With separate services,
start the new workers first, then web. If you set `JOB_MAX_CONCURRENCY`,
[review pending jobs](../../../../../../deploy/self-hosted/README.md#check-pending-jobs-on-workers-with-a-concurrency-limit)
before starting the workers.

If migrations changed the database or the older build cannot recognise
[held reminders](../../../../../../deploy/self-hosted/README.md#check-older-inactivity-reminders) still present,
restore the matching backup before starting that build.

For a rollback with a compatible database, stop web first. For `all`,
stop incoming requests. Let the current workers drain until both queries
below return no rows in every workspace. Stop all current workers and
`all` replicas before starting the older version.

Check for unfinished handoffs.

```sql
SELECT status, count(*) FROM job_queue
WHERE queue = 'assistant-handoff' AND status IN ('pending', 'running')
GROUP BY status;
```

Check for parked ticket reminders and batches with unfinished rules.
A paused clock can keep a reminder waiting until the chat or ticket
resumes. Include future jobs in the check.

```sql
SELECT queue, status, count(*) FROM job_queue
WHERE status IN ('pending', 'running') AND (
  (queue = 'workflow-dispatch' AND dedupe_key LIKE 'workflow-sla-warning:plan:%'
    AND (payload #>> '{event,data,ticketId}' IS NOT NULL OR payload->'progress' ? 'remaining'))
  OR (queue = 'workflow-sla-warning' AND dedupe_key LIKE 'workflow-sla-warning:window:%'
    AND payload->'progress' ? 'remaining'))
GROUP BY queue, status;
```

If the target build predates parked chat reminders, count every
`workflow-sla-warning:plan:%` job on `workflow-dispatch` too. If it lacks
the `workflow-sla-warning` queue, drain that entire queue.

### Worker job logs

Every execution is one structured NDJSON line on stdout. A worker replica
(`QUACKBACK_ROLE=worker`) binds `service_name=quackback-worker`. Filter on
`event` plus `workspace_key` / `queue`. **Payloads are never logged** — IDs
only (`job_id`, `dedupe_key`, `attempt`, `max_attempts`, `duration_ms`).

| `event`              | level        | `msg`                    | when                                              |
| -------------------- | ------------ | ------------------------ | ------------------------------------------------- |
| `job.started`        | info         | `job started`            | handler begins                                    |
| `job.finished`       | info         | `job finished`           | handler succeeded and the lease completed         |
| `job.retrying`       | warn         | `job retrying`           | handler threw, attempts remain                    |
| `job.failed`         | error        | `job failed`             | terminal failure, no handler, or lost lease       |
| `job.waiting`        | debug        | `job waiting`            | what the job needs is busy, attempts remain       |
| `job.gave_up`        | warn         | `job gave up waiting`    | it was still busy on the last attempt             |
| `job.loop_started`   | info         | `job loop started`       | a workspace's poll loop armed                     |
| `job.loop_stopped`   | info         | `job loop stopped`       | that loop drained (workspace left, or shutdown)   |
| `job.worker_started` | info         | `job worker started (…)` | worker process has loops running                  |
| `job.worker_stopped` | info         | `job worker stopped`     | worker process drained the loops                  |
| `job.lease_expired`  | warn / error | `expired lease …`        | reaper requeued or terminally failed a dead lease |

`outcome` on a finish/fail line is `succeeded`, `failed`, `retrying`, or
`lease_lost`. A Railway search on `event:"job.failed" OR event:"job.gave_up"`
is the set to alert on; retries are `job.retrying` so they do not sit in the
same bucket.

A job that throws `WaitingRetryError` is waiting for something busy, not
failing. Each such attempt is `job.waiting` (no stack), and running out of
attempts is one `job.gave_up` line with the `reason`, **not** `job.failed`:
the work was not done, so it belongs in the alertable set, at a lower
severity. Today only `segment-person-evaluation` does this. When it gives
up, that person's membership of the named segments stays as it was until the
segment is next evaluated in full, which for a segment with no schedule is
only when someone runs it.

## 9. Workspace scope, and the shape this must not reproduce

A BullMQ `Worker` constructed inside a request's workspace scope **inherits that
scope for every job it ever processes** — the constructor captures the
AsyncLocalStorage context, and the queue modules that armed lazily on first
enqueue armed inside whatever request reached them first. Measured on the
BullMQ side with real Redis. No such module remains; the import hazard below
is what outlived them.

This queue does not have that shape, and it is worth being precise about why
rather than asserting it:

- **`loops.ts` opens a fresh `withWorkspaceScopeById(...)` around every pass.** The
  scope a handler runs in belongs to the pass that is running it. There is no
  long-lived worker object holding one.
- **The heartbeat timer is created inside that scope and cleared before the pass
  ends**, so it inherits the scope of its own job — which is correct — and cannot
  outlive it.
- **Handler modules are imported once at tier start, before any scope is open**
  (`primeJobHandlers()`). That closes the quieter version of the same risk: a
  dynamic `import()` executed inside a workspace scope would run the module's top
  level under that workspace's connection.

  **That guarantee reaches exactly as far as the static import graph, and an
  earlier version of this document overstated it.** Priming loads every
  handler _wrapper_ module; three of them deferred their sweep modules to call
  time, which is inside the per-pass workspace scope — and `resolveHandler`'s
  warning could not see it, because it only guards the outer import. Proven on
  the pooled fleet with a top-level probe in `sla.sweep.ts`: `(module not
imported)` after priming, `inst_gauntlet_alpha` after the job worker ran the sweep.

  Those imports are now static, and `__tests__/handler-imports.test.ts` scans
  every registered handler module and fails on a call-time `import(`. A source
  scan rather than a runtime assertion, because the property is about _when_ a
  module loaded and the module registry keeps no record of the scope it loaded
  under. `__tests__/priming.test.ts` pins the other half — that priming actually
  runs — because the scan proves only that the modules _can_ be primed.

  **The scan is one level deep, and the boundary is a cross-piece contract.** It
  reads the wrapper files named by `JOB_DEFINITIONS`, not their graph. Deepening it was measured and
  rejected: the modules those wrappers statically import carry 32 call-time imports
  across 12 files (`settings.service` 24, `conversation.service` 6,
  `pending-actions.service` 2) — ordinary lazy loading, none of it
  queue-specific. So the guarantee is: **the wrappers and their static graph load
  before any scope opens.** Deeper than that, a call-time import runs under
  whatever scope its caller has, which for a request is the _correct_ workspace; the
  hazard is only that the module is then shared process-wide, and only if it
  captured scope-dependent state at its top level.

  **That other half is `lib/server/policy/module-state/`**, the §4.4 scanner,
  which owns every module-scope mutable-state site it can see under
  `lib/server/**`, against a checked-in ledger, **with its recall limits recorded
  in that module's README**. Being a source scan, load order is irrelevant to it
  — it sees a captured singleton whether the module loaded at prime time, at call
  time, or never. That property is the reason coverage genuinely lives elsewhere
  rather than nowhere.

  **So state the dependency honestly: this piece's boundary is sound to exactly
  the degree that scanner's recall is.** It is the reason this piece declined to
  deepen its own scan, so a reader who later doubts the scanner needs to be able
  to find the limit rather than discover it. One gap is worth naming here because
  it is invisible from the ledger: `walkSourceFiles` skips `__tests__`,
  `node_modules`, `dist` and any `*.test.ts`, so a captured singleton in a
  server-side **test helper** is outside the contract entirely. Correct to skip —
  a test helper is not shipped — but not covered, and nobody should assume
  otherwise.

  A memo miss still resolves and logs — but that path only covers the wrapper,
  so the scan is what actually holds the property.

## 10. What runs here

**Every background queue in the process.** There is no second list and no
BullMQ left: `definitions.ts` is the registry, and
`__tests__/registry-doc.test.ts` fails if the table below drifts from it, so
this is derived rather than restated. Counts are deliberately absent from the
prose for the same reason — the last hand-written one ("seven queue modules")
went stale the moment a queue moved.

<!-- QUEUE-TABLE:START — generated from JOB_DEFINITIONS; do not hand-edit -->

| Queue                             | Schedule       | Concurrency | Attempts | Lease |
| --------------------------------- | -------------- | ----------- | -------- | ----- |
| `slack-hook`                      | —              | 1           | 3        | 60s   |
| `integration-deliveries-sweep`    | `0 3 * * *`    | 1           | 1        | 60s   |
| `integration-install-cleanup`     | —              | 1           | 1        | 60s   |
| `integration-installs-backfill`   | —              | 1           | 1        | 60s   |
| `anon-sweep`                      | `0 3 * * *`    | 1           | 3        | 60s   |
| `cimd-client-sweep`               | `45 3 * * *`   | 1           | 3        | 60s   |
| `page-view-partitions`            | `30 2 * * *`   | 1           | 3        | 60s   |
| `sla-breach-sweep`                | `* * * * *`    | 1           | 3        | 60s   |
| `snooze-sweep`                    | `* * * * *`    | 1           | 3        | 60s   |
| `status-escalation-sweep`         | `* * * * *`    | 1           | 1        | 60s   |
| `status-maintenance-window-sweep` | `* * * * *`    | 1           | 1        | 60s   |
| `status-monitor-retention`        | `25 * * * *`   | 1           | 3        | 60s   |
| `status-heartbeat-sweep`          | `* * * * *`    | 1           | 3        | 60s   |
| `monitor-registry-sync`           | —              | 1           | 9        | 60s   |
| `status-linked-replies`           | —              | 1           | 3        | 300s  |
| `workflow-date`                   | `* * * * *`    | 1           | 3        | 60s   |
| `workflow-sweep`                  | `*/5 * * * *`  | 1           | 3        | 60s   |
| `workflow-retention`              | `0 4 * * *`    | 1           | 3        | 60s   |
| `email-log-retention`             | `0 6 * * *`    | 1           | 3        | 60s   |
| `onboarding-email`                | —              | 1           | 3        | 60s   |
| `spam-retention`                  | `0 5 * * *`    | 1           | 3        | 60s   |
| `sending-domain-recheck`          | `20 6 * * *`   | 1           | 3        | 60s   |
| `sending-domain-watch`            | `7/10 * * * *` | 1           | 1        | 60s   |
| `domain-ownership-watch`          | `50 6 * * *`   | 1           | 3        | 60s   |
| `section-domains-watch`           | `55 6 * * *`   | 1           | 3        | 60s   |
| `ses-tenant-reconcile`            | `41 * * * *`   | 1           | 3        | 60s   |
| `analytics`                       | `0 * * * *`    | 1           | 3        | 60s   |
| `startup-backfill`                | `15 * * * *`   | 1           | 20       | 60s   |
| `ticket-frt-reconcile`            | —              | 1           | 20       | 60s   |
| `deferred-index-build`            | `35 * * * *`   | 1           | 5        | 60s   |
| `events`                          | —              | 6           | 6        | 60s   |
| `integration-sync`                | —              | 5           | 6        | 90s   |
| `integration-sync-sweep`          | `* * * * *`    | 1           | 1        | 60s   |
| `integration-sync-retention`      | `45 2 * * *`   | 1           | 3        | 60s   |
| `customer-field-sync`             | `* * * * *`    | 1           | 3        | 60s   |
| `jira-webhook-refresh`            | `* * * * *`    | 1           | 3        | 60s   |
| `event-dispatch`                  | —              | 5           | 10       | 60s   |
| `event-reactions`                 | —              | 1           | 3        | 60s   |
| `event-summaries`                 | —              | 2           | 3        | 60s   |
| `segment-evaluation`              | dynamic        | 2           | 3        | 60s   |
| `segment-person-evaluation`       | —              | 2           | 60       | 60s   |
| `file-preview`                    | —              | 2           | 2        | 120s  |
| `file-retention`                  | `40 4 * * *`   | 1           | 3        | 60s   |
| `staged-upload-sweep`             | `50 4 * * *`   | 1           | 3        | 60s   |
| `help-center-translate`           | —              | 1           | 3        | 120s  |
| `help-center-translate-resume`    | `25 * * * *`   | 1           | 1        | 60s   |
| `help-center-translate-catch-up`  | `40 3 * * *`   | 1           | 1        | 60s   |
| `help-center-reembed`             | —              | 1           | 3        | 120s  |
| `post-language-backfill`          | —              | 1           | 3        | 60s   |
| `post-language-name`              | —              | 1           | 3        | 60s   |
| `assistant-document-ingest`       | —              | 1           | 3        | 300s  |
| `assistant-document-upload-sweep` | `35 * * * *`   | 1           | 1        | 60s   |
| `assistant-native-split`          | `* * * * *`    | 1           | 3        | 60s   |
| `assistant-native-embed`          | —              | 1           | 3        | 120s  |
| `assistant-knowledge-embed`       | —              | 1           | 3        | 120s  |
| `assistant-website-sync`          | —              | 1           | 2        | 120s  |
| `assistant-website-sync-sweep`    | `5 * * * *`    | 1           | 1        | 60s   |
| `email-imap`                      | `* * * * *`    | 1           | 1        | 60s   |
| `workflow-dispatch`               | —              | 1           | 3        | 60s   |
| `assistant-handoff`               | —              | 8           | 5        | 60s   |
| `workflow-notification`           | —              | 4           | 4        | 60s   |
| `workflow-email`                  | —              | 4           | 10       | 60s   |
| `workflow-assistant-turn`         | —              | 4           | 3        | 60s   |
| `workflow-sla-warning`            | —              | 1           | 3        | 60s   |
| `workflow-wait`                   | —              | 4           | 3        | 60s   |
| `workflow-ticket`                 | —              | 1           | 3        | 60s   |
| `workflow-ticket-wait`            | —              | 4           | 3        | 60s   |
| `workflow-ticket-notification`    | —              | 4           | 4        | 60s   |
| `workflow-rating`                 | —              | 1           | 3        | 60s   |
| `import`                          | —              | 2           | 1        | 60s   |
| `export`                          | —              | 1           | 1        | 60s   |
| `membership-sync`                 | `*/15 * * * *` | 1           | 10       | 60s   |
| `portal-invite-release`           | `*/15 * * * *` | 1           | 3        | 60s   |
| `usage-report`                    | `10 * * * *`   | 1           | 10       | 60s   |

<!-- QUEUE-TABLE:END -->

`import` and `export` are the reason this primitive was built the way it was.
They are the at-most-once cases: they carry `maxAttempts: 1`, the claim spends
it before the handler runs, and the reaper's terminal branch is what stops a
process death from becoming a second import. Nothing else about them changed.

### The serial drain is gone, and this is what replaced it

The first cohort drained **serially**: claim a batch, run it to completion, then
go round and tick the schedule. `latestSlotAtOrBefore` returns only the slot
bracketing _now_, so slots that elapse while the loop is inside a long job are
**dropped, not delayed** — under BullMQ the delayed entry lived in Redis and ran
late. Observed live on the first cohort: a workspace whose loop sat inside a 125 s
drain had its 11:10 slot **simply absent**, and took every slot after.

That was negligible while every sweep was sub-second. It stopped being
negligible with `help-center-translate`, whose lease is 120 s.

**Each loop now runs a bounded worker pool.** `dispatchPass` claims what the pool
has room for, starts it, and returns; the loop's next act is the schedule tick,
so a running job never stands between a per-minute sweep and its slot. Three
shapes were available and the other two were rejected for reasons worth keeping:

- **Per-queue loops** multiply the poll traffic by the queue count against a
  per-workspace database, and this loop already holds a connection per workspace open
  by design (§7). One loop keeps one poll, one listener and one claim query per
  pass whatever the queue count.
- **A separate process for the slow queues** splits the deployment on a property
  ("slow") that is not stable — an AI call's duration is not a queue attribute —
  and doubles the always-warm connection count.
- **One undifferentiated pool** loses the reference's per-queue `concurrency`,
  and one of those numbers is load-bearing: `workflow-dispatch` is 1 because it
  dispatches in enqueue order, not because it is slow. Two dispatch jobs in
  parallel reorder a reply and a close on one conversation. That order holds
  within one worker process while jobs succeed first time; it is not global
  (see the reaction queues below).

So the cap is **per queue**, the claim asks for exactly the free slots each
queue has (one `LATERAL` query), and each queue's rows are leased for that
queue's own lease rather than the batch's longest.

Measured, on a fixture where one queue holds a 120 s job while a per-minute
schedule ticks alongside it (`scripts/job-concurrency-proof.ts`):

| drain shape                 | slow-queue runs | per-minute slots enqueued |
| --------------------------- | --------------- | ------------------------- |
| serial (the first cohort's) | 1               | **2 of 4**                |
| bounded pool (shipped)      | 1               | **3 of 3**                |

The serial column is the control: it is the shipped loop with the pool awaited
before it comes round again — literally what `drainOnce` did — and it reproduces
the dropped slots rather than asserting them. The run refuses to report a
result if the control does not lose a slot, because "no slots lost" is also
what a harness that cannot see a lost slot would print.

`JOB_MAX_CONCURRENCY` caps one workspace loop's total in-flight jobs. It defaults
to the **sum of every definition's `concurrency`**, which is exactly what the
reference allowed (one `Worker` per queue at its own concurrency), so the
default binds nothing. It exists because a pooled process runs one loop per
workspace, and an operator sizing connections cares about the product.

With a lower cap, an empty queue uses no capacity. Each poll considers all
enabled queues with free slots, then shares the available space one job per
queue at a time. A full poll rotates the starting queue for the next poll
in that pool. A restart resets the order. A row skipped because the poll
ran out of slots stays pending and unlocked without using an attempt.
An immediate start by job ID still needs capacity but does not participate
in that rotation.

**The events queue has five general slots and one for workflow hooks.**
The five general slots keep their existing order. When all five are occupied,
the next poll can use the extra slot to forward a workflow hook to
`workflow-dispatch`. Other deliveries and immediate starts by job ID use
only general slots. This leaves webhook throughput capped at five even
when the workflow slot is idle. The extra slot counts towards the workspace
and fleet limits. An explicit `JOB_MAX_CONCURRENCY` can leave no room for it.
Pausing `events` also pauses workflow hooks.

**`fleetConcurrency` is the cap across workspaces.** Every other cap here binds
one workspace's loop, so a pooled process can run a queue's `concurrency` times
the fleet. A definition that sets `fleetConcurrency` (`analytics` does) is held
to that many running jobs across every loop in the process. A claim reserves
the slots it asks for before it goes to the database and gives back the ones
it did not fill when it returns; each job it starts holds its slot until it
settles. Counting only jobs already running let loops that claimed together
each take the last free slot, and loops claim together exactly when the cap
matters: on a worker start, or after a database restart, when every loop finds
the same backlog at once. A claim in flight therefore holds its slots until it
returns, so a slow database defers capped work, which is the backpressure a
heavy queue wants. Jobs over the cap stay `pending`, unclaimed, so no lease
runs down while they wait. The cap is per process: two worker replicas allow
twice as many.

**Turns bound scheduled work as a whole.** `fleetConcurrency` bounds one queue,
not their sum. After a pause in the database, every schedule of every workspace
is due at once. So at most `JOB_MAX_SCHEDULED_WORKSPACES` workspaces claim from
queues with a schedule at the same time in one process. A workspace takes a turn
before its claim and keeps it until the last job it started from such a queue
settles; it counts once however many jobs it runs, because its connection pool
bounds what they can open. The others wait in line and are called as turns free
up. A turn ends after two minutes even if its jobs still run, so a long walk or a
handler that hangs cannot hold back every other workspace's sweeps. The limit is on starting work, so a heavy queue still sets its own `fleetConcurrency`. Queues without a schedule (`events`,
`export`) never need a turn. A row that a request writes to a queue with a
schedule (`segment-evaluation`, say) does. A single-workspace install has one
loop, so the limit never applies to it. While workspaces wait, the worker logs
`job.scheduled_work_waiting` at most once a minute.

**The fleet cap rule.** Every new heavy or fleet-wide job sets `fleetConcurrency`
(2 to 4) and `retryBackoffMs`, as `analytics` does. Heavy means it walks or
scans a large table or builds an index; fleet-wide means a schedule that runs in
every workspace. Without the cap, a fleet upgrade or a database restart starts
the same work in every workspace at once, which is how the hourly `analytics`
refresh took the database out of memory (§6). `startup-backfill`,
`ticket-frt-reconcile` and `deferred-index-build` follow it; a guard test
(`__tests__/upgrade-jobs-fleet-cap.test.ts`) holds them to it.

### What the move fixed rather than preserved

- **`workflow-dispatch`'s dedupe never worked.** The comment promised that
  re-enqueuing an event deduped on `workflow-dispatch:${event.id}`. bullmq
  rejects a custom id containing `:` unless it splits into exactly three parts,
  and that key is two, so every enqueue threw `Custom Id cannot contain :` and
  the trigger was retried to exhaustion. A `dedupe_key` column has no such rule.
  (The same defect hit `workflow-wait:${runId}`, the legacy two-part key a run
  parked before waits were sequence-keyed still used.)
- **Redis held every workspace's payloads in one un-namespaced list per queue.**
  Its shared connection set no key prefix and every queue name was a
  compile-time constant, so any consumer that ever attached would drain all
  workspaces from one list with no workspace discriminator. The queue table lives in the workspace's own
  database, and the claim asserts the row's stamp against the ambient scope.
- **Readiness could not see a missing consumer.** `ok = failed === 0` over
  eagerly-initialised workers reported `workers ok:true total:0` on a replica
  that had constructed none, because a worker never built is not _failed_. A
  worker-role process whose loops are not running is now unready, and the payload
  reports how many workspace loops it is serving.
- **`segment-evaluation`'s schedules stopped being a second copy.** They were
  repeatable jobs written into Redis, which had to be _restored_ at boot in case
  Redis had been cleared. They are now derived from `segments` rows on every
  tick, so there is no scheduler state to lose and nothing to reconcile.

### Measured against the reference

Same seeded database, same script, one run each
(`scripts/queue-parity-probe.ts`):

|                                      | reference `8310ee89d`  | this branch         |
| ------------------------------------ | ---------------------- | ------------------- |
| consumer                             | bullmq worker registry | postgres job worker |
| import: terminal status              | completed              | completed           |
| import: posts visible afterwards     | 2                      | 2                   |
| export: terminal status              | completed              | completed           |
| export: sizeBytes                    | 212258                 | 212198              |
| events: outbox rows published        | 1                      | 1                   |
| events: outbox rows left unpublished | 0                      | 0                   |
| events: hook deliveries              | 3                      | 2                   |

The byte and delivery counts differ because each run adds rows the next one
exports and fans out; the statuses and the post count are the like-for-like
part.

**Two things stopped this being driven over HTTP, both checked rather than
assumed.** A production build's API routes that call a server function fail
with `Server function info not found for 552eb43…` — **reproduced identically
on `8310ee89d`**, so pre-existing — and `vite dev` cannot start on a machine
whose inotify watch budget is exhausted (`ENOSPC`). The probe therefore drives
the same producers those routes call and reads the same rows their pollers
read. `/api/health/ready` _is_ served, and is where the readiness change is
visible.

**A false alarm worth recording**, because it looked exactly like a real
regression: the export job failed under this branch and succeeded on the
reference, repeatably. The cause was a leftover server from an earlier step
still attached to the same database, draining the same `job_queue` under an
environment with no S3 keys. Postgres queues have no per-consumer namespace,
so any process pointed at the database is a consumer — which is the same
property that makes the queue per-workspace, seen from the other side.

### Nothing is still Redis

The queues came here; the generic cache, rate limiting, pub/sub, presence,
visitor hashing and link previews went to `kv/` (see `kv/KV.md`). §7.4's final
cutover has since run: `ioredis` is no longer a dependency, `REDIS_URL` is no
longer read, and no service provisions a Redis. `policy/no-bullmq/` keeps the
queue package out.

**`email-imap` refuses to schedule under pooled tenancy** and says so at error.
Its mailbox is process-wide configuration while the queue is per workspace, so
scheduling it on every workspace's loop would have each workspace poll the _same_
mailbox and ingest the same message into its own database. Not a regression: the
BullMQ worker was never started under pooled tenancy either.

**Domain events are dispatched through this queue.** `emit()` writes an
`event-dispatch` job in the same transaction as the outbox row. The former
outbox relay (`LISTEN outbox_wake`, `outbox_relay_leader`, `relay-tier.ts`)
is gone; see `events/RELAY.md`. Leftover `dispatch_owner = relay` rows are
converted onto the job path when the job worker start.

**An event's reactions ride their own queues.** For a type that has reactions,
`emit()` also writes a job per reaction queue in that transaction. They do not
wait on `event-dispatch`, so a failing target resolver never delays a reaction
and a crash after the event is published cannot lose one. `event-summaries`
(the close summaries) runs concurrently, so a slow AI call cannot hold up an
SLA clock.

Each job's reactions share a deadline (`REACTION_DEADLINE_MS` in
`events/event-reactions.ts`: 30 s for `event-reactions`, 120 s for the
summaries). Past it the job fails, which frees its lane, and retries or is
dropped per the queue's `maxAttempts`; the job's abort signal cancels a
summary's AI call. A database call that cannot be cancelled keeps running in
the background, and its retry may overlap it, which the reactions tolerate
because their writes are guarded on the state they read.

`event-reactions` (SLA clocks, pair-ticket reopen, ticket first response,
CSAT confirm) runs one job
at a time per worker process, claimed in enqueue order, so in the common case
its reactions apply in event order. That is all it guarantees. The order is
not global:

- a failed job is retried with `run_at = now() + backoff`, behind later jobs;
- two replicas can each run one job at once;
- a job whose worker crashed runs again only once its lease lapses, after
  later jobs;
- a queue drained after a rollback runs old jobs late.

So the reactions that would go wrong out of order read the database instead of
relying on it:

- The response clocks read the conversation's message rows
  (`domains/sla/sla.messages.ts`). The first response settles at the first
  human reply since the SLA was applied. Every message reaction rebuilds the
  next-response cycles from the rows: after the first response each customer
  message restarts the wait, and the next human reply answers the latest one.
  The stamp carries the latest cycle and records which message opened it;
  moving it past an answered cycle logs that cycle's outcome in the same
  write, once (next-response events name their cycle in `meta.cycleAt`).
- Conversation snoozes and wakes settle the clock in the same transaction
  as the status change, even when a wake emits no status event. Ticket
  pauses and older conversation pauses are rebuilt from history
  (`domains/sla/sla.pause-history.ts`). A span starts when the status
  enters a paused state and ends when it leaves. A change between paused
  states keeps the same span. Customer messages also wake a snooze.
  Every SLA reaction reconciles the stamp with that history first
  (`sla.pause-reconcile.ts`). The stamp
  lists the spans it has excluded (`pausedSpans`) and holds the current one
  (`pausedAt`), and every ledger write is pinned to `pauseRevision`. So each
  span is excluded once, and a wake that runs after the next pause began ends
  the first pause at its own time.
- A close settles time-to-close or time-to-resolve at the first close since
  the SLA was applied, read from the status changes. A settle judges its clock
  as it stood at the settle's own time and stores that deadline, so a pause
  excluded before the settle ran leaves no trace on it.
- A customer ticket's first response is recomputed from the message rows of
  the ticket and its paired conversation (`domains/tickets/ticket-first-response.ts`)
  on every `message.created` and `message.deleted` of that conversation, so a
  late, repeated or reordered reaction writes the same value.
- The pair-ticket reopen leaves the ticket alone when its status moved after
  the message (a close, read from the row, or any move its activity log
  records; a status move and its record are written in one transaction), and
  writes only on the status it read.
- The CSAT confirm acts only on the involvement the rating was given about,
  the one open when it was submitted.
- SLA clocks normally ignore events before the current policy application
  (`appliedAt`). After an AI handoff, response clocks also count messages
  since the handoff (`responsesSince`) that were still visible when the
  policy started. When the same policy repeats for the same handoff,
  check questions at the latest application and teammate replies at the
  first application. Late reactions and warnings use the same cutoffs.
  Older records use their saved application time.
  The first application saves the IDs of visible automated updates.
  Repeats and late reactions exclude those same updates. An update sent
  after the policy step can still start a response clock. If an update
  displaced a customer question, applying the same policy at handoff
  restores the question's deadline and its separate warning, breach
  report and workflow notification markers. A reminder skipped while
  the update owned the clock is not replayed.

That narrows what a late, retried or replayed reaction can do; it does not
remove it. The known remaining effects:

- **An outcome of a replaced application is lost.** A reaction that runs
  after the SLA was applied again is ignored, so what it would have recorded
  against the replaced application is never logged.
- **A delayed ticket pause can affect a breach.** A ticket's pending
  status and the reaction that pauses its clock can reach the sweep
  at different times.
- **Stamps from before this build.** A stamp without `pausedSpans` takes the
  completed spans in its history as already excluded, which holds when its
  resumes ran. A pause that completes on an older build before its own first
  reaction succeeds (its pause job retried behind its wake) is taken as
  excluded too, so that span counts toward the clock once. A cycle armed without `nextResponseCycleAt` is adopted at the
  next message reaction: its opener is the latest customer message (before its
  reply, or at or before its deadline) whose own deadline is no later than the
  stamp's, read from at most 20 of them. The adopted cycle keeps its deadline
  and breach marker, so a reply after a sweep breach logs a settle after the
  breach, as the earlier build did. When none of those messages fits, the
  cycle is rebuilt from the messages instead, its deadline recomputed from
  its opener plus the spans the stamp has excluded.
- **An older build's resume does not record its span.** A resume
  run by an older build shifts the deadlines without adding
  the span to `pausedSpans`, so the next reconcile excludes that span a second
  time. An older build also re-arms without `nextResponseCycleAt`. After a
  rollback, both would outlive it and, after a later roll-forward, exclude
  spans twice or make a newer cycle look older than its opener; step 5 of the
  runbook below strips them.
- **The history follows the order events were written.** Status changes on the
  older emit path are written to the event log without waiting, so two moves
  in quick succession can be written in the opposite order to the moves
  themselves, and a pause span rebuilt from them can be wrong. The inline
  reactions before this change ran in the same written order.
- **Timestamps within the same instant.** A status move recorded in the same
  instant as the message can let a late reopen through or stop a legitimate
  one.

**Rolling back to a build that predates the reaction queues.** A worker built
before `event-reactions` and `event-summaries` has no definition for either,
so it never claims their rows: it only claims queues it has definitions for,
and the prune only deletes finished rows. Rows left behind stay `pending`,
count as standing work, so the workspace's job loop never goes idle, and run
late, against current state, once a newer worker is back. A web process of
that older build runs these reactions in-process and queues none, so there is
no gap or double once web and worker are on the same build. The window to
manage is web newer than the worker: the newer web queues reactions the older
worker never runs. An operator rolling back to a build that predates these
queues should drain them before starting the older build.

1. Stop web or, for `all`, stop incoming requests. Keep the current workers
   running to drain the queues.
2. Wait until this reports 0 in every workspace (`running` covers a job the
   newer worker still holds, which the reaper would otherwise return to
   `pending` after the rollback):

```sql
SELECT count(*) FROM job_queue
WHERE queue IN ('event-reactions', 'event-summaries') AND status IN ('pending', 'running');
```

3. [Check handoffs and SLA reminders](#updating-web-and-workers) before rolling the workers back.
4. Once the older worker is live and any lease it inherited has lapsed, delete
   whatever is still pending on the two queues, for example a retry scheduled
   after step 2:

```sql
DELETE FROM job_queue
WHERE queue IN ('event-reactions', 'event-summaries') AND status = 'pending';
```

5. Strip the next-response cycle marker and the pause ledger, which the older
   build neither writes nor clears, so they cannot outlive the rollback. A
   stamp without a ledger takes the spans in its history as already excluded
   after a roll-forward, which the older build's resumes did:

```sql
UPDATE conversations
SET sla_applied = sla_applied - 'nextResponseCycleAt' - 'pausedSpans' - 'pauseRevision'
WHERE sla_applied ?| array['nextResponseCycleAt', 'pausedSpans', 'pauseRevision'];
UPDATE tickets
SET sla_applied = sla_applied - 'pausedSpans' - 'pauseRevision'
WHERE sla_applied ?| array['pausedSpans', 'pauseRevision'];
```

Dropping those few reactions is better than running them days later. Any
left behind and run after a later roll-forward are subject to the remaining
effects listed above, with days of later activity to collide with instead of
seconds.

## 11. Running the evidence

```bash
# lease semantics, kill at every stage, with the positive control
DATABASE_URL=... bun run scripts/job-lease-proof.ts kill-matrix

# a job held across minutes of work with no transaction open, then SIGKILL
DATABASE_URL=... bun run scripts/job-lease-proof.ts long-lease --work-seconds 180

# the workspace boundary, on a real pooled fleet.
# This is the only harness with a cron schedule — job-lease-proof.ts is
# single-workspace and could not see a cross-workspace scheduler defect at all.
env $(cat pooled.env) bun run scripts/job-workspace-proof.ts run --a <id> --b <id>
env $(cat pooled.env) bun run scripts/job-workspace-proof.ts listen-endpoints

# the eight migrated queues, on a real two-workspace fleet: real producers, the
# real registry, both orderings, and a positive control that fails the run if
# any queue produced no effect in either workspace
env $(cat pooled.env) bun run scripts/job-eight-proof.ts run --a <id> --b <id>

# what the serial drain cost, with the serial shape itself as the control
DATABASE_URL=... bun run scripts/job-concurrency-proof.ts --work-seconds 130

# the `events` queue's four properties: the custom retry curve, bulk dedupe,
# cancelable delayed jobs, and webhook auto-disable — each with its control
DATABASE_URL=... bun run scripts/job-events-proof.ts

# like-for-like against the reference build. The SAME file runs on both trees
# against ONE seeded database, driving the real producers and reading the rows
# a caller would poll; it starts whichever consumer the tree has.
DATABASE_URL=... bun run scripts/queue-parity-probe.ts <label>
```
