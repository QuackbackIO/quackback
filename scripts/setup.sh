#!/bin/bash
set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo ""
echo "  Quackback Development Setup"
echo "  ============================"
echo ""

# Check for required tools
check_command() {
  if ! command -v "$1" &> /dev/null; then
    echo -e "${RED}Error: $1 is not installed${NC}"
    echo "Please install $1 and try again"
    exit 1
  fi
}

# This script sets up the main checkout. In a linked git worktree it would
# start from the example .env and migrate the development database with the
# worktree's migrations, so it stops and points at the worktree bootstrap.
if [ "$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)" != \
  "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ]; then
  echo -e "${RED}This checkout is a linked git worktree.${NC}"
  echo "bun run setup is for the main checkout: here it would migrate the"
  echo "development database. Run this instead, which gives the worktree its"
  echo "own databases:"
  echo -e "  ${YELLOW}bun run worktree:bootstrap${NC}"
  exit 1
fi

echo "Checking prerequisites..."
check_command bun
check_command docker
echo -e "${GREEN}Prerequisites OK${NC}"
echo ""

# Copy .env if it doesn't exist
if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    cp .env.example .env
    echo -e "${GREEN}Created .env from .env.example${NC}"
    echo -e "${YELLOW}Note: Review .env and update any required values${NC}"
  else
    echo -e "${RED}Error: .env.example not found${NC}"
    exit 1
  fi
else
  echo -e "${GREEN}.env already exists${NC}"
fi

# Generate SECRET_KEY if missing or empty
if ! grep -q '^SECRET_KEY=.' .env 2>/dev/null; then
  SECRET=$(openssl rand -hex 32)
  if grep -q '^SECRET_KEY=' .env 2>/dev/null; then
    if [[ "$OSTYPE" == "darwin"* ]]; then
      sed -i '' "s/^SECRET_KEY=.*/SECRET_KEY=$SECRET/" .env
    else
      sed -i "s/^SECRET_KEY=.*/SECRET_KEY=$SECRET/" .env
    fi
  else
    printf '\nSECRET_KEY=%s\n' "$SECRET" >> .env
  fi
  echo -e "${GREEN}Generated SECRET_KEY${NC}"
fi

echo ""

# Check if port 5432 is in use by another container
if docker ps --format '{{.Names}}' | grep -v quackback-db | xargs -I {} docker port {} 2>/dev/null | grep -q "5432"; then
  echo -e "${YELLOW}Port 5432 is in use by another container${NC}"
  echo "Stopping conflicting containers..."
  docker ps --format '{{.ID}} {{.Names}} {{.Ports}}' | grep "5432->" | grep -v quackback-db | awk '{print $1}' | xargs -r docker stop
  echo -e "${GREEN}Cleared port 5432${NC}"
fi

# Start PostgreSQL and MinIO (minio-init handles bucket creation automatically)
echo "Starting PostgreSQL and MinIO..."
docker compose up -d postgres minio minio-init

# Wait for PostgreSQL to be ready
echo "Waiting for PostgreSQL to be ready..."
until docker compose exec -T postgres pg_isready -U postgres > /dev/null 2>&1; do
  sleep 1
done
echo -e "${GREEN}PostgreSQL is ready${NC}"

# Wait for MinIO to be ready
echo "Waiting for MinIO to be ready..."
sleep 2
until curl -sf http://localhost:9000/minio/health/live > /dev/null 2>&1; do
  sleep 1
done
echo -e "${GREEN}MinIO is ready (bucket 'quackback' configured automatically)${NC}"

# Install dependencies
echo "Installing dependencies..."
bun install
echo -e "${GREEN}Dependencies installed${NC}"
echo ""

# Run database migrations
echo "Running database migrations..."
bun run db:migrate
echo -e "${GREEN}Database ready${NC}"
echo ""

# Test database. `bun run test` reads TEST_DATABASE_URL from .env and uses no
# other database, so an .env from before that line existed gets it added.
DEFAULT_TEST_DATABASE_URL="postgresql://postgres:password@localhost:5432/quackback_test"
# Any form the test run accepts: an optional "export", spaces around "=".
TEST_DATABASE_URL_LINE='^[[:space:]]*(export[[:space:]]+)?TEST_DATABASE_URL[[:space:]]*='
# The value of the last such line, as the test run reads it: without quotes
# and without a trailing comment.
read_test_database_url() {
  sed -n -E "s/${TEST_DATABASE_URL_LINE}[[:space:]]*(.*)\$/\\2/p" .env | tail -n 1 |
    sed -E -e 's/[[:space:]]+$//' \
      -e 's/^"([^"]*)"([[:space:]]+#.*)?$/\1/' \
      -e "s/^'([^']*)'([[:space:]]+#.*)?\$/\\1/" \
      -e 's/[[:space:]]+#.*$//'
}
if [ -z "$(read_test_database_url)" ]; then
  if grep -q -E "$TEST_DATABASE_URL_LINE" .env 2>/dev/null; then
    # An empty line is there, in whatever form: fill it in place. Appending
    # would leave two lines for the next reader to choose between.
    if [[ "$OSTYPE" == "darwin"* ]]; then
      sed -i '' -E "s|${TEST_DATABASE_URL_LINE}.*|TEST_DATABASE_URL=$DEFAULT_TEST_DATABASE_URL|" .env
    else
      sed -i -E "s|${TEST_DATABASE_URL_LINE}.*|TEST_DATABASE_URL=$DEFAULT_TEST_DATABASE_URL|" .env
    fi
  else
    printf '\nTEST_DATABASE_URL=%s\n' "$DEFAULT_TEST_DATABASE_URL" >> .env
  fi
  echo -e "${GREEN}Added TEST_DATABASE_URL to .env${NC}"
fi
TEST_DATABASE_URL_VALUE="$(read_test_database_url)"
echo "Preparing the test database..."
if [ "$TEST_DATABASE_URL_VALUE" = "$DEFAULT_TEST_DATABASE_URL" ]; then
  if ! docker compose exec -T postgres psql -U postgres -tAc \
    "SELECT 1 FROM pg_database WHERE datname = 'quackback_test'" | grep -q 1; then
    docker compose exec -T postgres createdb -U postgres quackback_test
  fi
fi
DATABASE_URL="$TEST_DATABASE_URL_VALUE" bun run db:migrate
echo -e "${GREEN}Test database ready${NC}"
echo ""

# Done
echo -e "${GREEN}Setup complete!${NC}"
echo ""
echo "Next steps:"
echo -e "  1. Run the development server:"
echo -e "     ${YELLOW}bun run dev${NC}"
echo ""
echo -e "  2. Open the app in your browser:"
echo -e "     ${YELLOW}http://localhost:3000${NC}"
echo ""
echo -e "  3. (Optional) Seed demo data:"
echo -e "     ${YELLOW}bun run db:seed${NC}"
echo ""
echo -e "  4. Run the tests (they use TEST_DATABASE_URL from .env):"
echo -e "     ${YELLOW}bun run test${NC}"
echo ""
