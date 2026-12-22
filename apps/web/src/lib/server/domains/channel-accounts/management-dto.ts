import { type ChannelAccount, type EmailSendingDomain } from '@/lib/server/db'
import { type EmailSenderSurface } from '@/lib/server/domains/channel-accounts/email-senders'
import { ownershipGraceEnds } from '@/lib/server/domains/channel-accounts/ownership-grace'

/** What our own lookup last found for a record (see `record-check.ts`). */
export type DnsRecordCheckDTO = {
  state: 'found' | 'missing' | 'mismatch' | 'proxied'
  seen?: string
  reason?: 'doubled-name' | 'truncated' | 'quoted'
  checkedAt: string
}

/** A record to publish, flattened for the wire. `priority` is present on MX only. */
export type DnsRecordDTO = {
  type: string
  host: string
  value: string
  purpose: string
  priority?: number
  check?: DnsRecordCheckDTO
}

// createServerFn requires serializable returns; the jsonb config is JSON at
// runtime, so it's typed as JSON (not Record<string, unknown>).
type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue }
type JsonObject = { [k: string]: JsonValue }

export interface ChannelAccountDTO {
  id: string
  role: 'inbound' | 'sending' | 'connection'
  address: string | null
  /** The name mail from it is sent under; null means the workspace name. */
  senderName: string | null
  config: JsonObject
  inboundTrust: 'strict' | 'lenient'
  sendingDomainId: string | null
  sendingDomain: { domain: string; status: string } | null
  /** When the account was added, so the page can tell the oldest on a domain. */
  createdAt: string
}

/**
 * A sending address as the settings page lists it, with the send guard's own
 * answer for it: whether email can leave from it right now. The page shows a
 * domain's progress from the domain, but only the guard knows every way an
 * address is or is not sendable (a verified parent domain, the platform's own
 * address, a server that sends from anything).
 */
export type SendingAddressDTO = ChannelAccountDTO & { sendable: boolean }

/** Pre-flight findings for a domain (see `preflight.ts`). Every field may be absent. */
export interface SendingDomainPreflightDTO {
  dnsHost?: 'cloudflare' | 'route53' | 'godaddy' | 'namecheap' | 'google' | 'other'
  /** The zone the records go in, when it was found: the domain or a parent of it. */
  zone?: string
  mailFromFree?: boolean
  dmarc?: { found: boolean; policy?: 'none' | 'quarantine' | 'reject' }
  checkedAt?: string
}

export interface SendingDomainDTO {
  id: string
  domain: string
  status: string
  dnsRecords: DnsRecordDTO[]
  verifiedAt: string | null
  /**
   * Set on a verified domain whose ownership record has gone missing: when it
   * stops sending as itself unless the record is added back.
   */
  ownershipDeadline?: string | null
  /** The MAIL FROM subdomain label the records are composed under. */
  mailFromLabel: string
  /**
   * How the domain is signed: `byo` with a key of its own (one TXT, which also
   * proves ownership), `easy` with the provider's keys (CNAMEs plus the
   * ownership TXT), `shared` with the key the identity already had (the row's
   * own key TXT proves ownership only, beside the provider's CNAMEs when that
   * key is the provider's; when that key is one nobody can publish, the row's
   * key is the one to publish and the row becomes `byo` once it is found).
   */
  dkimMode: 'easy' | 'byo' | 'shared'
  /**
   * A `shared` domain whose identity is re-keyed to the row's own key once
   * that key is found: its key TXT is then the signing record, not ownership
   * only. Says only that; the key itself never leaves the server.
   */
  signingKeyPending?: boolean
  /**
   * Until when a pending domain is checked automatically. A pending domain
   * whose window has passed is "not found after 72 hours"; one with no window yet is still being set up.
   */
  autoCheckUntil: string | null
  /** The last full check, provider included. Each record's `check.checkedAt` is its own lookup. */
  lastCheckedAt: string | null
  preflight: SendingDomainPreflightDTO
}

/**
 * A surface's choice of sender: an address by id, or (support) the inbox.
 * `fallbackId` is the address behind the inbox when it has one: what support
 * email leaves from when it is not a reply to the inbox.
 */
export type EmailSenderChoiceDTO =
  { mode: 'address'; id: string } | { mode: 'inbox'; fallbackId?: string }

/** Each surface's choice, or null where nothing is chosen. */
export type EmailSendersDTO = Record<EmailSenderSurface, EmailSenderChoiceDTO | null>

export interface WorkflowRecipientDTO {
  address: string
  platform?: boolean
  permitted: boolean
  byAddress: boolean
  replyFrom: string | null
}
export interface ForwardingAddressDTO extends WorkflowRecipientDTO {
  workflows: { id: string; name: string; status: 'live' | 'paused' | 'draft' }[]
}

export interface EmailChannelConfigDTO {
  /** Addresses in setup order, with only the references this reader may see. */
  forwardingAddresses?: ForwardingAddressDTO[]
  /** The name mail is sent under when an address has none of its own. */
  workspaceName: string
  /** Which address each kind of email sends from. */
  senders: EmailSendersDTO
  /**
   * Whether the forwarded support address may be sent as, or null when nothing
   * is forwarded. Support set to reply from the inbox falls back while it may
   * not, and the page says so.
   */
  forwardingTargetPermitted: boolean | null
  inboundRoute: ChannelAccountDTO | null
  sendingAddresses: SendingAddressDTO[]
  domains: SendingDomainDTO[]
  /**
   * The workspace's own address, which it receives on with nothing configured.
   *
   * Derived on every read rather than read back off the route row, so it is the
   * address the running process would recognise today: the row is written once
   * and an install's inbound domain can move under it, and a stale value here
   * would be a support address a customer publishes and nobody answers. Null
   * when this install has no usable inbound domain, or the workspace no mail
   * slug — in both of which there is no address to name.
   */
  platformAddress: string | null
  /**
   * Which addresses the add form accepts (see `addressModeFor`): any
   * address, addresses whose domain can be set up, or only the default.
   */
  addressMode: 'any' | 'verified-domains' | 'unavailable'
  /**
   * The From email leaves with when no sending address is chosen, as an inbox
   * shows it ("Name <address>"), or null when this install has none configured.
   */
  defaultFrom: string | null
  /**
   * Set when the email provider has paused this workspace's sending, with the
   * provider's reason when it is short. Null while mail sends.
   */
  sendingPaused: { cause: string | null } | null
}

export const toAccount = (
  a: ChannelAccount,
  domains: EmailSendingDomain[] = []
): ChannelAccountDTO => {
  const domain = a.sendingDomainId
    ? (domains.find((d) => d.id === a.sendingDomainId) ?? null)
    : null
  return {
    id: a.id,
    role: a.role,
    address: a.address,
    senderName: a.senderName,
    config: a.config as JsonObject,
    inboundTrust: a.inboundTrust,
    sendingDomainId: a.sendingDomainId,
    sendingDomain: domain ? { domain: domain.domain, status: domain.status } : null,
    createdAt: a.createdAt.toISOString(),
  }
}

export const toDomain = (d: EmailSendingDomain): SendingDomainDTO => ({
  id: d.id,
  domain: d.domain,
  status: d.status,
  // Spread rather than cast: the stored union carries `priority` on MX rows only,
  // and the wire shape says the same thing with an optional field.
  dnsRecords: (d.dnsRecords ?? []).map((r) => ({ ...r })),
  verifiedAt: d.verifiedAt ? d.verifiedAt.toISOString() : null,
  ownershipDeadline:
    d.status === 'verified' && d.ownershipMissingSince
      ? ownershipGraceEnds(d.ownershipMissingSince).toISOString()
      : null,
  mailFromLabel: d.mailFromLabel,
  dkimMode: d.dkimMode,
  signingKeyPending: d.pendingSigningKey != null,
  autoCheckUntil: d.autoCheckUntil ? d.autoCheckUntil.toISOString() : null,
  lastCheckedAt: d.lastCheckedAt ? d.lastCheckedAt.toISOString() : null,
  preflight: { ...d.preflight },
})
