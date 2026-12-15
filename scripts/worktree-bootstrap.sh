#!/bin/bash
# Bootstraps a linked git worktree for local dev: real `bun install` (not a
# node_modules symlink, which silently resolves packages/* back to the
# canonical checkout), builds the gitignored artifacts the app can't run
# without, and gives the worktree its own port and Postgres database so it
# can run alongside other worktrees without fighting over shared dev data.
#
# Usage: run from anywhere inside the worktree, e.g.:
#   ./scripts/worktree-bootstrap.sh
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORKTREE_ROOT="$(pwd)"
MAIN_ROOT="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"

if [ "$WORKTREE_ROOT" = "$MAIN_ROOT" ]; then
  echo "This is the main checkout, not a linked worktree. Nothing to bootstrap."
  exit 0
fi

echo "Bootstrapping worktree: $WORKTREE_ROOT"
echo ""

# ---------------------------------------------------------------------------
# 1. Dependencies
# ---------------------------------------------------------------------------
echo "Installing dependencies..."
bun install --frozen-lockfile
echo ""

# ---------------------------------------------------------------------------
# 2. packages/widget/dist — apps/web/src/routes/api/widget/sdk[.]js.ts does a
#    Vite ?raw import of it; without it, every route 500s in dev.
# ---------------------------------------------------------------------------
echo "Building widget bundle..."
bun run --cwd packages/widget build
echo ""

# ---------------------------------------------------------------------------
# 3. Per-worktree .env — reuse the canonical checkout's secrets, but this
#    worktree gets its own PORT and Postgres database so it doesn't collide
#    with other worktrees' dev servers/tests.
# ---------------------------------------------------------------------------
# Only a pre-existing worktree file can contain a choice made for this branch.
copied_env=false
if [ ! -f .env ]; then
  copied_env=true
  if [ -f "$MAIN_ROOT/.env" ]; then
    cp "$MAIN_ROOT/.env" .env
    echo "Created .env from the canonical checkout's .env"
  else
    cp .env.example .env
    echo "Created .env from .env.example (no canonical .env found at $MAIN_ROOT)"
  fi
fi

set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" .env; then
    local escaped
    escaped="$(printf '%s' "$value" | sed -e 's/[\/&]/\\&/g')"
    sed -i.bak -E "s|^${key}=.*|${key}=${escaped}|" .env
    rm -f .env.bak
  else
    printf '%s=%s\n' "$key" "$value" >>.env
  fi
}

read_env() {
  sed -n -E "s/^$1=[\"']?([^\"']*)[\"']?.*/\1/p" "${2:-.env}" | head -1
}

port_in_use() {
  lsof -iTCP:"$1" -sTCP:LISTEN -P -n >/dev/null 2>&1
}

# Every worktree targets the SAME docker-compose containers (they have fixed
# container_name entries) — pin the project name via .env so `docker compose
# up` recognizes them instead of trying to stand up a second stack under
# this worktree's directory name (which conflicts on container names).
set_env COMPOSE_PROJECT_NAME quackback

slug="$(basename "$WORKTREE_ROOT" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/_/g; s/^_+|_+$//g')"
slug="${slug:0:40}"
# The cut can land on a separator; a name must not end in one.
slug="${slug%_}"
# An all-non-ASCII directory name otherwise leaves an empty suffix and
# selects the main checkout's test database.
if [ -z "$slug" ]; then
  slug="worktree_$(printf '%s' "$WORKTREE_ROOT" | cksum | awk '{print $1}')"
fi

# Reuse the worktree's own PORT on a re-run, but not one it merely inherited
# by copying the main checkout's .env — that would collide with the main dev
# server. A value equal to main's counts as unassigned, so fall through to
# allocation (mirrors the DATABASE_URL != "quackback" guard below).
main_port=""
[ -f "$MAIN_ROOT/.env" ] && main_port="$(sed -n -E 's/^PORT=([0-9]+).*/\1/p' "$MAIN_ROOT/.env" | head -1)"
existing_port="$(read_env PORT)"
if [ -n "$existing_port" ] && [ "$existing_port" != "$main_port" ]; then
  port="$existing_port"
else
  claimed_ports=()
  while IFS= read -r wt_path; do
    [ "$wt_path" = "$WORKTREE_ROOT" ] && continue
    [ -f "$wt_path/.env" ] || continue
    p="$(sed -n -E 's/^PORT=([0-9]+).*/\1/p' "$wt_path/.env" | head -1)"
    [ -n "$p" ] && claimed_ports+=("$p")
  done < <(git worktree list --porcelain | awk '/^worktree /{print $2}')

  port=""
  for candidate in $(seq 3001 3099); do
    skip=""
    for c in "${claimed_ports[@]:-}"; do [ "$c" = "$candidate" ] && skip=1; done
    [ -n "$skip" ] && continue
    port_in_use "$candidate" && continue
    port="$candidate"
    break
  done
  [ -n "$port" ] || {
    echo "No free port found in 3001-3099" >&2
    exit 1
  }
fi

# Compare the local target, independent of credentials, scheme or query.
# The script always writes development URLs using localhost:5432, so an
# older bootstrap may have already changed the spelling of a copied URL.
local_database_name() {
  local target='^postgres(ql)?://([^/?]*@)?(localhost\.?|127\.0\.0\.1|\[::1\])?(:5432)?/([A-Za-z0-9_-]+)([?].*)?$'
  if [[ "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" =~ $target ]]; then
    local path="${1%%\?*}"
    printf '%s' "${path##*/}"
  fi
}

existing_database_url="$(read_env DATABASE_URL)"
main_database_url=""
[ -f "$MAIN_ROOT/.env" ] && main_database_url="$(read_env DATABASE_URL "$MAIN_ROOT/.env")"
main_local_db="$(local_database_name "$main_database_url")"
if [ "$copied_env" = false ] && [ "$existing_database_url" != "$main_database_url" ] &&
  [[ "$existing_database_url" =~ /([A-Za-z0-9_]+)$ ]] &&
  [ "${BASH_REMATCH[1]}" != "quackback" ] && [ "${BASH_REMATCH[1]}" != "$main_local_db" ]; then
  db_name="${BASH_REMATCH[1]}"
else
  db_name="quackback_${slug}"
fi

# Keep development names out of the shared and per-worktree test
# namespace, including a worktree literally called "test".
case "$db_name" in
  quackback_test|quackback_test_*)
    echo "Reserving ${db_name} for tests. Using quackback_dev_${slug} for development." >&2
    db_name="quackback_dev_${slug}"
    ;;
esac

set_env PORT "$port"
set_env BASE_URL "http://localhost:${port}"
set_env TRUSTED_ORIGINS "http://localhost:${port},http://acme.localhost:${port}"
set_env DATABASE_URL "postgresql://postgres:password@localhost:5432/${db_name}"
# The tests' own database. `bun run test` uses TEST_DATABASE_URL and nothing
# else, and each worktree gets its own so branches with different migrations
# do not share one.
# A value this worktree already has is kept, whatever server it names and
# however the line is written. One it merely inherited by copying the main
# checkout's .env is not: that is the main checkout's test database.
TEST_DATABASE_URL_LINE='^[[:space:]]*(export[[:space:]]+)?TEST_DATABASE_URL[[:space:]]*='
# The value of the last such line in a file, as the test run reads it: without
# quotes and without a trailing comment.
read_test_database_url() {
  [ -f "$1" ] || return 0
  sed -n -E "s/${TEST_DATABASE_URL_LINE}[[:space:]]*(.*)\$/\\2/p" "$1" | tail -n 1 |
    sed -E -e 's/[[:space:]]+$//' \
      -e 's/^"([^"]*)"([[:space:]]+#.*)?$/\1/' \
      -e "s/^'([^']*)'([[:space:]]+#.*)?\$/\\1/" \
      -e 's/[[:space:]]+#.*$//'
}
existing_test_database_url="$(read_test_database_url .env)"
inherited_test_database_url="$(read_test_database_url "$MAIN_ROOT/.env")"
local_test_db="$(local_database_name "$existing_test_database_url")"
main_local_test_db="$(local_database_name "$inherited_test_database_url")"
if [ "$copied_env" = false ] && [ -n "$existing_test_database_url" ] &&
  [ "$existing_test_database_url" != "$inherited_test_database_url" ] &&
  [ "$local_test_db" != "quackback_test" ] &&
  { [ -z "$local_test_db" ] || [ "$local_test_db" != "$main_local_test_db" ]; }; then
  # Kept: the line in .env is left exactly as it is.
  test_database_url="$existing_test_database_url"
  test_db_name="${test_database_url%%\?*}"
  test_db_name="${test_db_name##*/}"
  # Never migrate a database the test run would refuse: a hand-set line that
  # names the dev database must not have this branch's migrations applied.
  if ! [[ "$test_db_name" =~ ^([A-Za-z0-9]+[_-])*[Tt][Ee][Ss][Tt]([_-][A-Za-z0-9]+)*$ ]]; then
    echo "TEST_DATABASE_URL in .env names '${test_db_name}', which is not a test database." >&2
    echo "Give it a name with 'test' as a word, such as quackback_test_${slug}, or remove the line" >&2
    echo "and run this again to get one." >&2
    exit 1
  fi
else
  # No doubled or trailing "_": the test run refuses such a name.
  test_db_suffix="$(printf '%s' "${db_name#quackback_}" | sed -E 's/_+/_/g; s/^_+|_+$//g')"
  test_db_name="quackback_test_${test_db_suffix:-$slug}"
  test_database_url="postgresql://postgres:password@localhost:5432/${test_db_name}"
  # Every form of the line is replaced, so one is left for the test run to read.
  sed -E "/${TEST_DATABASE_URL_LINE}/d" .env >.env.next
  printf 'TEST_DATABASE_URL=%s\n' "$test_database_url" >>.env.next
  mv .env.next .env
fi

# Even the generated name can clash with a custom name in the main checkout.
is_main_database() {
  [ -n "$1" ] && { [ "$1" = "$main_local_db" ] || [ "$1" = "$main_local_test_db" ]; }
}
local_test_db="$(local_database_name "$test_database_url")"
if is_main_database "$db_name" || is_main_database "$local_test_db" || [ "$db_name" = "$local_test_db" ]; then
  echo "Database name collision. Choose a distinct worktree name or set dedicated URLs in .env." >&2
  exit 1
fi

echo "Worktree config: PORT=$port  DATABASE_URL=.../${db_name}  TEST_DATABASE_URL=.../${test_db_name}"
echo ""

# ---------------------------------------------------------------------------
# 4. Shared dev infra (Postgres, MinIO, Mailpit)
# ---------------------------------------------------------------------------
echo "Ensuring shared dev infra is up..."
docker compose up -d postgres minio minio-init mailpit
echo ""

echo "Waiting for Postgres..."
until docker exec quackback-db pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done

# ---------------------------------------------------------------------------
# 5. This worktree's own database
# ---------------------------------------------------------------------------
exists="$(docker exec quackback-db psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${db_name}'")"
if [ "$exists" != "1" ]; then
  echo "Creating database ${db_name}..."
  docker exec quackback-db createdb -U postgres "$db_name"
fi

echo "Running migrations..."
DATABASE_URL="postgresql://postgres:password@localhost:5432/${db_name}" bun run --cwd packages/db db:migrate

# Only a database on the shared dev server is created here. One kept from
# this worktree's .env that lives elsewhere is migrated where it is.
if [ "$test_database_url" = "postgresql://postgres:password@localhost:5432/${test_db_name}" ]; then
  test_exists="$(docker exec quackback-db psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${test_db_name}'")"
  if [ "$test_exists" != "1" ]; then
    echo "Creating test database ${test_db_name}..."
    docker exec quackback-db createdb -U postgres "$test_db_name"
  fi
fi
echo "Running migrations on the test database..."
DATABASE_URL="$test_database_url" bun run --cwd packages/db db:migrate
echo ""

# ---------------------------------------------------------------------------
# 6. routeTree.gen.ts — generated by the TanStack Router Vite plugin; there's
#    no standalone CLI for it, so boot the dev server just long enough for
#    it to write the file, then stop it.
# ---------------------------------------------------------------------------
if [ ! -f apps/web/src/routeTree.gen.ts ]; then
  echo "Generating routeTree.gen.ts (booting dev server briefly)..."
  vite_log="$(mktemp)"
  vite_pidfile="$(mktemp)"
  (
    cd apps/web
    setsid bash -c 'exec bun --env-file=../../.env vite dev' >"$vite_log" 2>&1 &
    echo $! >"$vite_pidfile"
  )

  generated=""
  for _ in $(seq 1 90); do
    if [ -f apps/web/src/routeTree.gen.ts ]; then
      generated=1
      break
    fi
    sleep 1
  done
  sleep 1 # let the write settle

  vite_pid="$(cat "$vite_pidfile")"
  kill -TERM "-$vite_pid" 2>/dev/null || true
  sleep 1
  kill -KILL "-$vite_pid" 2>/dev/null || true
  rm -f "$vite_pidfile"

  if [ -z "$generated" ]; then
    echo "routeTree.gen.ts was not generated within 90s — check $vite_log" >&2
    exit 1
  fi
  rm -f "$vite_log"
fi

echo "Bootstrap complete!"
echo ""
echo "Next steps:"
echo "  bun run dev              # dev server at http://localhost:${port}"
echo "  bun run db:seed          # optional demo data"
echo "  bun run test             # tests (use this worktree's ${test_db_name} database)"
