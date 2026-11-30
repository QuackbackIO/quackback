/**
 * The domain pages' shared words in the teammate's language: what a custom
 * domain is used for and how a domain was verified. The English in
 * `lib/shared/custom-domains` and `lib/shared/domain-proof` stays for the
 * server's own messages.
 */
import { defineMessages, type IntlShape } from 'react-intl'
import type { CustomDomainUsedFor } from '@/lib/shared/custom-domains'
import type { ShownProofSource } from '@/lib/shared/domain-proof'
import { UNCONFIRMED_GRACE_MS, type SectionDomain } from '@/lib/shared/section-domains'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'

const USED_FOR = defineMessages({
  portal: { id: 'admin.settings.domains.usedFor.portal', defaultMessage: 'Portal' },
  feedback: { id: 'admin.settings.domains.usedFor.feedback', defaultMessage: 'Feedback' },
  roadmap: { id: 'admin.settings.domains.usedFor.roadmap', defaultMessage: 'Roadmap' },
  changelog: { id: 'admin.settings.domains.usedFor.changelog', defaultMessage: 'Changelog' },
  help: { id: 'admin.settings.domains.usedFor.help', defaultMessage: 'Help center' },
  support: { id: 'admin.settings.domains.usedFor.support', defaultMessage: 'Support' },
  status: { id: 'admin.settings.domains.usedFor.status', defaultMessage: 'Status' },
})

/** What a custom domain is used for, as the admin pages name it. */
export function usedForName(intl: IntlShape, usedFor: CustomDomainUsedFor): string {
  return intl.formatMessage(USED_FOR[usedFor])
}

const PROOF = defineMessages({
  verifiedWorkspace: {
    id: 'admin.settings.domains.proof.verifiedWorkspace',
    defaultMessage: 'Verified by this workspace',
  },
  verifiedEmail: {
    id: 'admin.settings.domains.proof.verifiedEmail',
    defaultMessage: 'Verified through email sending',
  },
  verifiedSso: {
    id: 'admin.settings.domains.proof.verifiedSso',
    defaultMessage: 'Verified through single sign-on',
  },
  verifiedWebAddress: {
    id: 'admin.settings.domains.proof.verifiedWebAddress',
    defaultMessage: 'Verified through a custom domain',
  },
  verifiedDomain: {
    id: 'admin.settings.domains.proof.verifiedDomain',
    defaultMessage: 'Verified through domain verification',
  },
  pendingWorkspace: {
    id: 'admin.settings.domains.proof.pendingWorkspace',
    defaultMessage: 'Already verified by this workspace',
  },
  pendingEmail: {
    id: 'admin.settings.domains.proof.pendingEmail',
    defaultMessage: 'Already verified through email sending',
  },
  pendingSso: {
    id: 'admin.settings.domains.proof.pendingSso',
    defaultMessage: 'Already verified through single sign-on',
  },
  pendingWebAddress: {
    id: 'admin.settings.domains.proof.pendingWebAddress',
    defaultMessage: 'Already verified through a custom domain',
  },
  pendingDomain: {
    id: 'admin.settings.domains.proof.pendingDomain',
    defaultMessage: 'Already verified through domain verification',
  },
})

const PROOF_KEY = {
  workspace: 'Workspace',
  'email-sending': 'Email',
  sso: 'Sso',
  'web-address': 'WebAddress',
  domain: 'Domain',
} as const satisfies Record<ShownProofSource, string>

/** "Verified through email sending" and the like. */
export function verifiedThroughText(
  source: ShownProofSource,
  intl: IntlShape = ENGLISH_INTL
): string {
  return intl.formatMessage(PROOF[`verified${PROOF_KEY[source]}`])
}

/** For a pending domain another proof covers: "Already verified through email sending". */
export function pendingProvenText(
  source: ShownProofSource,
  intl: IntlShape = ENGLISH_INTL
): string {
  return intl.formatMessage(PROOF[`pending${PROOF_KEY[source]}`])
}

export const DOMAIN_WORDS = defineMessages({
  customDomainsUnreadable: {
    id: 'admin.settings.domains.customDomainsUnreadable',
    defaultMessage: "Couldn't load your custom domains. Try again.",
  },
  routing: { id: 'admin.settings.domains.record.routing', defaultMessage: 'Routing' },
  verification: {
    id: 'admin.settings.domains.record.verification',
    defaultMessage: 'Verification',
  },
})

const SECTION_NOTES = defineMessages({
  domainsPage: { id: 'admin.settings.domains.domainsPage', defaultMessage: 'Settings > Domains' },
  verificationFailed: {
    id: 'admin.settings.domains.note.verificationFailed',
    defaultMessage: 'Domain verification failed.',
  },
  notAnswering: {
    id: 'admin.settings.domains.note.notAnswering',
    defaultMessage: 'Not answering.',
  },
  unreachable: {
    id: 'admin.settings.domains.note.unreachable',
    defaultMessage:
      "This server can't reach itself through this domain. If visitors can open it, no action is needed.",
  },
  dns: {
    id: 'admin.settings.domains.note.dns',
    defaultMessage:
      'DNS lookups for this domain failed on the last check. It will be checked again.',
  },
})

/** "Settings > Domains" in the teammate's language: the page a note sends them to. */
export function domainsPageName(intl: IntlShape): string {
  return intl.formatMessage(SECTION_NOTES.domainsPage)
}

/**
 * What the admin pages say about a hostname that stopped answering: that, and
 * the date its grace ends, in UTC so the server's render and the browser's
 * agree on the day. Null for a hostname that answers.
 */
export function sectionNotAnswering(intl: IntlShape, entry: SectionDomain): string | null {
  if (!entry.unconfirmedSince) return null
  const since = Date.parse(entry.unconfirmedSince)
  const record = entry.unconfirmedReason === 'record'
  if (Number.isNaN(since)) {
    return intl.formatMessage(
      record ? SECTION_NOTES.verificationFailed : SECTION_NOTES.notAnswering
    )
  }
  const date = intl.formatDate(since + UNCONFIRMED_GRACE_MS, { dateStyle: 'long', timeZone: 'UTC' })
  return record
    ? intl.formatMessage(
        {
          id: 'admin.settings.domains.note.verificationFailedBy',
          defaultMessage:
            'Domain verification failed. Verify its domain in {domainsPage} by {date}.',
        },
        {
          date,
          domainsPage: domainsPageName(intl),
        }
      )
    : intl.formatMessage(
        {
          id: 'admin.settings.domains.note.notAnsweringBy',
          defaultMessage: 'Not answering. Fix DNS by {date}.',
        },
        { date }
      )
}

/**
 * What the admin pages say about a verified hostname whose last check could
 * not reach it while nothing said it is no longer ours. Null otherwise.
 */
export function sectionReachWarning(intl: IntlShape, entry: SectionDomain): string | null {
  if (entry.unconfirmedSince || !entry.verifiedAt) return null
  switch (entry.reachWarning?.reason) {
    case 'unreachable':
      return intl.formatMessage(SECTION_NOTES.unreachable)
    case 'unverified':
      return intl.formatMessage(
        {
          id: 'admin.settings.domains.note.unverified',
          defaultMessage:
            "This server can't reach itself through this domain. Verify its domain in {domainsPage} to keep it working.",
        },
        { domainsPage: domainsPageName(intl) }
      )
    case 'dns':
      return intl.formatMessage(SECTION_NOTES.dns)
    default:
      return null
  }
}

/** The server's refusal of a name that is not a public domain, as it words it. */
const NOT_PUBLIC_DOMAIN = 'Must be a public FQDN (e.g. "acme.com")'

/**
 * A refusal from adding a domain, in the page language when it is the one the
 * server words for a name that is not a public domain; any other text as sent.
 */
export function domainRefusalText(intl: IntlShape, text: string): string {
  if (!text.includes(NOT_PUBLIC_DOMAIN)) return text
  return intl.formatMessage({
    id: 'admin.settings.domains.addDomainDialog.notPublicDomain',
    defaultMessage: 'Must be a public FQDN (e.g. "acme.com")',
  })
}
