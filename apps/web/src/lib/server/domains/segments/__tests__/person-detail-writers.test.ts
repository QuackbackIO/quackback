/**
 * Guard: every write to a person's details re-evaluates their dynamic
 * segments, or says why it need not.
 *
 * A write is a Drizzle `.update()` / `.insert()` of the user table or the
 * principal table (under any of the names the tree imports them by), raw SQL
 * `UPDATE` / `INSERT INTO` on either, or any write or delete of the account
 * table, whose earliest row is a person's sign-up source. Rules read the user row, and on the
 * principal its role, type and company link; whether the principal exists at
 * all decides if the person is in any segment's audience.
 *
 * Each file holding a write is in the ledger below with three counts:
 * `writes` it holds, `covered` of those a re-evaluation call in the file
 * follows, and `calls` it makes. Every write left over carries its reason in
 * `uncovered`. A new write changes `writes` and fails here until someone
 * either covers it or says why not; a removed call changes `calls`.
 *
 * Better Auth's own writes (email verification, a changed email, a renamed
 * account, a linked or unlinked provider) never appear in this tree;
 * `databaseHooks` in `auth/index.ts` covers them, and the last tests pin that
 * wiring.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walkSourceFiles } from '@/lib/server/policy/source-files'

// apps/web/src, from this file's directory.
const SRC = join(__dirname, '../../../../..')

const WRITE =
  /\.(?:update|insert)\(\s*(?:schema\.)?(?:user|userTable|principal|principalTable)\s*\)|\b(?:UPDATE|INSERT\s+INTO)\s+"?(?:user|principal)"?(?![\w"])|\.(?:update|insert|delete)\(\s*(?:schema\.)?(?:account|accountTable)\s*\)|\b(?:UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+"?account"?(?![\w"])/g
const CALL = /\breevaluateSegmentsFor(?:Person|Newcomer|Everyone|Audience)\(/g

interface Entry {
  /** Writes to the user or principal table in the file. */
  writes: number
  /** How many of them a re-evaluation call in the file follows. */
  covered: number
  /** Re-evaluation calls in the file. */
  calls: number
  /** One reason per write that needs no re-evaluation. */
  uncovered?: string[]
}

const AVATAR = 'writes only the avatar key'
const CONTACT_EMAIL = "the principal's contact address, which no rule reads"

const LEDGER: Record<string, Entry> = {
  // Re-evaluate after the write.
  'lib/server/auth/apply-claim-attributes.ts': { writes: 1, covered: 1, calls: 1 },
  'lib/server/auth/enforcing-provider-email.ts': { writes: 1, covered: 1, calls: 1 },
  // SSO profile name refresh; geo-IP country at sign-in.
  'lib/server/auth/hooks.ts': {
    writes: 3,
    covered: 2,
    calls: 2,
    uncovered: ['the accounts of a blocked sign-up, removed with its user and principal'],
  },
  // onPasswordReset marks the email verified. The other calls are the
  // database hooks: an updated user, a linked account, an unlinked one.
  'lib/server/auth/index.ts': { writes: 1, covered: 1, calls: 4 },
  // The type change and the accounts moved to the kept user: one call.
  'lib/server/auth/merge-anonymous.ts': { writes: 2, covered: 2, calls: 1 },
  // attachPrincipal / detachPrincipal; deleteCompany detaches by foreign key.
  'lib/server/domains/companies/company.service.ts': { writes: 2, covered: 2, calls: 3 },
  // A principal made for an existing user, and a role moved on or off the team.
  'lib/server/domains/principals/principal.factory.ts': {
    writes: 6,
    covered: 2,
    calls: 2,
    uncovered: [
      'createPrincipal: callers that make a customer re-evaluate (user.create, user.identify); the rest make visitors, teammates or service principals',
      'createPrincipals: bulk import; imported people join on the next scheduled or manual evaluation',
      'clears the block flag, which no rule reads',
      'updatePrincipalFields: the one caller that changes type re-evaluates (merge-anonymous); the rest write display fields',
    ],
  },
  'lib/server/domains/users/user.create.ts': { writes: 1, covered: 1, calls: 1 },
  // The one update write identify, updatePortalUser and the widget identify
  // route share; identify create and its principal insert.
  'lib/server/domains/users/user.identify.ts': { writes: 3, covered: 3, calls: 3 },
  // Email cleared, email changed, name changed: one call after all three.
  'lib/server/domains/users/user.update.ts': {
    writes: 4,
    covered: 3,
    calls: 1,
    uncovered: [CONTACT_EMAIL],
  },
  'lib/server/domains/principals/own-profile.ts': { writes: 1, covered: 1, calls: 1 },
  'lib/server/domains/principals/own-avatar.ts': exempt(AVATAR),
  'lib/server/integrations/user-sync-handler.ts': { writes: 1, covered: 1, calls: 1 },
  'routes/api/user/profile.ts': { writes: 2, covered: 1, calls: 1, uncovered: [AVATAR] },
  // The call follows the update it sends through the shared write in
  // user.identify.ts. A person it creates is re-evaluated where their
  // principal is made (principal.factory.ts).
  'routes/api/widget/identify.ts': {
    writes: 2,
    covered: 1,
    calls: 1,
    uncovered: ['releases a husk with no principal'],
  },

  // Exempt.
  'lib/server/auth/clear-unproven-access.ts': exempt(
    'both callers re-evaluate the sign-up source: writeUserUpdates reports it to its callers, onPasswordReset names it'
  ),
  'lib/server/auth/locale-capture.ts': exempt(
    'writes detected_locale, which no rule reads (the locale rule reads user.locale)'
  ),
  'lib/server/domains/assistant/assistant.principal.ts': exempt(
    "the assistant's own service principal"
  ),
  'lib/server/domains/assistant/native-passages.backfill.ts': exempt(
    'a fixture principal with no user row, in no audience'
  ),
  'lib/server/domains/conversation/conversation.github-inbound-store.ts':
    exempt("a principal's avatar"),
  'lib/server/domains/conversation/conversation.service.ts': exempt(CONTACT_EMAIL, CONTACT_EMAIL),
  'lib/server/domains/conversation/conversation-preview-mentions.backfill.ts': exempt(
    'a fixture principal with no user row, in no audience'
  ),
  'lib/server/domains/help-center/help-center-search-vector.backfill.ts': exempt(
    'a fixture principal with no user row, in no audience'
  ),
  'lib/server/domains/import/user-resolver.ts': exempt(
    'bulk import; imported people join on the next scheduled or manual evaluation'
  ),
  'lib/server/domains/onboarding/setup-workspace.ts': exempt(
    'the workspace owner, a teammate, never in a segment audience'
  ),
  'lib/server/domains/principals/blocking.ts': exempt(
    'sets the block flag, which no rule reads',
    'clears the block flag, which no rule reads'
  ),
  'lib/server/domains/principals/principal-reattribute.ts': exempt(
    'the deleted-user placeholder, which has no user row and so is in no audience'
  ),
  'lib/server/domains/settings/settings.assistant.ts': exempt(
    "the assistant's own service principal"
  ),
  'lib/server/domains/tickets/pair-attributes.backfill.ts': exempt(
    'fixture principals with no user row, in no audience'
  ),
  'lib/server/domains/tickets/requester.service.ts': exempt(CONTACT_EMAIL),
  'lib/server/domains/tickets/ticket-first-response.backfill.ts': exempt(
    'fixture principals with no user row, in no audience'
  ),
  'lib/server/domains/users/user.service.ts': exempt(
    'removing a person deletes their principal and its memberships with it'
  ),
  'lib/server/functions/admin-reset-two-factor.ts': exempt('two-factor state, which no rule reads'),
  'lib/server/functions/invitations.ts': exempt(
    'names a person joining the team, outside every segment audience'
  ),
  'lib/server/functions/onboarding.ts': exempt('the onboarding admin, a teammate'),
  'lib/server/functions/person-language.ts': exempt('preferred_language, which no rule reads'),
  'lib/server/functions/teammate-preferences.ts': exempt('teammate preferences'),
  'lib/server/mcp/evals/ask-golden-fixtures.ts': exempt(
    'eval fixtures, never run in a workspace',
    'eval fixtures, never run in a workspace'
  ),
  'lib/server/onboarding-progress.ts': exempt(
    "the onboarding markers key in a teammate's metadata"
  ),
  'lib/server/realtime/presence.ts': exempt("a teammate's chat availability"),
  'lib/server/test-customer.ts': exempt('test customers are outside every segment audience'),
}

/** A file none of whose writes needs a re-evaluation: one reason per write. */
function exempt(...reasons: string[]): Entry {
  return { writes: reasons.length, covered: 0, calls: 0, uncovered: reasons }
}

function writesIn(text: string): number {
  return [...text.matchAll(WRITE)].length
}

function callsIn(text: string): number {
  return [...text.matchAll(CALL)].length
}

function scan(): Record<string, { writes: number; calls: number }> {
  const found: Record<string, { writes: number; calls: number }> = {}
  for (const file of walkSourceFiles(SRC)) {
    const text = readFileSync(file, 'utf8')
    const writes = writesIn(text)
    if (writes > 0) found[relative(SRC, file)] = { writes, calls: callsIn(text) }
  }
  return found
}

/** The text of `auth/index.ts` from `start` up to the next occurrence of `end`. */
function authSource(start: string, end: string): string {
  const auth = readFileSync(join(SRC, 'lib/server/auth/index.ts'), 'utf8')
  const from = auth.indexOf(start)
  expect(from).toBeGreaterThan(-1)
  return auth.slice(from, auth.indexOf(end, from + start.length))
}

describe('person-detail writers re-evaluate dynamic segments', () => {
  it('recognises the write shapes, and only those', () => {
    expect(writesIn('await db.update(user).set({ name })')).toBe(1)
    expect(writesIn('await tx.insert(userTable).values(row)')).toBe(1)
    expect(writesIn('await db.update(schema.user).set({ name })')).toBe(1)
    expect(writesIn('sql`UPDATE "user" SET name = ${n}`')).toBe(1)
    expect(writesIn('sql`INSERT INTO "user" (id) VALUES (${id})`')).toBe(1)
    // Any principal write: a literal set, a variable one, an insert, raw SQL.
    expect(writesIn('db.update(principal).set({ companyId: null })')).toBe(1)
    expect(writesIn('db.update(principal).set(fields)')).toBe(1)
    expect(writesIn('exec.update(principalTable).set({ role })')).toBe(1)
    expect(writesIn('tx.insert(schema.principal).values(row)')).toBe(1)
    expect(writesIn('sql`UPDATE principal SET type = ${t}`')).toBe(1)
    expect(writesIn('sql`INSERT INTO "principal" (id) VALUES (${id})`')).toBe(1)
    // The account table, deletes included: a sign-up source rule reads a
    // person's earliest account.
    expect(writesIn('await tx.delete(account).where(eq(account.userId, id))')).toBe(1)
    expect(writesIn('await db.delete(accountTable).where(mine)')).toBe(1)
    expect(writesIn('tx.update(account).set({ userId })')).toBe(1)
    expect(writesIn('sql`DELETE FROM "account" WHERE user_id = ${id}`')).toBe(1)
    expect(writesIn('db.delete(user).where(mine)')).toBe(0)
    // Other tables.
    expect(writesIn('db.delete(accountLinks).where(mine)')).toBe(0)
    expect(writesIn('db.update(userSegments).set({})')).toBe(0)
    expect(writesIn('sql`UPDATE "user_segments" SET x = 1`')).toBe(0)
    expect(writesIn('db.update(principalRoleAssignments).set({})')).toBe(0)
    expect(writesIn('sql`UPDATE principal_notes SET x = 1`')).toBe(0)
  })

  it('recognises the calls', () => {
    expect(callsIn("await reevaluateSegmentsForPerson({ userId }, ['name'], 'x')")).toBe(1)
    expect(callsIn("await reevaluateSegmentsForNewcomer({ principalId }, 'x')")).toBe(1)
    expect(callsIn("await reevaluateSegmentsForEveryone(['company'], 'x')")).toBe(1)
    expect(callsIn("await reevaluateSegmentsForAudience(inserted, 'x')")).toBe(1)
    expect(callsIn('const { reevaluateSegmentsForPerson } = await import(m)')).toBe(0)
  })

  it('every write is in the ledger, with the calls its file makes', () => {
    const expected = Object.fromEntries(
      Object.entries(LEDGER).map(([file, { writes, calls }]) => [file, { writes, calls }])
    )
    expect(scan()).toEqual(expected)
  })

  it.each(Object.entries(LEDGER))('%s accounts for each of its writes', (_file, entry) => {
    const reasons = entry.uncovered ?? []
    expect(entry.covered + reasons.length).toBe(entry.writes)
    for (const reason of reasons) expect(reason.trim()).not.toBe('')
    // A covered write needs a call to cover it.
    if (entry.covered > 0) expect(entry.calls).toBeGreaterThan(0)
  })

  it('re-evaluates a new person where their principal is made', () => {
    // The sign-up hook makes the principal through the factory, which is the
    // one place that re-evaluates for a principal created for an existing user.
    const create = authSource('databaseHooks: {', 'update: {')
    expect(create).toMatch(/after:[\s\S]*ensurePrincipalForUser\(/)
    const factory = readFileSync(
      join(SRC, 'lib/server/domains/principals/principal.factory.ts'),
      'utf8'
    )
    const ensure = factory.slice(
      factory.indexOf('export async function ensurePrincipalForUser('),
      factory.indexOf('export async function createServicePrincipal(')
    )
    expect(ensure).toMatch(/reevaluateSegmentsForAudience\(inserted, 'principal_created'\)/)
  })

  it("re-evaluates after Better Auth's own user and account writes", () => {
    const hooks = authSource('databaseHooks: {', 'session: {')
    expect(hooks).toMatch(
      /update:\s*\{[\s\S]*after:[\s\S]*reevaluateSegmentsForPerson\([\s\S]*'auth_update'/
    )
    const account = hooks.slice(hooks.indexOf('account: {'))
    expect(account).toMatch(
      /create:\s*\{[\s\S]*after: async \(linked\)[\s\S]*reevaluateSegmentsForPerson\(\s*\{ userId: linked\.userId as UserId \},\s*\['signup_source'\],\s*'account_link'/
    )
    expect(account).toMatch(
      /delete:\s*\{[\s\S]*after: async \(unlinked\)[\s\S]*reevaluateSegmentsForPerson\(\s*\{ userId: unlinked\.userId as UserId \},\s*\['signup_source'\],\s*'account_unlink'/
    )
  })

  it('re-evaluates after a password reset verifies the email', () => {
    const reset = authSource('async onPasswordReset(', '\n      },')
    expect(reset).toMatch(/\.update\(userTable\)[\s\S]*emailVerified: true/)
    // It also removes the provider links, so the sign-up source is re-read.
    expect(reset).toMatch(/\.update\(userTable\)[\s\S]*clearUnprovenAccess\(/)
    expect(reset).toMatch(
      /reevaluateSegmentsForPerson\([\s\S]*\['email_verified', 'signup_source'\],\s*'password_reset'/
    )
  })
})
