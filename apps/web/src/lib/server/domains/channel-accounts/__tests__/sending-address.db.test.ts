/**
 * Adding, removing and testing a sending address, against a real database and
 * a fake provider.
 *
 * On a shared server an address has to be on a Verified domain (Settings >
 * Domains), and its sending domain is set up from there; it sends from the
 * default address until that is live. A single-workspace server takes any
 * address, which still brings its domain when it can set one up.
 */
import { reserveEmailFixture } from './email-fixture'
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import type { ChannelAccountId, TeamId, UserId } from '@quackback/ids'
import type { SesDomainIdentity, SesIdentityCreation } from '@quackback/email/ses-identity'
import type { RawEmailOptions } from '@quackback/email'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  isNull,
  and,
  teams,
  emailSendingDomains,
  channelAccounts,
  domains,
  ssoVerifiedDomain,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const createIdentity = vi.fn<(domain: string) => Promise<SesIdentityCreation>>()
/** What the provider reports for a domain before anything is created here. */
const existingIdentity = vi.fn<(domain: string) => SesDomainIdentity | null>()
vi.mock('@quackback/email/ses-identity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@quackback/email/ses-identity')>()),
  createSesDomainIdentity: (domain: string) => createIdentity(domain),
  getSesDomainIdentity: async (domain: string) => existingIdentity(domain) ?? identity(domain),
  putSesMailFromDomain: async () => {},
}))

/** Every send, as the provider would have been handed it. */
const sent = vi.fn<(options: RawEmailOptions) => void>()
vi.mock('@quackback/email', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@quackback/email')>()),
  sendRawEmail: async (options: RawEmailOptions) => {
    sent(options)
    return { sent: true }
  },
}))

/** Each user's own account address, looked up by the id it is asked for. */
const accountEmails = new Map<string, string>()
vi.mock('@/lib/server/email/recipient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/email/recipient')>()),
  resolveAccountRecipient: async (userId: string) => accountEmails.get(userId) ?? null,
}))

/**
 * A zone with nothing in it, so pre-flight finds every name free. The
 * nameserver lookup runs a test's hook first, for work that has to land
 * between an add looking for its domain and inserting one.
 */
const duringPreflight = vi.fn<() => Promise<void>>()
vi.mock('@/lib/server/dns/resolver', () => {
  const none = async () => {
    throw Object.assign(new Error('ENODATA'), { code: 'ENODATA' })
  }
  const resolver = {
    resolveTxt: none,
    resolveCname: none,
    resolveMx: none,
    resolve4: none,
    resolveNs: async () => {
      await duringPreflight()
      return none()
    },
  }
  return { systemResolver: resolver, interactiveResolver: resolver }
})

/**
 * The send guard, passed through, except for addresses a test says it refuses.
 * Records every address it is asked about.
 */
const guardAsked = vi.fn<(from: string | null) => void>()
const guardRefuses = new Set<string>()
vi.mock('../outbound-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../outbound-identity')>()
  return {
    ...actual,
    permittedSendingIdentity: async (from: string | null) => {
      guardAsked(from)
      if (from && guardRefuses.has(from)) return null
      return actual.permittedSendingIdentity(from)
    },
  }
})

const maxSendingDomains = vi.fn<() => number | null>(() => null)
vi.mock('@/lib/server/domains/settings/tier-limits.service', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/settings/tier-limits.service')>()
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  return {
    ...actual,
    getTierLimits: async () => ({ ...OSS_TIER_LIMITS, maxSendingDomains: maxSendingDomains() }),
  }
})

import {
  addSendingAddress as addOrRefuse,
  removeSendingAddress,
  sendTestEmail,
  addressModeFor,
} from '../sending-address'
import { sendingIdentityContext } from '../outbound-identity'
import { refreshSendingDomain } from '../sending-identity'
import { deleteSendingDomain, SendingDomainInUseError } from '../channel-account.service'

/** Add an address the server accepts; a refusal fails the test. */
async function addSendingAddress(input: Parameters<typeof addOrRefuse>[0]) {
  const result = await addOrRefuse(input)
  if (!result.ok) throw new Error(`refused: ${result.message}`)
  return result.account
}

const identity = (domain: string): SesDomainIdentity => ({
  domain,
  dkimTokens: ['aaa', 'bbb', 'ccc'],
  signingHostedZone: null,
  dkimStatus: 'PENDING',
  verifiedForSending: false,
  mailFrom: { domain: `qb-bounce.${domain}`, status: 'PENDING' },
})

const SES_ENV = {
  EMAIL_SES_ACCESS_KEY_ID: 'AKIASEND',
  EMAIL_SES_SECRET_ACCESS_KEY: 'send-secret',
  EMAIL_SES_REGION: 'eu-west-2',
  EMAIL_SES_IDENTITY_ACCESS_KEY_ID: 'AKIAIDENT',
  EMAIL_SES_IDENTITY_SECRET_ACCESS_KEY: 'ident-secret',
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: emailSendingDomains.id }).from(emailSendingDomains).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedTeam(): Promise<TeamId> {
  const [team] = await testDb
    .insert(teams)
    .values({ name: `Team-${suffix()}` })
    .returning()
  return team.id
}

async function seedDomain(teamId: TeamId, domain: string, status: 'pending' | 'verified') {
  const [row] = await testDb
    .insert(emailSendingDomains)
    .values({ owningTeamId: teamId, domain, status })
    .returning()
  return row
}

/** A domain on Settings > Domains whose own record was found: a Verified domain. */
async function ownDomain(name: string, status: 'pending' | 'verified' = 'verified') {
  const [row] = await testDb
    .insert(domains)
    .values({
      name,
      ownershipToken: `token-${suffix()}`,
      status,
      verifiedAt: status === 'verified' ? new Date() : null,
    })
    .returning()
  return row
}

async function domainsOf(teamId: TeamId) {
  return testDb
    .select()
    .from(emailSendingDomains)
    .where(eq(emailSendingDomains.owningTeamId, teamId))
}

async function liveAddresses(teamId: TeamId) {
  return testDb
    .select()
    .from(channelAccounts)
    .where(and(eq(channelAccounts.owningTeamId, teamId), isNull(channelAccounts.deletedAt)))
}

describe.skipIf(!fixture.available)('sending addresses (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    await reserveEmailFixture()
    for (const [k, v] of Object.entries(SES_ENV)) vi.stubEnv(k, v)
    vi.stubEnv('EMAIL_SMTP_HOST', '')
    vi.stubEnv('EMAIL_RESEND_API_KEY', '')
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('EMAIL_FROM', 'Quackback <notifications@mail.platform.test>')
    vi.stubEnv('EMAIL_INBOUND_DOMAIN', 'mail.platform.test')
    // Many workspaces share the provider account, so the guard is strict.
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    createIdentity
      .mockReset()
      .mockImplementation(async (domain) => ({ identity: identity(domain), preexisting: false }))
    maxSendingDomains.mockReset().mockReturnValue(null)
    existingIdentity.mockReset().mockReturnValue(null)
    duringPreflight.mockReset().mockResolvedValue()
    sent.mockReset()
    accountEmails.clear()
    guardAsked.mockReset()
    guardRefuses.clear()
  })
  afterEach(async () => {
    vi.unstubAllEnvs()
    await fixture.rollback()
  })
  afterAll(fixture.close)

  describe('addSendingAddress', () => {
    it('sets up the sending domain of an address on a Verified domain and links the address to it', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'Help@Acme.com',
      })

      const [domain] = await domainsOf(teamId)
      expect(domain).toMatchObject({ domain: 'acme.com', status: 'pending' })
      expect(createIdentity).toHaveBeenCalledWith('acme.com')
      expect(account).toMatchObject({ address: 'help@acme.com', sendingDomainId: domain.id })
    })

    it('reuses the domain already being set up for a second address on it', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const first = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      createIdentity.mockClear()
      const second = await addSendingAddress({
        owningTeamId: teamId,
        address: 'news@acme.com',
      })

      expect(createIdentity).not.toHaveBeenCalled()
      expect(await domainsOf(teamId)).toHaveLength(1)
      expect(second.sendingDomainId).toBe(first.sendingDomainId)
    })

    it('links an address on a verified domain without setting anything up', async () => {
      const teamId = await seedTeam()
      const verified = await seedDomain(teamId, 'acme.com', 'verified')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(createIdentity).not.toHaveBeenCalled()
      expect(account.sendingDomainId).toBe(verified.id)
    })

    it('refuses past the plan cap and keeps no address', async () => {
      const teamId = await seedTeam()
      await ownDomain('a.example')
      await ownDomain('b.example')
      maxSendingDomains.mockReturnValue(1)
      await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@a.example',
      })

      await expect(
        addSendingAddress({ owningTeamId: teamId, address: 'help@b.example' })
      ).rejects.toThrow(/sending domains/i)
      expect((await liveAddresses(teamId)).map((a) => a.address)).toEqual(['help@a.example'])
    })

    it('refuses with the one line on a server that cannot set up domains', async () => {
      vi.stubEnv('EMAIL_SES_IDENTITY_ACCESS_KEY_ID', '')
      const teamId = await seedTeam()
      await expect(
        addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
      ).rejects.toThrow("Custom sending addresses aren't available on this server.")
      expect(await liveAddresses(teamId)).toEqual([])
      expect(await domainsOf(teamId)).toEqual([])
    })

    it('still adds an address on a single-workspace server that cannot set up domains', async () => {
      // One workspace, its own provider account: the send guard already lets it
      // send as anything, as it always has.
      vi.stubEnv('EMAIL_SES_IDENTITY_ACCESS_KEY_ID', '')
      vi.stubEnv('QUACKBACK_TENANCY', '')
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(account).toMatchObject({ address: 'help@acme.com', sendingDomainId: null })
      expect(await domainsOf(teamId)).toEqual([])
    })

    it('sets up the domain on a single-workspace server that can, and links the address', async () => {
      vi.stubEnv('QUACKBACK_TENANCY', '')
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      const [domain] = await domainsOf(teamId)
      expect(domain).toMatchObject({ domain: 'acme.com', status: 'pending' })
      expect(account.sendingDomainId).toBe(domain.id)
    })

    it('still adds the address on a single-workspace server when its domain cannot be set up', async () => {
      // The address was always accepted here; a refused setup must not refuse it.
      vi.stubEnv('QUACKBACK_TENANCY', '')
      const teamId = await seedTeam()
      maxSendingDomains.mockReturnValue(1)
      await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@a.example',
      })

      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@b.example',
      })
      expect(account).toMatchObject({ address: 'help@b.example', sendingDomainId: null })
      expect((await domainsOf(teamId)).map((d) => d.domain)).toEqual(['a.example'])
    })

    it('leaves a domain verified by hand alone on a single-workspace server', async () => {
      // The operator verified acme.com themselves; creating a row and an
      // identity setup over it would only get in the way.
      vi.stubEnv('QUACKBACK_TENANCY', '')
      existingIdentity.mockImplementation((domain) =>
        domain === 'acme.com'
          ? { ...identity(domain), dkimStatus: 'SUCCESS', verifiedForSending: true }
          : null
      )
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(account).toMatchObject({ address: 'help@acme.com', sendingDomainId: null })
      expect(await domainsOf(teamId)).toEqual([])
      expect(createIdentity).not.toHaveBeenCalled()
    })

    it('sets up a pending identity that already exists without re-keying it (single workspace)', async () => {
      vi.stubEnv('QUACKBACK_TENANCY', '')
      existingIdentity.mockImplementation((domain) => ({
        ...identity(domain),
        verifiedForSending: false,
      }))
      createIdentity.mockImplementation(async (domain) => ({
        identity: { ...identity(domain), verifiedForSending: false },
        preexisting: true,
      }))
      const teamId = await seedTeam()
      await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
      const [row] = await domainsOf(teamId)
      expect(row.dkimMode).toBe('shared')
    })

    it('still sets up an unverified identity on a single-workspace server', async () => {
      vi.stubEnv('QUACKBACK_TENANCY', '')
      existingIdentity.mockImplementation((domain) => ({
        ...identity(domain),
        verifiedForSending: false,
      }))
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(account.sendingDomainId).not.toBeNull()
      expect(createIdentity).toHaveBeenCalledWith('acme.com')
    })

    it.each([
      ['shared', 'pooled'],
      ['single-workspace', ''],
    ])(
      'reuses the row another add created for the same domain a moment earlier (%s)',
      async (_l, tenancy) => {
        // The other add's row lands after this one looked for it and before it
        // inserted its own, which is the unique-key race.
        vi.stubEnv('QUACKBACK_TENANCY', tenancy)
        const teamId = await seedTeam()
        await ownDomain('acme.com')
        let winner: { id: string } | undefined
        duringPreflight.mockImplementationOnce(async () => {
          winner = await seedDomain(teamId, 'acme.com', 'pending')
        })
        const account = await addSendingAddress({
          owningTeamId: teamId,
          address: 'help@acme.com',
        })
        expect(winner).toBeDefined()
        expect(await domainsOf(teamId)).toHaveLength(1)
        expect(account.sendingDomainId).toBe(winner?.id)
      }
    )

    it('reuses the row another add created when that add took the last plan slot', async () => {
      // The winner's row fills the plan, so this add is refused at the cap
      // before it ever reaches the unique key. The domain exists all the same.
      maxSendingDomains.mockReturnValue(1)
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      let winner: { id: string } | undefined
      duringPreflight.mockImplementationOnce(async () => {
        winner = await seedDomain(teamId, 'acme.com', 'pending')
      })
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(winner).toBeDefined()
      expect(await domainsOf(teamId)).toHaveLength(1)
      expect(account.sendingDomainId).toBe(winner?.id)
    })

    it('still refuses at the plan cap when the domain was not added meanwhile', async () => {
      maxSendingDomains.mockReturnValue(1)
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      duringPreflight.mockImplementationOnce(async () => {
        await seedDomain(teamId, 'other.example', 'pending')
      })
      await expect(
        addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
      ).rejects.toThrow(/sending domains/i)
      expect(await liveAddresses(teamId)).toEqual([])
    })

    it('adds the platform default address without setting up a domain', async () => {
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'notifications@mail.platform.test',
      })
      expect(account.sendingDomainId).toBeNull()
      expect(createIdentity).not.toHaveBeenCalled()
    })

    it('releases a domain it set up when the address itself is refused', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      await testDb.insert(channelAccounts).values({
        owningTeamId: teamId,
        role: 'inbound',
        address: 'help@acme.com',
      })
      await expect(
        addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
      ).rejects.toThrow()
      expect(await domainsOf(teamId)).toEqual([])
    })

    describe('the domain on Settings > Domains', () => {
      const addedDomains = () => testDb.select().from(domains)

      it('leaves exactly one domain for the address, and nothing for any other use', async () => {
        // A single-workspace server, where an address may still bring its domain.
        vi.stubEnv('QUACKBACK_TENANCY', '')
        const teamId = await seedTeam()
        await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })

        expect((await addedDomains()).map((d) => [d.name, d.status])).toEqual([
          ['acme.com', 'pending'],
        ])
        expect(await testDb.select().from(ssoVerifiedDomain)).toEqual([])
      })

      it('keeps the one domain and its token for a second address on it', async () => {
        vi.stubEnv('QUACKBACK_TENANCY', '')
        const teamId = await seedTeam()
        await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
        const [first] = await addedDomains()
        await addSendingAddress({ owningTeamId: teamId, address: 'news@acme.com' })

        const after = await addedDomains()
        expect(after).toHaveLength(1)
        expect(after[0]!.ownershipToken).toBe(first!.ownershipToken)
      })

      it('adds the domain before its sending row is set up', async () => {
        vi.stubEnv('QUACKBACK_TENANCY', '')
        const teamId = await seedTeam()
        const seen: string[][] = []
        duringPreflight.mockImplementation(async () => {
          seen.push((await addedDomains()).map((d) => d.name))
        })
        await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
        expect(seen[0]).toEqual(['acme.com'])
      })

      it("gives a sending row on the provider's keys the domain's token, so one record proves both", async () => {
        const teamId = await seedTeam()
        const [row] = await testDb
          .insert(emailSendingDomains)
          .values({ owningTeamId: teamId, domain: 'acme.com', mailFromLabel: 'qb-bounce' })
          .returning()
        await ownDomain('acme.com')
        await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
        const [domain] = await addedDomains()

        const refreshed = await refreshSendingDomain(row!.id)
        expect(refreshed?.dnsRecords.find((r) => r.purpose === 'ownership')?.value).toBe(
          `quackback-domain-verification=${domain!.ownershipToken}`
        )
      })

      it('leaves no domain behind when the address is refused', async () => {
        vi.stubEnv('QUACKBACK_TENANCY', '')
        const teamId = await seedTeam()
        await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })
        await testDb.insert(channelAccounts).values({
          owningTeamId: teamId,
          role: 'inbound',
          address: 'help@acme.io',
        })
        await expect(
          addSendingAddress({ owningTeamId: teamId, address: 'help@acme.io' })
        ).rejects.toThrow()

        expect((await addedDomains()).map((d) => d.name)).toEqual(['acme.com'])
      })
    })
  })

  describe('only on a Verified domain, on a shared server', () => {
    const addedDomains = () => testDb.select().from(domains)

    it('refuses an address on a domain the workspace has not added, and keeps nothing', async () => {
      const teamId = await seedTeam()
      const result = await addOrRefuse({ owningTeamId: teamId, address: 'help@acme.com' })

      expect(result).toEqual({
        ok: false,
        code: 'DOMAIN_NOT_VERIFIED',
        domain: 'acme.com',
        message: 'Verify acme.com in Settings > Domains first.',
      })
      expect(await liveAddresses(teamId)).toEqual([])
      expect(await domainsOf(teamId)).toEqual([])
      expect(await addedDomains()).toEqual([])
      expect(createIdentity).not.toHaveBeenCalled()
    })

    it('refuses an address on a domain added but not verified yet', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com', 'pending')
      const result = await addOrRefuse({ owningTeamId: teamId, address: 'help@acme.com' })

      expect(result).toMatchObject({ ok: false, code: 'DOMAIN_NOT_VERIFIED' })
      expect(await liveAddresses(teamId)).toEqual([])
      expect(await domainsOf(teamId)).toEqual([])
    })

    it('refuses a domain that only ends like a Verified one', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const result = await addOrRefuse({ owningTeamId: teamId, address: 'help@notacme.com' })
      expect(result).toMatchObject({ ok: false, domain: 'notacme.com' })
    })

    it('adds an address on a Verified domain, and its sending setup runs as before', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({ owningTeamId: teamId, address: 'help@acme.com' })

      // Owning the domain is not signing for it: the provider's records still
      // have to be published, so the address waits on its sending row.
      const [row] = await domainsOf(teamId)
      expect(row).toMatchObject({ domain: 'acme.com', status: 'pending' })
      expect(createIdentity).toHaveBeenCalledWith('acme.com')
      expect(account).toMatchObject({ address: 'help@acme.com', sendingDomainId: row!.id })
    })

    it('adds an address under a Verified domain, with no domain of its own on Settings > Domains', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@mail.acme.com',
      })

      const [row] = await domainsOf(teamId)
      expect(row).toMatchObject({ domain: 'mail.acme.com' })
      expect(account.sendingDomainId).toBe(row!.id)
      expect((await addedDomains()).map((d) => d.name)).toEqual(['acme.com'])
    })

    it('counts a domain under a zone the workspace proved another way', async () => {
      // A verified sending domain proves its zone, so an added domain under it
      // reads as verified on Settings > Domains, and here too.
      const teamId = await seedTeam()
      await seedDomain(teamId, 'acme.com', 'verified')
      await ownDomain('mail.acme.com', 'pending')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@mail.acme.com',
      })
      expect(account.address).toBe('help@mail.acme.com')
    })

    it('leaves an address already on an unverified domain as it was', async () => {
      const teamId = await seedTeam()
      const pending = await seedDomain(teamId, 'old.example', 'pending')
      const [old] = await testDb
        .insert(channelAccounts)
        .values({
          owningTeamId: teamId,
          role: 'sending',
          address: 'help@old.example',
          sendingDomainId: pending.id,
        })
        .returning()
      await ownDomain('acme.com')

      await addSendingAddress({ owningTeamId: teamId, address: 'news@acme.com' })
      const refused = await addOrRefuse({ owningTeamId: teamId, address: 'more@old.example' })

      expect(refused).toMatchObject({ ok: false })
      const [kept] = await testDb
        .select()
        .from(channelAccounts)
        .where(eq(channelAccounts.id, old!.id))
      expect(kept).toMatchObject({
        address: 'help@old.example',
        sendingDomainId: pending.id,
        deletedAt: null,
      })
      expect((await liveAddresses(teamId)).map((a) => a.address).sort()).toEqual([
        'help@old.example',
        'news@acme.com',
      ])
    })

    it('accepts any typed address on a single-workspace server, as before', async () => {
      vi.stubEnv('QUACKBACK_TENANCY', '')
      const teamId = await seedTeam()
      const result = await addOrRefuse({ owningTeamId: teamId, address: 'help@newbrand.example' })
      expect(result).toMatchObject({ ok: true, account: { address: 'help@newbrand.example' } })
    })
  })

  describe('addressModeFor', () => {
    const sendingAddressMode = async () => addressModeFor(await sendingIdentityContext())

    it('is any on a single-workspace server, whatever it can set up', async () => {
      vi.stubEnv('QUACKBACK_TENANCY', '')
      expect(await sendingAddressMode()).toBe('any')
      vi.stubEnv('EMAIL_SES_IDENTITY_ACCESS_KEY_ID', '')
      expect(await sendingAddressMode()).toBe('any')
    })

    it('is verified-domains on a shared server that can set up domains', async () => {
      expect(await sendingAddressMode()).toBe('verified-domains')
    })

    it('is unavailable on a shared server that cannot', async () => {
      vi.stubEnv('EMAIL_SES_IDENTITY_ACCESS_KEY_ID', '')
      expect(await sendingAddressMode()).toBe('unavailable')
    })
  })

  describe('removeSendingAddress', () => {
    it('flags the domain when its last address goes', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const a = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      const b = await addSendingAddress({
        owningTeamId: teamId,
        address: 'news@acme.com',
      })

      expect(await removeSendingAddress(a.id)).toEqual({ lastOnDomain: null })
      expect(await removeSendingAddress(b.id)).toEqual({
        lastOnDomain: { id: b.sendingDomainId, domain: 'acme.com' },
      })
      expect(await liveAddresses(teamId)).toEqual([])
    })

    it('does not flag a domain an unlinked address still sends from', async () => {
      const teamId = await seedTeam()
      const verified = await seedDomain(teamId, 'acme.com', 'verified')
      await testDb.insert(channelAccounts).values({
        owningTeamId: teamId,
        role: 'sending',
        address: 'old@acme.com',
      })
      const linked = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect(linked.sendingDomainId).toBe(verified.id)
      expect(await removeSendingAddress(linked.id)).toEqual({ lastOnDomain: null })
    })

    it('flags the domain of an unlinked address by its zone', async () => {
      const teamId = await seedTeam()
      const verified = await seedDomain(teamId, 'acme.com', 'verified')
      const [old] = await testDb
        .insert(channelAccounts)
        .values({
          owningTeamId: teamId,
          role: 'sending',
          address: 'old@acme.com',
        })
        .returning()
      expect(await removeSendingAddress(old.id)).toEqual({
        lastOnDomain: { id: verified.id, domain: 'acme.com' },
      })
    })

    it('lets the domain be deleted once its last address is removed', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      const { lastOnDomain } = await removeSendingAddress(account.id)
      if (!lastOnDomain) throw new Error('expected the domain to be flagged')

      await deleteSendingDomain(lastOnDomain.id)
      expect(await domainsOf(teamId)).toEqual([])
    })

    it('still refuses to delete a domain a live address uses', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      if (!account.sendingDomainId) throw new Error('expected a linked domain')
      await expect(deleteSendingDomain(account.sendingDomainId)).rejects.toThrow(
        SendingDomainInUseError
      )
      expect(await domainsOf(teamId)).toHaveLength(1)
    })

    it('removes only a sending address, never the inbox a customer writes to', async () => {
      const teamId = await seedTeam()
      const [route] = await testDb
        .insert(channelAccounts)
        .values({
          owningTeamId: teamId,
          role: 'inbound',
          config: { forwardingTarget: 'support@acme.com' },
        })
        .returning()
      await expect(removeSendingAddress(route.id)).rejects.toThrow(
        'That sending address no longer exists.'
      )
      const [kept] = await testDb
        .select({ deletedAt: channelAccounts.deletedAt })
        .from(channelAccounts)
        .where(eq(channelAccounts.id, route.id))
      expect(kept.deletedAt).toBeNull()
    })

    it('flags nothing for an address with no domain', async () => {
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'notifications@mail.platform.test',
      })
      expect(await removeSendingAddress(account.id)).toEqual({ lastOnDomain: null })
    })
  })

  describe('sendTestEmail', () => {
    const test = (addressId: ChannelAccountId, workspaceName = 'Acme') =>
      sendTestEmail({ addressId, userId: 'user_admin' as UserId, workspaceName })

    it('sends from the address to the person asking, named as a real send names it', async () => {
      const teamId = await seedTeam()
      await seedDomain(teamId, 'acme.com', 'verified')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      accountEmails.set('user_admin', 'admin@example.com')
      accountEmails.set('user_other', 'other@example.com')

      const result = await test(account.id)

      expect(sent).toHaveBeenCalledTimes(1)
      expect(sent.mock.calls[0][0]).toMatchObject({
        from: 'Acme <help@acme.com>',
        to: 'admin@example.com',
      })
      expect(result).toEqual({ from: 'Acme <help@acme.com>', to: 'admin@example.com' })
    })

    it('names the From with the address its own sender name', async () => {
      const teamId = await seedTeam()
      await seedDomain(teamId, 'acme.com', 'verified')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
        senderName: 'Acme Support',
      })
      accountEmails.set('user_admin', 'admin@example.com')

      await test(account.id)

      expect(sent.mock.calls[0][0].from).toBe('Acme Support <help@acme.com>')
    })

    it('sends the bare address when there is no name to give it', async () => {
      const teamId = await seedTeam()
      await seedDomain(teamId, 'acme.com', 'verified')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      accountEmails.set('user_admin', 'admin@example.com')

      await test(account.id, '')

      expect(sent.mock.calls[0][0].from).toBe('help@acme.com')
    })

    it('refuses while the domain is not live', async () => {
      const teamId = await seedTeam()
      await ownDomain('acme.com')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      accountEmails.set('user_admin', 'admin@example.com')
      await expect(test(account.id)).rejects.toThrow(/acme\.com/)
      expect(sent).not.toHaveBeenCalled()
    })

    it('sends from an unverified domain on a single-workspace server, as real sends do', async () => {
      // One workspace: the send guard permits any From, so replies already
      // leave as this address. A test that refused it would disagree with them.
      vi.stubEnv('QUACKBACK_TENANCY', '')
      const teamId = await seedTeam()
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      expect((await domainsOf(teamId))[0]).toMatchObject({ status: 'pending' })
      accountEmails.set('user_admin', 'admin@example.com')

      const result = await test(account.id)

      expect(sent.mock.calls[0][0].from).toBe('Acme <help@acme.com>')
      expect(result.from).toBe('Acme <help@acme.com>')
    })

    it('goes through the send guard, and sends nothing from another address when it refuses', async () => {
      const teamId = await seedTeam()
      await seedDomain(teamId, 'acme.com', 'verified')
      const account = await addSendingAddress({
        owningTeamId: teamId,
        address: 'help@acme.com',
      })
      accountEmails.set('user_admin', 'admin@example.com')
      guardRefuses.add('help@acme.com')

      await expect(test(account.id)).rejects.toThrow(/acme\.com/)

      expect(guardAsked).toHaveBeenCalledWith('help@acme.com')
      expect(sent).not.toHaveBeenCalled()
    })

    it('refuses an id that is not a sending address', async () => {
      await expect(
        sendTestEmail({
          addressId: 'channel_account_missing' as ChannelAccountId,
          userId: 'u' as UserId,
          workspaceName: 'Acme',
        })
      ).rejects.toThrow()
      expect(sent).not.toHaveBeenCalled()
    })
  })
})
