-- @contract: additive
-- Who is serving this database, and the oldest build that may.
--
-- server_instances: one row per running server process. A process upserts its
-- row when it starts and renews lease_expires_at while it runs, so a row whose
-- lease has not expired names a build that may still be issuing queries. Only
-- the primary key is indexed: the renewal rewrites lease_expires_at every 30
-- seconds, and an index on it would stop that being a heap-only update.
CREATE TABLE IF NOT EXISTS "server_instances" (
  "instance_id" text PRIMARY KEY NOT NULL,
  "app_version" text NOT NULL,
  "role" text NOT NULL,
  "started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint

-- app_version_boots: the first time each build served this database. Written
-- once per version and never updated.
CREATE TABLE IF NOT EXISTS "app_version_boots" (
  "app_version" text PRIMARY KEY NOT NULL,
  "first_booted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

-- upgrade_state: durable facts about this database's upgrades, one row per
-- key. `min_app_version` is the oldest build allowed to serve it; no row means
-- no floor. `last_served_app_version` is the highest build that has served it.
-- Nothing is seeded here, so a replay of this file writes nothing.
CREATE TABLE IF NOT EXISTS "upgrade_state" (
  "key" text PRIMARY KEY NOT NULL,
  "value" text NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
