import { databaseErrorForLog, errorMessageForLog } from '@quackback/logger/errors'
import { config } from 'dotenv'
config({ path: '../../.env', quiet: true })

import path from 'path'
import { fileURLToPath } from 'url'
import {
  AppBelowFloorError,
  DEFAULT_MIGRATE_LOCK_TIMEOUT_MS,
  isLockTimeoutError,
  MigrationMutexLost,
  MigrationPreflightError,
  upgradeDatabase,
} from './upgrade'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/** How long the first statement after the lock may take before the boot says why it may be waiting. */
const SECOND_CONNECTION_NOTICE_MS = 30_000

/** Pending migrations at or above which the "do not interrupt" notice is printed. */
const MANY_PENDING = 20

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

/**
 * The CLI entrypoint. `docker-entrypoint.sh` runs this at boot, and the control
 * plane's provisioning path shells out to it.
 *
 * It is deliberately a thin wrapper over {@link upgradeDatabase}, the same
 * routine the fleet migrator and pool checkout run, rather than a second
 * implementation: one runner, and this file only chooses its policy and prints
 * its progress.
 *
 * It waits for a table lock no longer than the fleet migrator does
 * ({@link DEFAULT_MIGRATE_LOCK_TIMEOUT_MS}). A long query or an open transaction
 * holding a table a migration alters stops this start with a lock timeout
 * instead of holding it; the lineage is one transaction, so nothing changed, and
 * the next start tries again.
 *
 * Four deliberate differences from the fleet migrator role:
 *
 * - **Session-mode is not enforced here.** This CLI has always run against
 *   whatever `DATABASE_URL` names, including a self-hosted install behind a
 *   connection pooler. Refusing that at boot would turn a working deployment
 *   into a crash loop. So the runner holds its mutex in a transaction on a
 *   second connection instead of as a session lock, and bounds lock waits with
 *   `SET LOCAL`: both are correct through a transaction-mode pooler, and
 *   neither leaves anything on a pooled server connection. The fleet migrator
 *   does enforce session mode, because there the direct endpoint is a field on
 *   the workspace record and there is no excuse for using the other one.
 * - **A hole in the ledger is reported, not repaired.** The fleet closes a hole
 *   by deleting ledger rows and replaying the span, and it can because its
 *   replay gate refuses a span that would write twice. Without that gate a
 *   failed replay would leave a shortened ledger for the next boot to trust,
 *   and a refusal here is a container that never starts. So this prints the
 *   missing migrations and carries on exactly as it always has.
 * - **The replay gate is not applied.** It refuses a pending span that contains
 *   a migration that writes data, on the grounds that the ledger may be behind
 *   the schema. A self-hosted ledger is written only by this CLI, and an
 *   ordinary upgrade from an older release has such migrations pending by
 *   design, so the gate would refuse legitimate upgrades.
 * - **A post-condition violation is loud but not fatal.** This process's job is
 *   to make the database servable, and an absent HNSW index makes a workspace slow,
 *   not broken; exiting non-zero would refuse to boot over a performance
 *   regression. The reconciler treats the same violation as a failed reconcile,
 *   because there it has somewhere to record it and something else to try.
 */
async function main() {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required')
  }

  // Allow overriding migrations folder via env var (for Docker); default to
  // ./drizzle relative to this script.
  const migrationsFolder = process.env.MIGRATIONS_FOLDER || path.resolve(__dirname, '../drizzle')

  console.log('🔄 Running migrations...')
  console.log(`   Migrations folder: ${migrationsFolder}`)

  let migrateStartedAt = 0
  let secondConnectionNotice: ReturnType<typeof setTimeout> | undefined
  // The migration running inside the transaction, so a failure can name it.
  let currentMigration: string | null = null
  const result = await upgradeDatabase(connectionString, {
    migrationsFolder,
    requireSessionMode: false,
    lockTimeoutMs: DEFAULT_MIGRATE_LOCK_TIMEOUT_MS,
    onStep: (step) => {
      if (step === 'lock') console.log('🔒 Waiting for migration lock...')
      if (step === 'app-floor') {
        console.log('🔓 Acquired migration lock')
        // The lock is held on one connection and the work runs on a second. A
        // pooler that gives this boot only one would leave the next statement
        // waiting for ever with nothing on screen, so say what it is waiting for.
        secondConnectionNotice = setTimeout(() => {
          console.log(
            '⏳ Still waiting for a second database connection. If a connection pooler sits in ' +
              'front of the database, it must allow this startup two connections at once.'
          )
        }, SECOND_CONNECTION_NOTICE_MS)
        secondConnectionNotice.unref?.()
      }
      if (step === 'ledger') clearTimeout(secondConnectionNotice)
      if (step === 'concurrent-indexes' && migrateStartedAt > 0) {
        console.log(
          `   Migrations committed in ${formatDuration(performance.now() - migrateStartedAt)}`
        )
      }
    },
    onLedgerGap: (gap) => {
      console.error(
        `⚠️  The migration ledger has a gap: ${gap.missing.length} migration(s) older than the ` +
          `newest applied one are not recorded as applied (${gap.missing.join(', ')}).`
      )
      console.error(
        '   Nothing was changed and startup continues. This usually means a migration was ' +
          'applied or removed by hand. If a page or job fails on a missing table or column, ' +
          'restore a backup or ask for help with this list.'
      )
    },
    onMutexReleaseError: (error) => {
      const reason = errorMessageForLog(error)
      console.error(
        `⚠️  The upgrade finished, but releasing the migration lock reported an error: ${reason}`
      )
      console.error(
        '   Nothing needs doing: the lock ends with its database connection, and startup continues.'
      )
    },
    onLockWaitCancelled: ({ pids, error }) => {
      if (error) {
        const reason = errorMessageForLog(error)
        console.error(
          `⚠️  Could not check for an older version waiting on the migration lock: ${reason}`
        )
        console.error(
          '   If an index build never finishes, stop the containers still running the older ' +
            'version until this upgrade is done.'
        )
        return
      }
      console.log(
        '⚠️  An older version was waiting for the migration lock and holding up an index ' +
          `build. Its wait was cancelled (database process ${pids.join(', ')}), so it reports ` +
          'a cancelled statement. Whatever was waiting there needs starting or trying again.'
      )
    },
    onPending: ({ tags }) => {
      if (tags.length === 0) {
        console.log('   Database schema is up to date')
        return
      }
      console.log(`   ${tags.length} pending migration(s): ${tags[0]} .. ${tags[tags.length - 1]}`)
      if (tags.length >= MANY_PENDING) {
        console.log(
          '⏳ This can take several minutes on a large database (usually the first start after ' +
            'an upgrade). Do not stop or restart the container until it finishes: the migrations run in one ' +
            'transaction, and an interrupted run rolls back and starts over.'
        )
      }
      migrateStartedAt = performance.now()
    },
    onIndexBuild: (event) => {
      if (event.phase === 'start') {
        console.log(
          `🔄 ${event.reason === 'invalid' ? 'Rebuilding invalid' : 'Building'} index ` +
            `${event.name} (can take a while on a large database)...`
        )
      } else {
        console.log(`   Built ${event.name} in ${formatDuration(event.durationMs ?? 0)}`)
      }
    },
    onMigration: (event) => {
      if (event.phase === 'start') {
        currentMigration = event.tag
        return
      }
      currentMigration = null
      console.log(
        `   [${event.index}/${event.total}] ${event.tag} (${formatDuration(event.durationMs ?? 0)})`
      )
    },
  }).catch((error: unknown) => {
    clearTimeout(secondConnectionNotice)
    if (currentMigration) {
      console.error(
        `❌ Migration ${currentMigration} failed; every migration in this run was rolled back.`
      )
    }
    if (isLockTimeoutError(error)) {
      throw new MigrationLockTimeout(currentMigration)
    }
    throw error
  })

  if (result.healed.length > 0) {
    console.log(
      `🩹 Dropped ${result.healed.length} invalid index(es) before rebuilding: ` +
        result.healed.map((i) => i.name).join(', ')
    )
  }
  for (const idx of result.unhealable) {
    console.error(
      `⚠️  ${idx.schema}.${idx.name} is INVALID and owned by a constraint; DROP INDEX cannot ` +
        'remove it. Repair by hand (the usual cause is a failed ALTER TABLE ... ADD CONSTRAINT ... USING INDEX).'
    )
  }

  console.log('✅ Migrations completed successfully!')
  console.log('✅ Seeded system data (statuses, roles, permissions)')

  const post = result.postconditions
  if (post && !post.ok) {
    // Loud, and separate from the ledger. Every migration applied and the
    // database is still not right — which is precisely the state the ledger
    // cannot express.
    console.error('❌ POST-CONDITIONS VIOLATED (the migration ledger reads complete anyway):')
    for (const v of post.violations) console.error(`   [${v.kind}] ${v.detail}`)
  } else if (post) {
    // Listed rather than summarised, because a green verdict is only as good as
    // its scope and this line is where a reader forms a belief about what green
    // covered.
    console.log('✅ Post-conditions verified:')
    for (const check of post.covers) console.log(`   ${check}`)
  }
  for (const name of post?.observed.buildingIndexes ?? []) {
    console.log(`⏳ Index ${name} is still being built by another session`)
  }
}

/** A migration waited longer than the lock timeout; worded for the operator. */
class MigrationLockTimeout extends Error {
  constructor(tag: string | null) {
    super(
      `${tag ? `Migration ${tag}` : 'A migration'} stopped on a lock timeout: it waited more than ` +
        `${DEFAULT_MIGRATE_LOCK_TIMEOUT_MS / 1000} s for a table that another session holds ` +
        '(a long query or an open transaction). Nothing was changed. Stop that session, or wait ' +
        'for it to finish, and start again.'
    )
    this.name = 'MigrationLockTimeout'
  }
}

main().catch((error) => {
  if (
    error instanceof MigrationPreflightError ||
    error instanceof MigrationLockTimeout ||
    error instanceof AppBelowFloorError ||
    error instanceof MigrationMutexLost
  ) {
    // Already worded for the operator; a stack trace would only bury it.
    console.error(`❌ ${error.message}`)
  } else {
    console.error('❌ Migration failed:', databaseErrorForLog(error) ?? error)
  }
  process.exit(1)
})
