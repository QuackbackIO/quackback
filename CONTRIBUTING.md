# Contributing to Quackback

Thank you for your interest in contributing to Quackback! This guide will help you get started.

## Quick Start

```bash
# Clone the repository
git clone https://github.com/quackbackio/quackback.git
cd quackback

# Run setup (installs dependencies, starts Docker, runs migrations, and
# creates the test database that `bun run test` uses). Main checkout only:
# in a linked git worktree use `bun run worktree:bootstrap`, see below.
bun run setup

# Start development server
bun run dev
```

Open http://localhost:3000 to see the app.

## Working in a Git Worktree

Quackback supports developing multiple branches at once with `git worktree`:

```bash
git worktree add ../quackback-my-feature -b my-feature
cd ../quackback-my-feature
bun run worktree:bootstrap
```

The bootstrap script:

- Installs dependencies with a real `bun install`, not a symlink to the main checkout's `node_modules` (a symlink would silently resolve `packages/*` back to the main checkout, so edits to a package there never show up in the worktree)
- Builds the widget bundle and generates `apps/web/src/routeTree.gen.ts`, both gitignored artifacts the app needs before it can run
- Creates a `.env` for the worktree from the main checkout's `.env`, then assigns it a free port, its own Postgres database (`quackback_<worktree-directory-name>`), its own test database (`quackback_test_<worktree-directory-name>`), and its own Redis DB index, so it can run alongside other worktrees without touching their dev data
- Runs migrations against both new databases

Every worktree shares the same Postgres/MinIO/Mailpit containers (started by `bun run setup`); only the database name differs per worktree. Re-run the script any time, for example after pulling new migrations. It reuses the existing `.env` values and is safe to run repeatedly.

Removing a worktree does not drop its databases. Clean them up manually if you want to reclaim them:

```bash
docker exec quackback-db dropdb --if-exists quackback_my_feature
docker exec quackback-db dropdb --if-exists quackback_test_my_feature
```

## Project Structure

```
quackback/
├── apps/web/              # TanStack Start application
│   ├── src/
│   │   ├── routes/        # File-based routing (TanStack Router)
│   │   ├── components/    # UI and feature components
│   │   └── lib/           # Business logic, auth config, services
│   └── e2e/               # Playwright E2E tests
├── packages/
│   ├── db/                # Database (Drizzle schema, migrations)
│   ├── ids/               # TypeID system (branded UUIDs)
│   └── email/             # Email service (Amazon SES + React Email)
├── packages/widget/       # Embeddable widget package
└── docker-compose.yml     # Local PostgreSQL, Silo (S3), and Mailpit
```

## Architecture

Quackback uses **TanStack Start** with **TanStack Router** for file-based routing and server functions.

### Server Functions (`apps/web/src/lib/server/functions/`)

Type-safe RPC endpoints using `createServerFn`:

```typescript
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const createPostFn = createServerFn({ method: 'POST' })
  .validator(z.object({ title: z.string().min(1) }))
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    return createPost(data, auth.member)
  })
```

### Service Layer (`apps/web/src/lib/server/domains/{feature}/`)

Business logic with typed error handling:

```typescript
import { ValidationError } from '@/lib/shared/errors'

export async function createPost(input: CreatePostInput, author: Author) {
  if (!input.title?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  }
  // Business logic...
}
```

### Database Access

Server code imports from `@/lib/server/db`; client-safe types import from `@/lib/shared/db-types`. Do not import `@quackback/db` directly from application code.

```typescript
import { db, posts, eq } from '@/lib/server/db'

const post = await db.query.posts.findFirst({
  where: eq(posts.id, postId),
})
```

### Architecture

- Single workspace, `DATABASE_URL` singleton

## Development Guidelines

### Code Style

- **Files**: kebab-case (`user-profile.tsx`)
- **Components**: PascalCase (`UserProfile`)
- **Functions**: camelCase (`getUserProfile`)
- **Database tables**: snake_case (`post_tags`)

### Testing

```bash
# Run all tests
bun run test

# Run specific test file
bun run test path/to/test.ts --run

# Run E2E tests (Playwright starts the dev server with E2E_HARNESS=1; if you
# start it yourself, set that flag so the test-only pages are served)
bun run test:e2e
```

#### The test database

Tests that need Postgres run against exactly one database: the one `TEST_DATABASE_URL` names. In the main checkout, `bun run setup` creates `quackback_test`, migrates it, and writes this line to `.env`. In a linked git worktree, run `bun run worktree:bootstrap` instead: it gives the worktree a test database of its own and keeps a `TEST_DATABASE_URL` the worktree's `.env` already has. Do not run `bun run setup` in a worktree. It would start from the example `.env` and migrate the development database, so it stops there with a pointer to the bootstrap. The test run reads that one line from `.env` (and nothing else in the file) when the variable is not already in your shell:

```bash
TEST_DATABASE_URL=postgresql://postgres:password@localhost:5432/quackback_test
```

The rules:

- **Nothing else is ever used.** There is no default and no fallback. `DATABASE_URL` (your development database) never stands in, even when `TEST_DATABASE_URL` is missing or broken.
- **The name must say it is a test database.** The database name has to contain the word `test` between `_` or `-` (`quackback_test`, `quackback_test_my_feature`). Anything else is refused before a connection is opened.
- **Not set, in the shell or in `.env`:** tests that need no database still run. Every test that needs one fails with these instructions. Nothing skips.
- **Set, but empty, malformed, unreachable, never migrated, or behind your checkout's migrations:** the run stops before the first test and says which database (password masked) and what to do.

After pulling or adding migrations, migrate the test database:

```bash
DATABASE_URL="$TEST_DATABASE_URL" bun run db:migrate
```

To use another database for one run, export the variable first. Do it as its own statement: `export DATABASE_URL=... TEST_DATABASE_URL=$DATABASE_URL` on one line leaves `TEST_DATABASE_URL` empty, because the shell expands `$DATABASE_URL` before it assigns it.

```bash
export TEST_DATABASE_URL=postgresql://postgres:password@localhost:5433/quackback_test
echo "$TEST_DATABASE_URL"
bun run test path/to/test.ts --run
```

Tests that create scratch databases of their own (the migration and upgrade suites) create them on the same server as `TEST_DATABASE_URL`. Set `DRIFT_CHECK_DATABASE_URL` to put them on another server.

## Contributor License Agreement

We require all contributors to sign our [Contributor License Agreement (CLA)](CLA.md) before we can accept contributions.

**Why a CLA?**

The CLA allows Quackback to:

- Offer the software under dual licenses (AGPL-3.0 for open source, commercial for enterprise)
- Defend the project against legal issues
- Ensure clean IP ownership for all contributions

**How it works:**

1. Submit your pull request
2. A CLA assistant bot will check if you've signed the CLA
3. If not, the bot will prompt you to sign by commenting on the PR
4. Once signed, your signature applies to all future contributions

The CLA is based on the Apache Individual Contributor License Agreement and grants Quackback the right to use your contributions under any license terms.

## Pull Request Process

1. Fork the repository
2. Create a feature branch from `main`
3. Make your changes
4. Ensure all tests pass
5. Submit a pull request
6. Sign the CLA when prompted by the bot

### PR Guidelines

- Keep PRs focused and reasonably sized
- Include tests for new functionality
- Update documentation if needed
- Follow the existing code style

## Reporting Issues

Please use GitHub Issues for:

- Bug reports
- Feature requests
- Questions

When reporting bugs, include:

- Steps to reproduce
- Expected vs actual behavior
- Environment details (OS, browser, etc.)

## License

Quackback core is licensed under AGPL-3.0. See [LICENSE](LICENSE) for details.
