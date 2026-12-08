/**
 * Guard: every write to a person's details re-evaluates their dynamic
 * segments, or says why it need not.
 *
 * A write is a Drizzle `.update(user)` / `.insert(user)` (or `userTable`), raw
 * SQL `UPDATE "user"` / `INSERT INTO "user"`, or a principal update that sets
 * `companyId` (company predicates read the link). Each file holding one is in
 * the ledger below with its count of writes: a file that re-evaluates must
 * call `reevaluateSegmentsForPerson`, an exempt one carries its reason. A new
 * write, in a new file or an old one, changes a count and fails here until
 * someone decides which it is.
 *
 * Better Auth's own user writes (email verification, a changed email, a
 * renamed account) never appear in this tree; `databaseHooks.user` in
 * `auth/index.ts` covers them, and the last test pins that wiring.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walkSourceFiles } from '@/lib/server/policy/source-files'

// apps/web/src, from this file's directory.
const SRC = join(__dirname, '../../../../..')

const WRITE =
  /\.(?:update|insert)\(\s*(?:user|userTable)\s*\)|\b(?:UPDATE|INSERT\s+INTO)\s+"user"(?![\w"])|\.update\(\s*principal(?:Table)?\s*\)\s*\.set\(\{[^}]*\bcompanyId\b/g
const REEVALUATES = /\breevaluateSegmentsFor(?:Person|Newcomer)\(/

type Entry = { writes: number } & ({ reevaluates: true } | { reevaluates: false; reason: string })

const LEDGER: Record<string, Entry> = {
  // Re-evaluate after the write.
  'lib/server/auth/apply-claim-attributes.ts': { writes: 1, reevaluates: true },
  'lib/server/auth/enforcing-provider-email.ts': { writes: 1, reevaluates: true },
  // SSO profile name refresh; geo-IP country at sign-in.
  'lib/server/auth/hooks.ts': { writes: 2, reevaluates: true },
  // onPasswordReset marks the email verified.
  'lib/server/auth/index.ts': { writes: 1, reevaluates: true },
  'lib/server/auth/merge-anonymous.ts': { writes: 1, reevaluates: true },
  // attachPrincipal / detachPrincipal.
  'lib/server/domains/companies/company.service.ts': { writes: 2, reevaluates: true },
  'lib/server/domains/users/user.create.ts': { writes: 1, reevaluates: true },
  // The one update write identify, updatePortalUser and the widget identify
  // route share; identify create.
  'lib/server/domains/users/user.identify.ts': { writes: 2, reevaluates: true },
  // Email cleared, email changed, name changed.
  'lib/server/domains/users/user.update.ts': { writes: 3, reevaluates: true },
  // The name write re-evaluates; the other two write only the avatar key.
  'lib/server/functions/user.ts': { writes: 3, reevaluates: true },
  'lib/server/integrations/user-sync-handler.ts': { writes: 1, reevaluates: true },
  // The name write re-evaluates; the other writes only the avatar key.
  'routes/api/user/profile.ts': { writes: 2, reevaluates: true },
  // Create re-evaluates, as does the update it sends through the shared write
  // in user.identify.ts; the other releases a husk with no principal.
  'routes/api/widget/identify.ts': { writes: 2, reevaluates: true },

  // Exempt.
  'lib/server/auth/locale-capture.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'writes detected_locale, which no rule reads (the locale rule reads user.locale)',
  },
  'lib/server/domains/import/user-resolver.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'bulk import; imported people join on the next scheduled or manual evaluation',
  },
  'lib/server/domains/onboarding/setup-workspace.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'the workspace owner, a teammate, never in a segment audience',
  },
  'lib/server/domains/users/user.service.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'removing a person deletes their principal and its memberships with it',
  },
  'lib/server/functions/admin-reset-two-factor.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'two-factor state, which no rule reads',
  },
  'lib/server/functions/invitations.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'names a person joining the team, outside every segment audience',
  },
  'lib/server/functions/onboarding.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'the onboarding admin, a teammate',
  },
  'lib/server/functions/person-language.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'preferred_language, which no rule reads',
  },
  'lib/server/functions/teammate-preferences.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'teammate preferences',
  },
  'lib/server/mcp/evals/ask-golden-fixtures.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'eval fixtures, never run in a workspace',
  },
  'lib/server/onboarding-progress.ts': {
    writes: 1,
    reevaluates: false,
    reason: "the onboarding markers key in a teammate's metadata",
  },
  'lib/server/test-customer.ts': {
    writes: 1,
    reevaluates: false,
    reason: 'test customers are outside every segment audience',
  },
}

function writesIn(text: string): number {
  return [...text.matchAll(WRITE)].length
}

function scan(): Record<string, number> {
  const found: Record<string, number> = {}
  for (const file of walkSourceFiles(SRC)) {
    const count = writesIn(readFileSync(file, 'utf8'))
    if (count > 0) found[relative(SRC, file)] = count
  }
  return found
}

describe('person-detail writers re-evaluate dynamic segments', () => {
  it('recognises the write shapes, and only those', () => {
    expect(writesIn('await db.update(user).set({ name })')).toBe(1)
    expect(writesIn('await tx.insert(userTable).values(row)')).toBe(1)
    expect(writesIn('sql`UPDATE "user" SET name = ${n}`')).toBe(1)
    expect(writesIn('sql`INSERT INTO "user" (id) VALUES (${id})`')).toBe(1)
    expect(writesIn('db.update(principal).set({ companyId: null })')).toBe(1)
    // Other tables, and principal writes that leave the company link alone.
    expect(writesIn('db.update(userSegments).set({})')).toBe(0)
    expect(writesIn('sql`UPDATE "user_segments" SET x = 1`')).toBe(0)
    expect(writesIn('db.update(principal).set({ displayName })')).toBe(0)
  })

  it('every write is in the ledger with its count', () => {
    const expected = Object.fromEntries(
      Object.entries(LEDGER).map(([file, entry]) => [file, entry.writes])
    )
    expect(scan()).toEqual(expected)
  })

  it.each(Object.entries(LEDGER).filter(([, entry]) => entry.reevaluates))(
    '%s re-evaluates',
    (file) => {
      expect(REEVALUATES.test(readFileSync(join(SRC, file), 'utf8'))).toBe(true)
    }
  )

  it("re-evaluates after Better Auth's own user writes", () => {
    const auth = readFileSync(join(SRC, 'lib/server/auth/index.ts'), 'utf8')
    const hooks = auth.slice(
      auth.indexOf('databaseHooks: {'),
      auth.indexOf('session: {', auth.indexOf('databaseHooks: {'))
    )
    // A new person, and an updated one.
    expect(hooks).toMatch(/create:\s*\{[\s\S]*reevaluateSegmentsForNewcomer\([\s\S]*'signup'/)
    expect(hooks).toMatch(
      /update:\s*\{[\s\S]*after:[\s\S]*reevaluateSegmentsForPerson\([\s\S]*'auth_update'/
    )
  })
})
