import { resource } from './resource'
import { domainName, sectionHost, sectionInput } from '../domains-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const s = z.string(),
  date = s.nullable()
const detail = z.object({
  name: s,
  added: z.boolean(),
  status: z.enum(['pending', 'verified']),
  record: z.object({ host: s, value: s }).nullable(),
  verifiedAt: date,
  lastCheckedAt: date,
  provenBy: s.nullable(),
  inUse: z.boolean(),
})
const sectionDomains = z.record(
  s,
  z.object({
    hostname: s,
    verifiedAt: date,
    unconfirmedSince: date.optional(),
    unconfirmedReason: s.nullable().optional(),
    reachWarning: s.nullable().optional(),
  })
)

resource('/domains', 'Domains', {
  get: {
    summary: 'List added domains and ownership status',
    data: z.array(z.object({ name: s, verified: z.boolean() })),
  },
  post: {
    summary: 'Add a domain or retrieve its existing ownership record',
    body: domainName,
    data: detail,
  },
  delete: {
    summary: 'Remove a domain after detaching its uses',
    body: domainName,
    data: z.object({ name: s, deleted: z.boolean() }),
  },
})
resource('/domains/detail', 'Domains', {
  get: {
    summary: 'Inspect uses and the DNS ownership record for a name',
    query: domainName,
    data: detail,
  },
})
resource('/domains/verify', 'Domains', {
  post: {
    summary: 'Check DNS for the domain ownership record',
    body: domainName,
    data: z.object({ name: s, verified: z.boolean(), reason: s.optional(), via: s.optional() }),
  },
})
resource('/domains/sending', 'Domains', {
  get: {
    summary: 'Inspect email sending domains and verification',
    data: z.array(
      z.object({
        id,
        domain: s,
        status: s,
        verifiedAt: date,
        autoCheckUntil: date,
        localParts: z.array(s),
        ownershipProven: z.boolean(),
        paused: z.boolean(),
        pausedPlanName: s.nullable().optional(),
      })
    ),
  },
})
resource('/domains/sign-in', 'Domains', {
  get: {
    summary: 'List sign-in domains and visible verification sources',
    data: z.array(z.object({ id, name: s, verified: z.boolean(), provenBy: s.nullable() })),
  },
})
resource('/domains/sections', 'Domains', {
  get: {
    summary: 'Show each portal section and its current hostname',
    data: z.object({ sectionDomains, primaryHost: s.nullable() }),
  },
  put: {
    summary: 'Set a portal section hostname or clear with null',
    description:
      'Requires a personal write:access grant, write:settings and settings.custom_domain. Verification remains separate.',
    body: sectionHost,
    data: z.object({ section: s, hostname: s.nullable(), sectionDomains }),
  },
})
resource('/domains/sections/verify', 'Domains', {
  post: {
    summary: 'Verify that the section hostname serves this workspace',
    description:
      'A verified hostname can receive portal sessions. Requires a personal write:access grant, write:settings and settings.custom_domain.',
    body: sectionInput,
    data: z.object({
      section: s,
      verified: z.boolean(),
      status: z
        .object({
          verified: z.boolean(),
          dnsResolved: z.boolean(),
          instanceReachable: z.boolean(),
          sharesPrimaryAddress: z.boolean().optional(),
        })
        .nullable(),
      sectionDomains,
    }),
  },
})
