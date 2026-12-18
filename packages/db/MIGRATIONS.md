# Writing a migration

Migrations are SQL, written by hand in `drizzle/NNNN_<tag>.sql` with an entry in
`drizzle/meta/_journal.json`. Never run `db:generate`. Take the next free number
when the PR merges, not when you start.

The whole lineage of pending migrations runs in **one transaction**, so a
statement that scans or rewrites a big table holds its lock, and every lock taken
before it, for as long as the scan takes. A self-hosted boot waits at most
30 seconds for a lock (`DEFAULT_MIGRATE_LOCK_TIMEOUT_MS`, the same value the
fleet migrator uses); a migration that needs longer stops the boot with a lock
timeout error, changes nothing, and the next start tries again.

Every path that upgrades a database runs one routine, `upgradeDatabase()` in
`src/upgrade.ts`: the container's boot migration, the fleet migrator and a
pooled replica catching a workspace up. The boot holds its mutex in a
transaction on a second connection, so it is correct through a transaction-mode
pooler and needs two connections while it runs, three while it builds an index,
and a pool of four if a container on an older version starts in the middle of
it (that one holds a connection while it waits). See §11 of
`apps/web/src/lib/server/fleet/FLEET-MIGRATIONS.md`.

## The rule

`conversations`, `tickets`, `conversation_messages`, `events`, `email_log`,
`kb_articles` and `kb_article_translations` are the large tables (a help
center's article tables hold every article's full text).
`src/__tests__/migration-rule.test.ts` enforces this rule on every
numbered migration; migrations that predate it are listed there and the list only
shrinks.

1. **Numbered migrations hold DDL**, and data changes only on small config tables
   (roles, ticket types, ticket statuses, workflows).
2. **A data change on a large table is a startup backfill**, never an `UPDATE` in a
   migration. That includes a statement that rewrites the table: adding a stored
   generated or identity column, or changing a column's type or generation
   expression. Add a plain column, fill new rows with a trigger, and fill the
   old ones with a backfill, as `search_vector_v2` does (0360, 0361). Register
   it in `apps/web/src/lib/server/backfills/registry.ts`: it
   walks the table by `id` in short transactions after the server listens, keeps
   its cursor in kv and retries until it is done. Its readers must work on rows it
   has not reached yet.
3. **Indexes on a large table are never built in a migration**, except in the file
   that creates the table, where it is still empty. An index a boot or
   hot read needs goes in `CONCURRENT_INDEX_SPECS` (built before the server
   listens). Every other index goes in `DEFERRED_INDEX_SPECS`: the
   `deferred-index-build` job builds it after the server listens, one job per
   index, and its readers work, slower, until then. Say so on the entry, and list
   the index work in the release note.
4. **Constraints on a large table do not scan it.** A foreign key on a new column is
   written inline, which Postgres does not check for a new column with no default,
   and a replay is a no-op:

   ```sql
   ALTER TABLE tickets ADD COLUMN IF NOT EXISTS merged_into_id uuid
     REFERENCES tickets(id) ON DELETE SET NULL;
   ```

   Any other foreign key, and every check (also on a new column: an inline check
   scans the table), is added `NOT VALID` inside a guard, with the replay note
   directly above it. Validate it later, outside the migration transaction.

   ```sql
   -- @replay: guarded-by the constraint name in pg_constraint
   DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tickets_kind_ck') THEN
       ALTER TABLE tickets ADD CONSTRAINT tickets_kind_ck CHECK (kind IN ('a', 'b')) NOT VALID;
     END IF;
   END $$;
   ```

5. **Every person column on a large table gets an index.** A column that references
   `principal` makes each principal delete (the sign-in merge of an anonymous
   visitor, the daily anonymous sweep, a merge, an erase) scan the table for
   `ON DELETE`, unless an index leads with it. Add a partial index
   `(column) WHERE column IS NOT NULL` to `DEFERRED_INDEX_SPECS`, as
   `conversation_messages_deleted_by_principal_idx` does in the schema.
6. **On other tables, a check on a new column is written inline** on the column
   (`ADD COLUMN IF NOT EXISTS x text CHECK (...)`), and foreign keys inline in
   `CREATE TABLE IF NOT EXISTS`, so the file replays as a no-op. A bare
   `ALTER TABLE ... ADD CONSTRAINT` is refused by the replay-safety gate.
7. **The newest migrations stay safe to replay.** A data change or a guarded
   constraint goes in a `DO $$` block with a `-- @replay: guarded-by <reason>` line
   directly above it (see `0308_remove_approvals_leftovers.sql`). A bare `UPDATE`,
   a bare `DO` block and `SET NOT NULL` are refused. At least the newest 3
   migrations must be safe at every merge.
8. **A backfill or reconcile that updates `tickets` keeps `updated_at`.** The "recent"
   ticket list, search ranking, the REST `updatedAfter` sync and the retention clock
   read it. A Drizzle update sets ``updatedAt: sql`${tickets.updatedAt}` `` (the
   column's `$onUpdate` would otherwise bump it); raw SQL leaves the column out of
   `SET`. Every registered backfill supplies a fixture that seeds rows its step must
   change and returns the check of the result; the shared backfill test runs it
   and checks that `updated_at` did not move.

## Known schema differences

- `kb_articles.search_vector` on a database that ran an earlier build of 0326
  (before 0361 existed) keeps a `CASE locale` generation expression and sits last
  in the table; every other database has the English-only expression in its
  original place. Making them alike would rewrite `kb_articles`. Search reads the
  column only for `'en'` rows not yet backfilled, which both expressions index
  alike (see the 0361 header). `db:check-drift` exempts the column by name, so
  it does not report this. The migration that drops the column must use
  `DROP COLUMN IF EXISTS`, which removes it on every database.

## The schema floor

A new build migrates a workspace to its own bundled migrations before it serves
it. `MIN_SCHEMA_VERSION`, the Cloud web tier's floor, is a deploy setting the
fleet sets per roll: no PR changes it.

A Cloud worker can still roll before a workspace has migrated, so every new job
and backfill names the migration it needs (`requiresMigration`). The schedule
pass does not enqueue it for a workspace whose ledger lacks that migration, and a
job that still meets a missing migration throws, so the queue retries it rather
than failing it for good (`apps/web/src/lib/server/fleet/schema-floor.ts`).

## Who is serving a database, and the app floor

Migration `0362_upgrade_state` adds three small tables, and `src/upgrade-state.ts`
holds every statement that touches them. They are the groundwork for removing
schema safely in a later release; in this release nothing is removed and nothing
writes a floor.

- **`server_instances`: instance leases.** A serving process on a single-database
  install upserts one row when it starts (instance id, app version, role,
  `started_at`, `lease_expires_at`) and renews it every 30 seconds, one renewal
  at a time. The lease lasts 90 seconds by the database clock and is deleted at
  a clean shutdown and when a one-shot cron job (`QUACKBACK_CRON_JOB`) finishes.
  The delete waits up to five seconds for a renewal in flight, so that it is
  the last statement the process sends for its lease. Past that it is best
  effort: a renewal answered later can bring the row back, and it then expires
  like any other. A row whose lease has not expired names a build that may
  still be running queries. Every statement is a single plain row write: no
  advisory lock and no session state, so it is safe through a transaction-mode
  pooler.
- **`app_version_boots`: first boots.** The first time each app version served
  this database. Written once per version and never moved.
- **`upgrade_state`: durable upgrade facts,** one row per key.
  - `min_app_version` is the **app floor**: the oldest build allowed to serve
    this database. No row means no floor.
  - `last_served_app_version` is the highest version that has served this
    database. It only goes up; a rollback to an older build leaves it alone. It
    is recorded for a later release to read and nothing enforces it yet.

**The floor is checked in three places,** and each refuses with the same message,
which tells the operator to upgrade the deployment or restore a backup taken
before the upgrade:

1. the migration at container start (`migrate.ts`), before it plans or writes
   anything, so an old build never seeds a database a newer one has changed;
2. the server, at start and again on every lease renewal, which exits 1;
3. under pooled tenancy, pool checkout, which refuses that workspace with
   `app_below_floor`.

Only a definite answer refuses. A build exits or refuses when the database says
its floor is above the build. A read that failed, or a database that has not run
`0362` yet (a server started with `SKIP_MIGRATIONS=true` before its migration
job), is logged and tried again. The one closed direction: once a floor exists,
a build that cannot state its own version is refused.

**The server writes its lease before it reads the floor.** A later step will
remove schema only when no live lease names a build that still needs it, then
raise the floor. Lease first means a server about to pass the floor check is
already visible to that step.

**Builds before this one hold no lease.** "No old lease" means "no old server"
only for versions from the first one in `app_version_boots` onward. Whatever
reads the leases has to take that record into account.

**Pooled tenancy takes no lease.** A pooled replica serves many workspace
databases, and a workspace database suspends only at zero connections, so a
30 second heartbeat into each would keep every idle workspace awake. A pooled
replica does one floor read per pool, at checkout, on the connection checkout
has already opened. The served-version record follows on the same pool
without holding the checkout. Evidence that no older
replica is serving a pooled fleet has to come from the control plane's record
of what each service runs, not from workspace databases.

The build's version is the `APP_VERSION` constant in `src/upgrade-state.ts`. The
server bundle, `migrate.mjs` and `fleet-migrator.mjs` are built separately and
all carry it. A release bumps it together with `apps/web/package.json`; a test
fails when the two disagree.

## Heavy jobs

A new job that walks a large table, builds an index or runs in every workspace
sets `fleetConcurrency` (2 to 4) and `retryBackoffMs`. See the fleet cap rule in
`apps/web/src/lib/server/jobs/JOBS.md` §10.
