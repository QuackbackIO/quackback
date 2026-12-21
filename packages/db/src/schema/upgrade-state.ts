/**
 * Who is serving this database, and the oldest build that may
 * (`0362_upgrade_state.sql`).
 *
 * The statements that read and write these tables live in
 * `src/upgrade-state.ts`, as raw SQL: each is a single plain statement, so it
 * is safe through a transaction-mode pooler, and the pool checkout path runs
 * them on a bare connection before any query builder exists for it.
 */
import { pgTable, text, timestamp } from 'drizzle-orm/pg-core'

/** One row per running server process, renewed while it runs. */
export const serverInstances = pgTable('server_instances', {
  /** Random per process. A restart is a new instance. */
  instanceId: text('instance_id').primaryKey(),
  appVersion: text('app_version').notNull(),
  /** `QUACKBACK_ROLE` of the process: web, worker, all or prober. */
  role: text('role').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  /** The database clock, never the server's. Past this the row vouches for nothing. */
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }).notNull(),
})

/** The first time each build served this database. Insert-only. */
export const appVersionBoots = pgTable('app_version_boots', {
  appVersion: text('app_version').primaryKey(),
  firstBootedAt: timestamp('first_booted_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Durable upgrade facts, one row per key. `min_app_version` is the app floor. */
export const upgradeState = pgTable('upgrade_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})
