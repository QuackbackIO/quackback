#!/bin/sh
set -e

echo "========================================"
echo "  Quackback starting..."
echo "========================================"

# Fleet migrator is a command, not a server. The default path below would
# otherwise run single-DB migrate.mjs against DATABASE_URL and bind PORT —
# which is the operator trap for QUACKBACK_ROLE=migrator on this entrypoint.
# Exact match: process-role trims, but the image contract is the env value.
if [ "$QUACKBACK_ROLE" = "migrator" ]; then
  echo ""
  echo "QUACKBACK_ROLE=migrator — running fleet migrator (no HTTP server, no single-DB migrate)"
  exec sh -c "bun /app/fleet-migrator.mjs enrol && bun /app/fleet-migrator.mjs run"
fi

# Migrations: skipped in K8s where a pre-upgrade Helm hook Job runs them
# before pods roll. Set SKIP_MIGRATIONS=true to opt out of the on-start
# migration step. Default behavior matches `docker run` ergonomics.
#
# A prober in another place (QUACKBACK_ROLE=prober with QUACKBACK_PROBER_API_URL,
# the rule in process-role.ts isRemoteProber) reaches the app over HTTPS and has
# no DATABASE_URL, so it never migrates. Both values are trimmed, as the app does.
trim() { printf %s "$1" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }
if [ "$(trim "$QUACKBACK_ROLE")" = "prober" ] && [ -n "$(trim "$QUACKBACK_PROBER_API_URL")" ]; then
  echo ""
  echo "Remote prober (QUACKBACK_PROBER_API_URL set): skipping startup migration (no database)"
elif [ "$SKIP_MIGRATIONS" = "true" ]; then
  echo ""
  echo "SKIP_MIGRATIONS=true — skipping startup migration (handled out-of-band)"
else
  echo ""
  echo "Running database migrations..."
  bun /app/migrate.mjs
  echo "Migrations complete."
fi

# Optionally seed the database
if [ "$SEED_DATABASE" = "true" ]; then
  echo ""
  echo "Seeding database..."
  bun /app/seed.mjs
  echo "Seeding complete."
fi

# Start the application
echo ""
echo "Starting Quackback server on port ${PORT:-3000}..."
echo "========================================"
exec bun .output/server/index.mjs
