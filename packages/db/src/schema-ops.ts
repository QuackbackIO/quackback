/**
 * The schema steps that live *outside* drizzle's migration transaction.
 *
 * `migrate()` wraps the whole migration loop in one `session.transaction()`
 * (drizzle-orm@0.45.2), so the lineage is atomic: measured kills at 1.0/1.5/2.0/
 * 2.5 s leave `applied=0, tables=0` and kills at 3.0/3.5 s leave `226/147`,
 * never a partial. That is a real property and a reconciler can inherit it.
 *
 * **But only `migrate()` is atomic.** Extension creation, the concurrent index
 * builds and `seedSystemData()` all run outside that transaction, so a kill in
 * the tail leaves every migration applied *and* the database wrong. The ledger
 * will happily report success. Everything in this module exists because of that
 * gap:
 *
 * | Step | Why it is here |
 * | --- | --- |
 * | {@link ensureExtensions} | `runMigrations()` never issued `CREATE EXTENSION vector`, and no migration file does either, while `0000_initial` declares `vector` columns. A fresh database migrated through the runtime path could not succeed at all. |
 * | {@link dropInvalidIndexes} | An interrupted `CREATE INDEX CONCURRENTLY` leaves an *invalid* index. `IF NOT EXISTS` then treats it as present, so the next run skips it and exits 0 — leaving it INVALID forever. Healing has to happen *before* the build, not by re-running and hoping. |
 * | {@link ensureConcurrentIndexes} | Never called by the runtime path at all. Without it the 4 HNSW and 3 trigram indexes silently do not exist: no error, just a slow workspace. |
 * | {@link verifySchemaPostconditions} | The ledger is not evidence. Post-conditions have to be checked against the catalogue, independently of what `drizzle.__drizzle_migrations` claims. |
 *
 * ## Why this module exists as a module
 *
 * `ensureConcurrentIndexes` used to be a private function inside `migrate.ts`,
 * and `migrate.ts` calls `runMigrations()` at its top level — so importing it to
 * reuse the function ran migrations as a side effect. Any migrator role built on
 * it had to either shell out to the CLI or duplicate the index list. Both were
 * worse than moving the steps into a leaf module that `migrate.ts` imports: one
 * list, two consumers, no duplication to drift.
 *
 * Everything here takes a `postgres.Sql` rather than a `Database`, because
 * `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block and the
 * drizzle wrapper is not the right handle for a statement with that constraint.
 */
import { is } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
import type postgres from 'postgres'
import * as schema from './schema'

/**
 * Arbitrary application-chosen key identifying "quackback migrations" for
 * Postgres advisory locks. Any int8-range value works as long as it is stable
 * across processes; this one is just a readable literal. Cast explicitly to
 * bigint at the call site since it exceeds Postgres' int4 range and postgres-js
 * has no bigint parameter type.
 *
 * `pg_advisory_lock` is session-scoped, so it requires a session-mode
 * connection: through a transaction-mode pooler the lock is taken and released
 * on whichever backend happened to serve the statement, which is not a lock.
 */
export const MIGRATION_LOCK_KEY = 4_820_231_099
/** 32-bit namespace for the two-key lock (per-database via hashtext). */
export const MIGRATION_LOCK_NS = 48_202

/** Extensions the bundled schema depends on. `vector` is load-bearing from `0000_initial`. */
export const REQUIRED_EXTENSIONS = ['vector', 'pg_trgm'] as const

/**
 * The indexes that cannot be built inside the migration transaction.
 *
 * One list, three consumers: the creator, the post-condition check and the
 * heal. A new HNSW or trigram index added here is automatically verified,
 * which is the property a second hand-maintained "expected indexes" list would
 * not have.
 *
 * `concurrent: false` marks the one that genuinely cannot be built
 * concurrently: `page_views` is range-partitioned (0137) and Postgres rejects
 * `CREATE INDEX CONCURRENTLY` on a partitioned parent. It is still verified
 * like the others.
 */
export interface ConcurrentIndexSpec {
  name: string
  concurrent: boolean
  ddl: string
}

export const CONCURRENT_INDEX_SPECS: readonly ConcurrentIndexSpec[] = [
  {
    name: 'posts_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS posts_embedding_hnsw_idx ON posts USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL',
  },
  {
    name: 'kb_articles_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_articles_embedding_hnsw_idx ON kb_articles USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL',
  },
  {
    name: 'assistant_snippets_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS assistant_snippets_embedding_hnsw_idx ON assistant_snippets USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL',
  },
  {
    name: 'conversation_summaries_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS conversation_summaries_embedding_hnsw_idx ON conversation_summaries USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL',
  },
  {
    name: 'principal_display_name_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS principal_display_name_trgm_idx ON principal USING gin (display_name gin_trgm_ops) WHERE display_name IS NOT NULL',
  },
  {
    name: 'conversation_messages_content_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS conversation_messages_content_trgm_idx ON conversation_messages USING gin (content gin_trgm_ops) WHERE deleted_at IS NULL',
  },
  {
    // Search's close-spelling fallback on post titles (post.search.ts). posts
    // is a large table, so it is built here rather than in a migration.
    name: 'posts_title_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS posts_title_trgm_idx ON posts USING gin (title gin_trgm_ops) WHERE deleted_at IS NULL',
  },
  {
    name: 'user_name_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS user_name_trgm_idx ON "user" USING gin (name gin_trgm_ops)',
  },
  // Workspace search (ask-search.ts) reads every kind from an index: the text
  // the queries rank (each expression matches the query's, so the planner uses
  // it) and titles, emails, names and domains matched anywhere inside with
  // ILIKE '%query%'. user, conversations and tickets are large, so these are
  // built here rather than in a migration.
  {
    name: 'tickets_title_search_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_title_search_idx ON tickets USING gin (to_tsvector('english', title))",
  },
  {
    name: 'conversations_subject_search_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_subject_search_idx ON conversations USING gin (to_tsvector('english', coalesce(subject, '')))",
  },
  {
    name: 'changelog_entries_search_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS changelog_entries_search_idx ON changelog_entries USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, '')))",
  },
  {
    name: 'user_email_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS user_email_trgm_idx ON "user" USING gin (email gin_trgm_ops)',
  },
  {
    name: 'companies_name_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS companies_name_trgm_idx ON companies USING gin (name gin_trgm_ops)',
  },
  {
    name: 'companies_domain_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS companies_domain_trgm_idx ON companies USING gin (domain gin_trgm_ops)',
  },
  {
    name: 'kb_articles_title_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_articles_title_trgm_idx ON kb_articles USING gin (title gin_trgm_ops)',
  },
  // Help center keyword search (help-center-search-vector.ts). search_vector_v2
  // is a plain column a startup backfill fills, so on an upgrade it is NULL
  // when these are built and the builds are quick. The pending indexes hold
  // the rows the backfill has not reached, so a search finds them by their
  // computed vector without scanning the table; they are empty once it is done.
  {
    name: 'kb_articles_search_vector_v2_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_articles_search_vector_v2_idx ON kb_articles USING gin (search_vector_v2)',
  },
  {
    name: 'kb_article_translations_search_vector_v2_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_article_translations_search_vector_v2_idx ON kb_article_translations USING gin (search_vector_v2)',
  },
  {
    name: 'kb_articles_search_vector_v2_pending_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_articles_search_vector_v2_pending_idx ON kb_articles (id) WHERE search_vector_v2 IS NULL',
  },
  {
    name: 'kb_article_translations_search_vector_v2_pending_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS kb_article_translations_search_vector_v2_pending_idx ON kb_article_translations (id) WHERE search_vector_v2 IS NULL',
  },
  {
    name: 'changelog_entries_title_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS changelog_entries_title_trgm_idx ON changelog_entries USING gin (title gin_trgm_ops)',
  },
  {
    name: 'tickets_title_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_title_trgm_idx ON tickets USING gin (title gin_trgm_ops)',
  },
  {
    name: 'conversations_subject_trgm_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS conversations_subject_trgm_idx ON conversations USING gin (subject gin_trgm_ops)',
  },
  // Ticket due dates (0364). The inbox Due date sort reads
  // tickets_due_at_id_idx (due_at ASC NULLS LAST, id ASC is the btree default
  // order), and the ticket-due sweep, which runs every minute, and its deadline
  // provider read the partial tickets_due_alert_pending_idx: open, live tickets
  // with a due date whose overdue alert has not fired for that date. The sweep
  // repeats the predicate verbatim so the planner proves the index applies.
  {
    name: 'tickets_due_at_id_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_due_at_id_idx ON tickets USING btree (due_at, id)',
  },
  {
    name: 'tickets_due_alert_pending_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS tickets_due_alert_pending_idx ON tickets USING btree (due_at) WHERE due_at IS NOT NULL AND resolved_at IS NULL AND deleted_at IS NULL AND overdue_notified_for IS DISTINCT FROM due_at',
  },
  {
    // page_views is range-partitioned (0137); Postgres rejects CREATE INDEX
    // CONCURRENTLY on a partitioned parent ("cannot create index on partitioned
    // table ... concurrently"). Built non-concurrently on the parent, matching
    // how 0137 creates the table's other parent indexes; the index recurses to
    // existing partitions.
    name: 'page_views_principal_id_idx',
    concurrent: false,
    ddl: 'CREATE INDEX IF NOT EXISTS page_views_principal_id_idx ON page_views (principal_id) WHERE principal_id IS NOT NULL',
  },
]

/**
 * Indexes nothing needs at boot, built by the `deferred-index-build` job after
 * the server listens, one job per index.
 *
 * `CONCURRENT_INDEX_SPECS` is for the indexes a boot-time or hot read needs:
 * the boot builds every one of them before the server listens, so an upgrade
 * that skips releases waits for all of them. Every other new index on a large
 * table goes here instead, and its readers work, slower, until it exists. Say
 * so in a comment on the entry, and list the index work in the release note.
 *
 * Same shape as the boot list. A missing or invalid index from this list is
 * pending work, not a post-condition violation.
 */
export const DEFERRED_INDEX_SPECS: readonly ConcurrentIndexSpec[] = [
  // Nearest-neighbour search over knowledge passages, one index per parent
  // kind (assistant/documents-retrieval.ts, web-sources-retrieval.ts). Until
  // they exist the semantic shortlist cannot fill, and search scores every
  // passage instead: correct, slower on a large corpus.
  {
    name: 'assistant_knowledge_chunks_document_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS assistant_knowledge_chunks_document_embedding_hnsw_idx ON assistant_knowledge_chunks USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL AND document_id IS NOT NULL',
  },
  {
    name: 'assistant_knowledge_chunks_web_source_embedding_hnsw_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS assistant_knowledge_chunks_web_source_embedding_hnsw_idx ON assistant_knowledge_chunks USING hnsw (embedding vector_cosine_ops) WHERE embedding IS NOT NULL AND web_source_id IS NOT NULL',
  },
  // Word search over knowledge passages and past-conversation summaries
  // (assistant/keyword-search.ts), on the two tables that grow large. Until
  // they exist the keyword arm reads every row: correct, slower.
  {
    name: 'assistant_knowledge_chunks_content_fts_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS assistant_knowledge_chunks_content_fts_idx ON assistant_knowledge_chunks USING gin (to_tsvector('simple', content))",
  },
  {
    name: 'conversation_summaries_summary_fts_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS conversation_summaries_summary_fts_idx ON conversation_summaries USING gin (to_tsvector('simple', summary))",
  },
  // Counts of sent mail per purpose over a recent window, on email_log, which
  // grows large. Partial, so rows with no purpose and sends that were skipped
  // or failed add nothing to it. Until it exists those counts read the table:
  // correct, slower.
  {
    name: 'email_log_purpose_sent_idx',
    concurrent: true,
    ddl: "CREATE INDEX CONCURRENTLY IF NOT EXISTS email_log_purpose_sent_idx ON email_log (purpose, created_at) WHERE purpose IS NOT NULL AND status = 'sent'",
  },
]

/** The oldest server the lineage runs on (`CREATE OR REPLACE TRIGGER`). */
export const MIN_SERVER_VERSION_NUM = 140000
/** The oldest pgvector with the HNSW access method. */
export const MIN_VECTOR_VERSION = '0.5.0'

/**
 * A server that cannot run the lineage, found before the migration transaction
 * opens.
 *
 * The lineage is one transaction, so a missing prerequisite surfaces as a raw
 * SQL error from somewhere in the middle of it (`access method "hnsw" does not
 * exist`), after minutes of work that then rolls back, and again on every
 * restart. This error names every missing prerequisite at once, with the fix.
 */
export class MigrationPreflightError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      'The database is not ready for this version of Quackback; no migrations were applied.\n' +
        problems.map((p) => `  - ${p}`).join('\n')
    )
    this.name = 'MigrationPreflightError'
  }
}

export interface ExtensionAvailability {
  /** The version `CREATE EXTENSION` would install, or null when the server has none. */
  available: string | null
  /** The version installed in this database, or null. */
  installed: string | null
}

export interface PreflightFacts {
  serverVersion: string
  serverVersionNum: number
  database: string
  user: string
  /** `pg_temp` helper functions in the lineage need TEMPORARY on the database. */
  canCreateTemp: boolean
  extensions: Record<(typeof REQUIRED_EXTENSIONS)[number], ExtensionAvailability>
}

export async function readPreflightFacts(sql: postgres.Sql): Promise<PreflightFacts> {
  const [server] = await sql.unsafe<
    {
      server_version: string
      server_version_num: string
      database: string
      user: string
      can_temp: boolean
    }[]
  >(`
    SELECT current_setting('server_version')     AS server_version,
           current_setting('server_version_num') AS server_version_num,
           current_database()                    AS database,
           current_user                          AS user,
           has_database_privilege(current_database(), 'TEMPORARY') AS can_temp
  `)
  const rows = await sql.unsafe<
    { name: string; default_version: string | null; installed_version: string | null }[]
  >(
    `SELECT name, default_version, installed_version
       FROM pg_available_extensions
      WHERE name = ANY($1::text[])`,
    [[...REQUIRED_EXTENSIONS]]
  )
  const extensions = Object.fromEntries(
    REQUIRED_EXTENSIONS.map((ext) => {
      const row = rows.find((r) => r.name === ext)
      return [
        ext,
        { available: row?.default_version ?? null, installed: row?.installed_version ?? null },
      ]
    })
  ) as PreflightFacts['extensions']
  return {
    serverVersion: server!.server_version,
    serverVersionNum: Number(server!.server_version_num),
    database: server!.database,
    user: server!.user,
    canCreateTemp: server!.can_temp,
    extensions,
  }
}

/** Numeric dotted-version comparison, so `0.10.0` sorts after `0.5.0`. */
function versionAtLeast(version: string, minimum: string): boolean {
  const a = version.split('.').map((p) => Number.parseInt(p, 10) || 0)
  const b = minimum.split('.').map((p) => Number.parseInt(p, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return true
}

/**
 * Which prerequisites this run actually depends on.
 *
 * Each check is gated on the work that needs it, so an install that is already
 * current is never refused over a requirement it will not exercise (a hardened
 * role with TEMPORARY revoked, say):
 *
 * - `migrationsPending`: the server-version floor. Only pending migrations use
 *   syntax newer than the floor; a database with nothing to apply already ran
 *   them, or never will.
 * - `extensions`: pgvector (HNSW) and pg_trgm. Pending migrations use them, and
 *   so do the HNSW and trigram builds after the transaction, which run on every
 *   start. A current install has both installed at a working version, so the
 *   check costs it nothing.
 * - `tempTables`: TEMPORARY on the database. Only migrations that define
 *   `pg_temp` helpers need it, so it is required only when one is pending.
 */
export interface PreflightNeeds {
  migrationsPending: boolean
  extensions: boolean
  tempTables: boolean
}

const ALL_NEEDS: PreflightNeeds = { migrationsPending: true, extensions: true, tempTables: true }

/** Every unmet prerequisite this run needs, worded for the operator who has to fix it. */
export function preflightProblems(
  facts: PreflightFacts,
  needs: PreflightNeeds = ALL_NEEDS
): string[] {
  const problems: string[] = []
  if (needs.migrationsPending && facts.serverVersionNum < MIN_SERVER_VERSION_NUM) {
    problems.push(
      `PostgreSQL 14 or newer is required, but this server runs ${facts.serverVersion}. Upgrade PostgreSQL.`
    )
  }

  if (needs.extensions) problems.push(...extensionProblems(facts))

  if (needs.tempTables && !facts.canCreateTemp) {
    problems.push(
      `The database user "${facts.user}" lacks the TEMPORARY privilege on database ` +
        `"${facts.database}", which the upgrade needs. Run as a superuser: ` +
        `GRANT TEMPORARY ON DATABASE "${facts.database}" TO "${facts.user}";`
    )
  }
  return problems
}

function extensionProblems(facts: PreflightFacts): string[] {
  const problems: string[] = []
  const vector = facts.extensions.vector
  if (vector.installed !== null) {
    if (!versionAtLeast(vector.installed, MIN_VECTOR_VERSION)) {
      const upgradeable =
        vector.available !== null && versionAtLeast(vector.available, MIN_VECTOR_VERSION)
      problems.push(
        `pgvector ${vector.installed} is installed in database "${facts.database}", but HNSW ` +
          `indexes need ${MIN_VECTOR_VERSION} or newer. ` +
          (upgradeable
            ? 'Run as a superuser: ALTER EXTENSION vector UPDATE;'
            : 'Upgrade the pgvector package on the database server, then run as a superuser: ' +
              'ALTER EXTENSION vector UPDATE;')
      )
    }
  } else if (vector.available === null) {
    problems.push(
      'The "vector" extension (pgvector) is not available on this server. Install pgvector ' +
        `${MIN_VECTOR_VERSION} or newer for your PostgreSQL version (or use the pgvector/pgvector Docker image).`
    )
  } else if (!versionAtLeast(vector.available, MIN_VECTOR_VERSION)) {
    problems.push(
      `pgvector ${vector.available} is available on this server, but HNSW indexes need ` +
        `${MIN_VECTOR_VERSION} or newer. Upgrade the pgvector package on the database server.`
    )
  }

  const trgm = facts.extensions.pg_trgm
  if (trgm.installed === null && trgm.available === null) {
    problems.push(
      'The "pg_trgm" extension is not available on this server. ' +
        'Install the PostgreSQL contrib package for your PostgreSQL version.'
    )
  }
  return problems
}

/**
 * Refuse to start the migration transaction on a server that cannot finish it.
 * Read-only: it asks the catalogue and changes nothing.
 */
export async function assertMigrationPreflight(
  sql: postgres.Sql,
  needs: PreflightNeeds = ALL_NEEDS
): Promise<void> {
  const problems = preflightProblems(await readPreflightFacts(sql), needs)
  if (problems.length > 0) throw new MigrationPreflightError(problems)
}

/**
 * Create the extensions the bundled schema needs. Idempotent.
 *
 * A failure (usually a role that may not create extensions) is reported as a
 * {@link MigrationPreflightError} naming the extension and the statement a
 * superuser can run, rather than as the bare SQL error.
 */
export async function ensureExtensions(sql: postgres.Sql): Promise<void> {
  for (const ext of REQUIRED_EXTENSIONS) {
    try {
      await sql.unsafe(`CREATE EXTENSION IF NOT EXISTS ${ext}`)
    } catch (err) {
      const [row] = await sql
        .unsafe<{ database: string }[]>(`SELECT current_database() AS database`)
        .catch(() => [{ database: '(unknown)' }])
      const reason = err instanceof Error ? err.message : String(err)
      throw new MigrationPreflightError([
        `Could not create the "${ext}" extension in database "${row!.database}" (${reason}). ` +
          `Ask a database superuser to run: CREATE EXTENSION IF NOT EXISTS ${ext};`,
      ])
    }
  }
}

export interface InvalidIndex {
  schema: string
  name: string
  table: string
  /**
   * `indisready` tells the two interruption points apart. A `CREATE INDEX
   * CONCURRENTLY` killed in its first phase leaves `indisvalid=false,
   * indisready=false`; killed in the final validation phase it leaves
   * `indisvalid=false, indisready=true`. Both are unusable; both are reported.
   */
  isReady: boolean
  /** True when a constraint owns this index, so `DROP INDEX` would be refused. */
  constraintBacked: boolean
  /**
   * True while a `CREATE INDEX CONCURRENTLY` in another session is still
   * building it. A build in progress is invalid in the catalogue until its last
   * phase commits, exactly like a killed one; only the progress view tells them
   * apart.
   */
  building: boolean
}

/**
 * Every invalid index in the database, found by asking the catalogue rather
 * than by checking a list of names we expect to exist.
 *
 * That distinction is the whole point. A name list only sees the indexes whose
 * names someone remembered to write down; `pg_index.indisvalid` sees every
 * index in the database, including ones a future migration adds and ones a
 * partition inherited.
 */
export async function listInvalidIndexes(sql: postgres.Sql): Promise<InvalidIndex[]> {
  const rows = await sql.unsafe<
    {
      schema: string
      name: string
      table: string
      isready: boolean
      constraint_backed: boolean
      building: boolean
    }[]
  >(`
    SELECT n.nspname                    AS schema,
           ic.relname                   AS name,
           tc.relname                   AS table,
           i.indisready                 AS isready,
           EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid)
                                        AS constraint_backed,
           EXISTS (SELECT 1 FROM pg_stat_progress_create_index p
                    WHERE p.index_relid = i.indexrelid
                      AND p.datid = (SELECT oid FROM pg_database WHERE datname = current_database()))
                                        AS building
      FROM pg_index i
      JOIN pg_class ic     ON ic.oid = i.indexrelid
      JOIN pg_class tc     ON tc.oid = i.indrelid
      JOIN pg_namespace n  ON n.oid = ic.relnamespace
     WHERE NOT i.indisvalid
       AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
     ORDER BY n.nspname, ic.relname
  `)
  return rows.map((r) => ({
    schema: r.schema,
    name: r.name,
    table: r.table,
    isReady: r.isready,
    constraintBacked: r.constraint_backed,
    building: r.building,
  }))
}

export interface DropInvalidResult {
  dropped: InvalidIndex[]
  /** Constraint-backed invalid indexes, which `DROP INDEX` cannot remove. */
  skipped: InvalidIndex[]
  /**
   * Left for the next run: another session is still building the index, or the
   * table was busy past the lock timeout.
   */
  busy: InvalidIndex[]
}

/** How long the heal waits for a table lock before leaving that index for the next run. */
export const HEAL_LOCK_TIMEOUT_MS = 2_000

/** `lock_not_available` (a lock timeout) and `deadlock_detected`. */
const BUSY_SQLSTATES = new Set(['55P03', '40P01'])

/**
 * Drop invalid, non-constraint indexes so the build that follows actually
 * rebuilds them.
 *
 * This has to run **before** `ensureConcurrentIndexes`, and that ordering is
 * the entire fix. `CREATE INDEX CONCURRENTLY IF NOT EXISTS` treats an invalid
 * index as present: it emits a notice, skips the build, and returns success. So
 * "re-run the migrator" does not heal an invalid index — it certifies it. The
 * migrator would exit 0 with an index that can never be used by the planner and
 * will never be repaired, and nothing anywhere would say so.
 *
 * Constraint-backed indexes are reported rather than dropped. `DROP INDEX`
 * refuses them ("cannot drop index ... because constraint ... requires it"), and
 * an invalid one there means a failed `ALTER TABLE ... ADD CONSTRAINT ... USING
 * INDEX` — a different repair, and not one to guess at automatically.
 *
 * An index another session is still building is left alone. A background
 * build, a second replica or the boot before a restart can be part way through
 * one, and it reads as invalid until it finishes: dropping it would throw away
 * the build, and waiting on its table lock would stall every read of the table.
 * Each drop also gives up after `lockTimeoutMs` (a busy table, or a build that
 * started after the list was read) and leaves that index for the next run.
 */
export async function dropInvalidIndexes(
  sql: postgres.Sql,
  { lockTimeoutMs = HEAL_LOCK_TIMEOUT_MS }: { lockTimeoutMs?: number } = {}
): Promise<DropInvalidResult> {
  const invalid = await listInvalidIndexes(sql)
  const dropped: InvalidIndex[] = []
  const skipped: InvalidIndex[] = []
  const busy: InvalidIndex[] = []
  for (const idx of invalid) {
    if (idx.constraintBacked) {
      skipped.push(idx)
      continue
    }
    if (idx.building) {
      busy.push(idx)
      continue
    }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL lock_timeout = ${Math.trunc(lockTimeoutMs)}`)
        // Quoted identifiers: these names come from the catalogue, not from input,
        // but an unquoted mixed-case or reserved name would still fail to resolve.
        await tx.unsafe(`DROP INDEX IF EXISTS "${idx.schema}"."${idx.name}"`)
      })
      dropped.push(idx)
    } catch (err) {
      const code = (err as { code?: unknown }).code
      if (typeof code !== 'string' || !BUSY_SQLSTATES.has(code)) throw err
      busy.push(idx)
    }
  }
  return { dropped, skipped, busy }
}

/**
 * Build the indexes that cannot live inside the migration transaction.
 *
 * `IF NOT EXISTS` skips an *invalid* index as readily as a valid one, so each
 * spec's index is checked first and dropped when invalid, then built. Returns
 * the names it had to drop and rebuild.
 *
 * `beforeEach` runs, and is waited for, before each spec. A rejection stops the
 * loop before that spec's build starts.
 */
export interface IndexBuildEvent {
  phase: 'start' | 'done'
  name: string
  /** `missing`: never built. `invalid`: a killed build left it unusable. */
  reason: 'missing' | 'invalid'
  /** Set on `done`. */
  durationMs?: number
}

export async function ensureConcurrentIndexes(
  sql: postgres.Sql,
  specs: readonly ConcurrentIndexSpec[] = CONCURRENT_INDEX_SPECS,
  onBuild: (event: IndexBuildEvent) => void = () => {},
  beforeEach: () => Promise<void> = async () => {}
): Promise<string[]> {
  const rebuilt: string[] = []
  for (const spec of specs) {
    // The caller's guard, asked before every spec rather than once for the
    // list: one build can run for minutes, and whatever made it safe to start
    // the first (a migration mutex, say) may be gone by the fifth.
    await beforeEach()
    // Checked per spec as well as swept by dropInvalidIndexes, so a caller that
    // reaches this function without the sweep (or a build killed between the
    // sweep and here) still cannot certify an invalid index.
    const [existing] = await sql.unsafe<{ indisvalid: boolean; building: boolean }[]>(
      `SELECT i.indisvalid,
              EXISTS (SELECT 1 FROM pg_stat_progress_create_index p
                 WHERE p.index_relid = i.indexrelid
                   AND p.datid = (SELECT oid FROM pg_database WHERE datname = current_database()))
                AS building
         FROM pg_index i
        WHERE i.indexrelid = to_regclass($1)`,
      [spec.name]
    )
    // A valid index is left alone and reported as nothing, and its DDL is not
    // run. The IF NOT EXISTS build would change nothing, but Postgres takes the
    // table's SHARE UPDATE EXCLUSIVE lock before it looks up the name, so it
    // would queue behind (or deadlock with) a build already running on the
    // same table.
    if (existing?.indisvalid) continue
    // Another session is still building it (a reclaimed job's first run, say).
    // Dropping it would throw that build away; a later pass picks it up if the
    // build fails.
    if (existing?.building) continue
    const reason = existing ? 'invalid' : 'missing'
    onBuild({ phase: 'start', name: spec.name, reason })
    const started = performance.now()
    if (existing) {
      // DROP INDEX CONCURRENTLY is refused on a partitioned parent, exactly
      // like the build, so it follows the spec's own `concurrent` flag.
      await sql.unsafe(
        `DROP INDEX ${spec.concurrent ? 'CONCURRENTLY ' : ''}IF EXISTS "${spec.name}"`
      )
      rebuilt.push(spec.name)
    }
    await sql.unsafe(spec.ddl)
    onBuild({
      phase: 'done',
      name: spec.name,
      reason,
      durationMs: performance.now() - started,
    })
  }
  return rebuilt
}

export interface PostconditionViolation {
  kind: 'invalid_index' | 'missing_index' | 'missing_extension' | 'missing_table' | 'missing_column'
  detail: string
}

/**
 * Exactly what {@link verifySchemaPostconditions} looks at, carried in its own
 * report.
 *
 * A verdict is only as good as its scope, and this one used to have no way to
 * state its scope: it returned `ok: true` for a workspace whose `settings.cloud`
 * column did not exist and which 500'd on every page, because it checked
 * extensions and the concurrent indexes and nothing else while its name promised
 * the schema. Naming the checks in the report means a reader of a green verdict
 * can see what green did and did not mean, without reading this file.
 */
export const POSTCONDITION_CHECKS = [
  'no invalid index in any user schema, other than one another session is still building',
  'every concurrent index present',
  'every required extension installed',
  'every table this build declares exists',
  'every column this build declares exists',
] as const

export interface PostconditionReport {
  ok: boolean
  violations: PostconditionViolation[]
  /** What was checked. See {@link POSTCONDITION_CHECKS}. */
  covers: readonly string[]
  /** Everything observed, for the run log — reported whether or not it passed. */
  observed: {
    invalidIndexes: InvalidIndex[]
    /**
     * Indexes another session is still building (`CREATE INDEX CONCURRENTLY` in
     * progress). Not usable yet, and not a violation: the build is still running.
     */
    buildingIndexes: string[]
    missingIndexes: string[]
    /**
     * Background indexes ({@link DEFERRED_INDEX_SPECS}) that are missing or
     * invalid. Pending work for the `deferred-index-build` job, never a violation.
     */
    pendingIndexes: string[]
    extensions: string[]
    /** Declared tables absent from the database, as `schema.table`. */
    missingTables: string[]
    /** Declared columns absent from an existing table, as `schema.table.column`. */
    missingColumns: string[]
  }
}

interface DeclaredTable {
  schema: string
  name: string
  columns: string[]
}

/**
 * The tables and columns this build's Drizzle schema declares.
 *
 * Derived from the schema object the running code queries with, never from a
 * hand-written list — which is the property that makes it worth having. Drizzle
 * emits explicit column lists, so `findFirst()` on a table missing a declared
 * column *throws* rather than returning a null; the set of columns this function
 * returns is therefore the set whose absence takes a page down.
 */
export function declaredTables(): DeclaredTable[] {
  // The schema barrel also exports enums, relations and plain constants, and its
  // table types are each distinct literal-named generics, so a type predicate
  // over the union does not narrow. `is()` is the runtime check; the cast only
  // reunifies what it already established.
  return (Object.values(schema) as unknown[])
    .filter((v) => is(v, PgTable))
    .map((value) => {
      const config = getTableConfig(value as PgTable)
      return {
        schema: config.schema ?? 'public',
        name: config.name,
        columns: config.columns.map((c) => c.name),
      }
    })
}

/**
 * Verify the database, not the ledger.
 *
 * `drizzle.__drizzle_migrations` records that a migration *ran*. It cannot
 * record that the objects still exist, that a concurrent build finished, or
 * that anything since has dropped one. A run interrupted in the tail leaves a
 * complete ledger and a broken database, so a checker that consults the ledger
 * is a checker that agrees with the failure.
 *
 * Four checks, and none of them is derived from a hand-written list:
 *
 * 1. **The `indisvalid` sweep.** Every index in every user schema. No list of
 *    expected names, so it catches invalid indexes this module has never heard
 *    of — a future migration's, a partition's, an operator's.
 * 2. **Presence of the concurrent indexes.** The one thing the sweep cannot see:
 *    an index that was never built is not invalid, it is absent, and absence is
 *    silent. Derived from {@link CONCURRENT_INDEX_SPECS} — the same list the
 *    creator uses, so it cannot drift out of step with it.
 * 3. **Extensions.** A dropped `vector` makes every embedding column
 *    unqueryable while the ledger still reads complete.
 * 4. **The shape this build queries with.** Every table and column
 *    {@link declaredTables} names must exist. Added because checks 1–3 returned
 *    `ok: true` on a workspace whose `settings.cloud` column was absent and which
 *    500'd on every page: the ledger said complete, the post-conditions said
 *    correct, and the workspace was down. Drizzle emits explicit column lists, so a
 *    declared column that does not exist is not a missing value, it is a throw.
 *
 * **What it still does not cover, stated so a green verdict is readable.** Types,
 * nullability, defaults, constraints, triggers and functions are not compared,
 * and objects the database has but this build does not declare are ignored on
 * purpose — a workspace a newer image has already migrated past must keep being
 * served (§10.2), so extra is never a violation. Full bidirectional comparison
 * is what `db:check-drift` is for, and it needs the Drizzle Kit toolchain rather
 * than a query.
 */
export async function verifySchemaPostconditions(
  sql: postgres.Sql,
  opts: { deferredIndexSpecs?: readonly ConcurrentIndexSpec[] } = {}
): Promise<PostconditionReport> {
  const deferredSpecs = opts.deferredIndexSpecs ?? DEFERRED_INDEX_SPECS
  const deferredNames = new Set(deferredSpecs.map((s) => s.name))
  const invalid = await listInvalidIndexes(sql)
  // An invalid background index is a build the job will heal, not a broken database.
  // An index another session is still building is invalid in the catalogue until
  // its last phase commits; the heal leaves it to that builder, so it is
  // reported as building. If the build dies, the next check sees a leftover with
  // no builder and reports it.
  //
  // A required boot index is the exception: it is unusable until the build
  // commits and may never commit, so it stays a violation (a caller that retries
  // finds it valid or heals it) rather than certifying a database whose index
  // may not exist.
  const bootNames = new Set(CONCURRENT_INDEX_SPECS.map((s) => s.name))
  const isExemptBuild = (i: InvalidIndex) => i.building && !bootNames.has(i.name)
  const buildingIndexes = invalid
    .filter((i) => isExemptBuild(i) && !deferredNames.has(i.name))
    .map((i) => i.name)
  const invalidIndexes = invalid.filter((i) => !isExemptBuild(i) && !deferredNames.has(i.name))

  const present = await sql.unsafe<{ relname: string }[]>(`
    SELECT ic.relname
      FROM pg_class ic
      JOIN pg_namespace n ON n.oid = ic.relnamespace
     WHERE ic.relkind IN ('i', 'I')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
  `)
  const presentNames = new Set(present.map((r) => r.relname))
  const missingIndexes = CONCURRENT_INDEX_SPECS.filter((s) => !presentNames.has(s.name)).map(
    (s) => s.name
  )
  const invalidNames = new Set(invalid.map((i) => i.name))
  const pendingIndexes = deferredSpecs
    .filter((s) => !presentNames.has(s.name) || invalidNames.has(s.name))
    .map((s) => s.name)

  const extRows = await sql.unsafe<{ extname: string }[]>(`SELECT extname FROM pg_extension`)
  const extensions = extRows.map((r) => r.extname).sort()
  const missingExtensions = REQUIRED_EXTENSIONS.filter((e) => !extensions.includes(e))

  const columnRows = await sql.unsafe<
    { table_schema: string; table_name: string; column_name: string }[]
  >(`
    SELECT table_schema, table_name, column_name
      FROM information_schema.columns
     WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
  `)
  const columnsByTable = new Map<string, Set<string>>()
  for (const row of columnRows) {
    const key = `${row.table_schema}.${row.table_name}`
    let cols = columnsByTable.get(key)
    if (!cols) columnsByTable.set(key, (cols = new Set()))
    cols.add(row.column_name)
  }
  const missingTables: string[] = []
  const missingColumns: string[] = []
  for (const table of declaredTables()) {
    const key = `${table.schema}.${table.name}`
    const present = columnsByTable.get(key)
    if (!present) {
      missingTables.push(key)
      continue
    }
    for (const column of table.columns) {
      if (!present.has(column)) missingColumns.push(`${key}.${column}`)
    }
  }

  const violations: PostconditionViolation[] = [
    ...invalidIndexes.map((i): PostconditionViolation => ({
      kind: 'invalid_index',
      detail: `${i.schema}.${i.name} on ${i.table} is INVALID (indisready=${i.isReady}${
        i.constraintBacked ? ', constraint-backed' : ''
      }${i.building ? ', still being built by another session' : ''})`,
    })),
    ...missingIndexes.map((name): PostconditionViolation => ({
      kind: 'missing_index',
      detail: `${name} does not exist`,
    })),
    ...missingExtensions.map((name): PostconditionViolation => ({
      kind: 'missing_extension',
      detail: `extension ${name} is not installed`,
    })),
    ...missingTables.map((name): PostconditionViolation => ({
      kind: 'missing_table',
      detail: `table ${name} is declared by this build and does not exist`,
    })),
    ...missingColumns.map((name): PostconditionViolation => ({
      kind: 'missing_column',
      detail:
        `column ${name} is declared by this build and does not exist; every query this ` +
        'build issues against that table names it explicitly and will throw',
    })),
  ]

  return {
    ok: violations.length === 0,
    violations,
    covers: POSTCONDITION_CHECKS,
    observed: {
      invalidIndexes,
      buildingIndexes,
      missingIndexes,
      pendingIndexes,
      extensions,
      missingTables,
      missingColumns,
    },
  }
}
