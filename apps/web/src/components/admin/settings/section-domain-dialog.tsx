/**
 * Add custom domain: what the domain is used for first, as tiles (Portal on
 * Cloud, then each section in nav order), then only the field that choice
 * needs. Change custom domain names what it is used for and starts at Domain.
 *
 * - Portal is the primary domain. On Cloud a ready custom domain is made
 *   primary. A self-hosted server's primary domain is its BASE_URL, so it
 *   offers no Portal tile.
 * - A section picks from what the workspace already has: each Verified domain
 *   with the section's name in front (the name editable in place), then on
 *   Cloud each ready custom domain no other section uses, then Another domain
 *   for a hostname typed in full. With no Verified domain yet, it points to
 *   Settings > Domains first. On Cloud a hostname that is not yet a custom
 *   domain is added as one on Save.
 * - After Save the dialog stays open on the DNS record to add, with Verify in
 *   place, until the hostname is verified or the admin is done.
 */
import { FormattedMessage, defineMessages, useIntl, type IntlShape } from 'react-intl'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { VisibilityTiles } from '@/components/admin/settings/visibility-tiles'
import {
  MAX_DOMAIN_TILES,
  NoVerifiedDomains,
  SuffixField,
  useVerifiedDomains,
} from '@/components/admin/settings/verified-domain-picker'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { webAddressOn } from '@/components/admin/settings/add-custom-domain-dialog'
import { cnameRecord, type CheckResult } from '@/components/admin/settings/section-domain-record'
import {
  DnsRecordTable,
  FULL_NAMES_NOTE,
  type DnsRecordRow,
} from '@/components/shared/dns-record-table'
import { StateBadge, type BadgeState } from '@/components/shared/state-badge'
import {
  DOMAIN_WORDS,
  sectionNotAnswering,
  usedForName,
  sectionDomainRefusalText,
} from '@/components/admin/settings/domain-words'
import { errorText } from '@/lib/client/error-text'
import { setSectionDomainFn, verifySectionDomainFn } from '@/lib/server/functions/section-domains'
import { mutateCloudCustomDomainFn } from '@/lib/server/functions/cloud-identity'
import { type CustomDomainUsedFor, type PortalSection } from '@/lib/shared/custom-domains'
import {
  normalizeHost,
  PORTAL_SECTIONS,
  sectionDomainState,
  sectionOfHost,
  type SectionDomain,
  type SectionDomainMap,
  type SectionDomainState,
} from '@/lib/shared/section-domains'

/** The name filled in front of a domain for each section. */
const DEFAULT_PREFIX: Record<PortalSection, string> = {
  feedback: 'feedback',
  roadmap: 'roadmap',
  changelog: 'changelog',
  help: 'help',
  support: 'support',
  status: 'status',
}

const SECTION_WORDS = defineMessages({
  notAName: {
    id: 'admin.settings.domains.sectionDomainDialog.notAName',
    defaultMessage: 'Use letters, numbers and hyphens, like help or status.',
  },
  anotherDomain: {
    id: 'admin.settings.domains.sectionDomainDialog.anotherDomain',
    defaultMessage: 'Another domain',
  },
  pendingNote: {
    id: 'admin.settings.domains.sectionDomainDialog.pendingNote',
    defaultMessage: 'Not verified yet. DNS changes can take a while to show.',
  },
  verifiedNote: {
    id: 'admin.settings.domains.sectionDomainDialog.verifiedNote',
    defaultMessage: 'Verified.',
  },
  noRecordCloud: {
    id: 'admin.settings.domains.sectionDomainDialog.noRecordCloud',
    defaultMessage: "Couldn't load the DNS record. Find it under Domain verification.",
  },
  noRecordSelfHosted: {
    id: 'admin.settings.domains.sectionDomainDialog.noRecordSelfHosted',
    defaultMessage: "Couldn't load the DNS record. Find it on the Custom domains card.",
  },
})

/** The choice that reveals the free hostname field. */
const OTHER = 'other'
const VERIFIED = 'verified:'

/** A hostname's state as a badge: the card's badges, and Verified once it is. */
const STATE_BADGE: Record<SectionDomainState, BadgeState> = {
  verified: 'verified',
  pending: 'pending',
  'not-answering': 'attention',
}

const USED_FOR_HEADING = 'section-domain-used-for'
const DOMAIN_HEADING = 'section-domain-domain'
const ERROR_ID = 'section-domain-error'

export interface SectionDomainDialogProps {
  open: boolean
  /** The choice to open on, or null to ask first. */
  initial: CustomDomainUsedFor | null
  cloud: boolean
  /** The sections offered, in nav order. */
  sections: readonly PortalSection[]
  map: SectionDomainMap
  primaryHost: string | null
  /** Cloud: the custom domains that are ready and not the primary domain. */
  readyHostnames: readonly string[]
  /** Cloud: every custom domain's hostname, ready or not; any other is added first. */
  cloudHostnames?: readonly string[]
  /**
   * Cloud: the custom domains could not be read. The lists above are then
   * empty, not known to be empty, so nothing is saved: a hostname already
   * added would look new and be added again.
   */
  cloudDomainsUnavailable?: boolean
  /** On a domain's page: the name is typed in front of this domain. */
  suffix?: string
  /** Reads the workspace's Verified domains; without it a section takes a typed hostname. */
  loadVerifiedDomains?: () => Promise<readonly string[]>
  /** Cloud: reads the DNS records a custom domain needs, as the Domain verification card shows them. */
  loadCloudRecords?: (hostname: string) => Promise<DnsRecordRow[]>
  onSaved: () => void
  onClose: () => void
  /** Cloud: make a ready custom domain the primary domain. */
  onMakePrimary?: (hostname: string) => void
  /** Cloud: go to where a new custom domain is added, for Portal. */
  onAddDomain?: () => void
  /** Go to Settings > Domains to add one; given only to a viewer who may add a domain. */
  onAddVerifiedDomain?: (section: PortalSection) => void
}

export function SectionDomainDialog(props: SectionDomainDialogProps) {
  const intl = useIntl()
  // Opened from a row's Change: that row already has a domain.
  const changing =
    props.initial === 'portal' || (props.initial !== null && !!props.map[props.initial])
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      {/* The body scrolls between a fixed title and fixed actions, so Save is always in reach. */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {changing
              ? intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.changeCustomDomain',
                  defaultMessage: 'Change custom domain',
                })
              : intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.addCustomDomain',
                  defaultMessage: 'Add custom domain',
                })}
          </DialogTitle>
        </DialogHeader>
        {props.open && (
          <SectionDomainForm key={props.initial ?? ''} {...props} changing={changing} />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** One hostname a section can pick: a Verified domain (its name editable), or a whole hostname. */
export interface DomainOption {
  value: string
  /** The Verified domain the name goes in front of; absent for a whole hostname. */
  domain?: string
  /** The hostname as offered, with the section's own name in front of a Verified domain. */
  hostname: string
}

/**
 * What a section is offered: each Verified domain with the section's name in
 * front, then each ready custom domain, never a hostname another section or
 * the primary domain already has. A Verified domain that is itself a
 * section's hostname is a use, not a domain to build on, so it is left out.
 */
export function domainOptions({
  section,
  map,
  primaryHost,
  verifiedDomains,
  readyHostnames,
}: {
  section: PortalSection
  map: SectionDomainMap
  primaryHost: string | null
  verifiedDomains: readonly string[]
  readyHostnames: readonly string[]
}): DomainOption[] {
  const takenElsewhere = (hostname: string) => {
    const owner = sectionOfHost(hostname, map)
    return (owner !== null && owner !== section) || hostname === primaryHost
  }
  const names = [...new Set(verifiedDomains.map((name) => normalizeHost(name)))]
  const verified = names.flatMap((domain): DomainOption[] => {
    if (!domain || sectionOfHost(domain, map) !== null) return []
    const hostname = `${DEFAULT_PREFIX[section]}.${domain}`
    return takenElsewhere(hostname) ? [] : [{ value: `${VERIFIED}${domain}`, domain, hostname }]
  })
  const offered = new Set(verified.map((option) => option.hostname))
  const ready = readyHostnames
    .filter((hostname) => !takenElsewhere(hostname) && !offered.has(hostname))
    .map((hostname) => ({ value: hostname, hostname }))
  return [...verified, ...ready]
}

/** The option a section's current hostname is, and the name in front of it. */
function currentChoice(
  current: string | undefined,
  options: readonly DomainOption[]
): { value: string; prefix?: string } | null {
  if (!current) return null
  for (const option of options) {
    if (option.domain && current.endsWith(`.${option.domain}`)) {
      return { value: option.value, prefix: current.slice(0, -option.domain.length - 1) }
    }
    if (!option.domain && option.hostname === current) return { value: option.value }
  }
  return { value: OTHER }
}

/** The zone a hostname sits in, as far as a name can say: everything after its first label. */
function zoneOfHost(hostname: string): string | null {
  const dot = hostname.indexOf('.')
  const zone = dot > 0 ? hostname.slice(dot + 1) : ''
  return zone.includes('.') ? zone : null
}

/** The other sections' hostnames. */
function siblingHosts(section: PortalSection, map: SectionDomainMap): string[] {
  return PORTAL_SECTIONS.flatMap((other) =>
    other !== section && map[other] ? [map[other].hostname] : []
  )
}

/** The Verified domain to start on: the one the other sections already use, else the first. */
function preferredVerified(
  section: PortalSection,
  map: SectionDomainMap,
  options: readonly DomainOption[]
): DomainOption | undefined {
  const verified = options.filter((option) => option.domain)
  const siblings = siblingHosts(section, map)
  return (
    verified.find((option) => siblings.some((host) => host.endsWith(`.${option.domain}`))) ??
    verified[0]
  )
}

/** A hostname on the zone a sibling section already uses, when it is free. */
function siblingSuggestion(
  section: PortalSection,
  map: SectionDomainMap,
  primaryHost: string | null
): string {
  for (const host of siblingHosts(section, map)) {
    const zone = zoneOfHost(host)
    if (!zone) continue
    const hostname = `${DEFAULT_PREFIX[section]}.${zone}`
    if (sectionOfHost(hostname, map) === null && hostname !== primaryHost) return hostname
  }
  return ''
}

/** The hostname a section's free field starts with. */
function startValue(
  section: PortalSection,
  map: SectionDomainMap,
  primaryHost: string | null,
  suffix: string | undefined
): string {
  const current = map[section]?.hostname
  if (suffix) {
    if (current?.endsWith(`.${suffix}`)) return current.slice(0, -suffix.length - 1)
    return DEFAULT_PREFIX[section]
  }
  return current ?? siblingSuggestion(section, map, primaryHost)
}

/** The longest of the zones a hostname sits under, or null. */
function zoneFor(hostname: string, zones: readonly string[]): string | null {
  const under = zones.filter((zone) => hostname === zone || hostname.endsWith(`.${zone}`))
  return under.sort((a, b) => b.length - a.length)[0] ?? null
}

/** Record names relative to the zone, as most DNS hosts take them (`@` for the zone itself). */
function relativeTo(records: DnsRecordRow[], zone: string | null): DnsRecordRow[] {
  if (!zone) return records
  return records.map((record) => {
    if (record.name === zone) return { ...record, name: '@' }
    if (record.name.endsWith(`.${zone}`)) {
      return { ...record, name: record.name.slice(0, -zone.length - 1) }
    }
    return record
  })
}

/** The DNS step: the hostname saved, its records and what the last Verify found. */
interface DnsStep {
  section: PortalSection
  hostname: string
  entry: SectionDomain
  /** The zone the records are named in, or null to name them in full. */
  zone: string | null
  check?: CheckResult
  /** Cloud: the records the control plane asks for; null when they could not be read. */
  cloudRecords?: DnsRecordRow[] | null
  /** What the last Verify found; empty while none has, or one is running. */
  outcome: string
}

/** A Cloud hostname's records, or null when they cannot be read. */
async function readRecords(
  load: ((hostname: string) => Promise<DnsRecordRow[]>) | undefined,
  hostname: string
): Promise<DnsRecordRow[] | null> {
  if (!load) return null
  return load(hostname).catch(() => null)
}

/** What a Verify found, in the words the Custom domains card uses. */
function outcomeOf(intl: IntlShape, entry: SectionDomain): string {
  const state = sectionDomainState(entry)
  if (state === 'verified') return intl.formatMessage(SECTION_WORDS.verifiedNote)
  if (state === 'not-answering') {
    return sectionNotAnswering(intl, entry) ?? intl.formatMessage(SECTION_WORDS.pendingNote)
  }
  return intl.formatMessage(SECTION_WORDS.pendingNote)
}

/** What is said under a field: an error it points at, or a quiet note. */
interface FieldMessage {
  text: string
  tone: 'error' | 'note'
}

function FieldError({ message }: { message: FieldMessage | null }) {
  if (!message) return null
  if (message.tone === 'note') {
    return (
      <p role="status" className="text-[13px] text-muted-foreground">
        {message.text}
      </p>
    )
  }
  return (
    <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
      {message.text}
    </p>
  )
}

function SectionDomainForm({
  initial,
  changing,
  cloud,
  sections,
  map,
  primaryHost,
  readyHostnames,
  cloudHostnames = [],
  cloudDomainsUnavailable = false,
  suffix,
  loadVerifiedDomains,
  loadCloudRecords,
  onSaved,
  onClose,
  onMakePrimary,
  onAddDomain,
  onAddVerifiedDomain,
}: SectionDomainDialogProps & { changing: boolean }) {
  const intl = useIntl()
  const [usedFor, setUsedFor] = useState<CustomDomainUsedFor | null>(initial)
  const [typed, setTyped] = useState(() =>
    initial && initial !== 'portal' ? startValue(initial, map, primaryHost, suffix) : ''
  )
  // Null until the admin picks: the start follows the options once they load.
  const [choice, setChoice] = useState<string | null>(null)
  const [prefix, setPrefix] = useState<string | null>(null)
  const [picked, setPicked] = useState<string>('')
  const [message, setMessage] = useState<FieldMessage | null>(null)
  const setError = (text: string | null) => setMessage(text ? { text, tone: 'error' } : null)
  // Only an error marks a field invalid; a note does not.
  const error = message?.tone === 'error' ? message.text : null
  const [saving, setSaving] = useState(false)
  const [dns, setDns] = useState<DnsStep | null>(null)
  // Cloud: hostnames this dialog has added as custom domains, so a retry never adds one twice.
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set())
  // A domain's page names the domain itself, so it asks for no other.
  const verifiedDomains = useVerifiedDomains(suffix ? undefined : loadVerifiedDomains)

  const choose = (next: CustomDomainUsedFor) => {
    setUsedFor(next)
    setError(null)
    setTyped(next === 'portal' ? '' : startValue(next, map, primaryHost, suffix))
    setChoice(null)
    setPrefix(null)
    setPicked('')
  }

  // Portal: a ready custom domain no section has.
  const portalChoices =
    cloud && usedFor === 'portal'
      ? readyHostnames.filter((hostname) => sectionOfHost(hostname, map) === null)
      : []

  const section = usedFor && usedFor !== 'portal' ? usedFor : null
  const loading = !!section && !suffix && verifiedDomains === undefined
  const options =
    section && !suffix
      ? domainOptions({
          section,
          map,
          primaryHost,
          verifiedDomains: verifiedDomains ?? [],
          readyHostnames: cloud ? readyHostnames : [],
        })
      : []
  const readySet = new Set(cloud ? readyHostnames : [])
  // No Verified domain to build on: send a viewer who may add one there first.
  const emptyState =
    !!section && options.length === 0 && Array.isArray(verifiedDomains) && !!onAddVerifiedDomain
  const current = section ? currentChoice(map[section]?.hostname, options) : null
  const startChoice = (() => {
    if (!section || suffix) return OTHER
    if (current) return current.value
    if (options.length === 0) return emptyState ? '' : OTHER
    return preferredVerified(section, map, options)?.value ?? ''
  })()
  const chosen = choice ?? startChoice
  const chosenOption = options.find((option) => option.value === chosen)
  const startPrefix = current?.prefix ?? (section ? DEFAULT_PREFIX[section] : '')
  const prefixValue = prefix ?? startPrefix

  const freeHostname = (): string | null => {
    if (suffix) return webAddressOn(typed, suffix)
    const value = typed.trim().toLowerCase()
    return value || null
  }

  const sectionHostname = (): string | null => {
    if (chosen === OTHER) return freeHostname()
    if (!chosenOption) return null
    // In front of a Verified domain a name is needed; the bare domain is under Another domain.
    if (chosenOption.domain) {
      return prefixValue.trim() ? webAddressOn(prefixValue, chosenOption.domain) : null
    }
    return chosenOption.hostname
  }

  // Change: a verified hostname saved as it is would change nothing.
  const currentEntry = section ? map[section] : undefined
  const unchanged =
    changing &&
    !!currentEntry &&
    sectionDomainState(currentEntry) === 'verified' &&
    sectionHostname() === currentEntry.hostname

  // Change: a hostname still waiting on DNS, kept as it is, only needs its record shown again.
  const showRecord =
    changing &&
    !!currentEntry &&
    sectionDomainState(currentEntry) !== 'verified' &&
    sectionHostname() === currentEntry.hostname

  const unreadable = cloud && cloudDomainsUnavailable
  const canSave =
    !unreadable &&
    (usedFor === 'portal'
      ? !!picked
      : !loading && !unchanged && (chosen === OTHER ? !!typed.trim() : !!chosenOption))

  /** The DNS step for a hostname the section has, with the zone and records it is shown in. */
  const openDns = async (section: PortalSection, hostname: string, entry: SectionDomain) => {
    setDns({
      section,
      hostname,
      entry,
      zone: suffix ?? zoneFor(hostname, verifiedDomains ?? []),
      cloudRecords: cloud ? await readRecords(loadCloudRecords, hostname) : undefined,
      outcome: '',
    })
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!usedFor || !canSave) return
    if (usedFor === 'portal') {
      onMakePrimary?.(picked)
      onClose()
      return
    }
    const hostname = sectionHostname()
    if (!hostname) {
      setError(intl.formatMessage(SECTION_WORDS.notAName))
      return
    }
    setError(null)
    if (showRecord && currentEntry) {
      await openDns(usedFor, hostname, currentEntry)
      return
    }
    setSaving(true)
    const label = usedForName(intl, usedFor)
    let wasAdded = added.has(hostname)
    try {
      // Cloud: a hostname the control plane does not route yet is added as a custom domain first.
      const known = wasAdded || [...readyHostnames, ...cloudHostnames].includes(hostname)
      if (cloud && !known) {
        try {
          await mutateCloudCustomDomainFn({ data: { action: 'add', hostname } })
        } catch (err) {
          setError(
            errorText(
              err,
              intl.formatMessage({
                id: 'admin.settings.domains.sectionDomainDialog.addFailed',
                defaultMessage: "Couldn't add the custom domain.",
              })
            )
          )
          return
        }
        wasAdded = true
        setAdded((prev) => new Set(prev).add(hostname))
        // The cards behind show the new custom domain now, whatever the section step does.
        onSaved()
      }
      let result: Awaited<ReturnType<typeof setSectionDomainFn>>
      try {
        result = await setSectionDomainFn({ data: { section: usedFor, hostname } })
      } catch (err) {
        // Added, but the section step did not answer: the add stands, so Save again only sets it.
        if (wasAdded) {
          setMessage({
            text: intl.formatMessage(
              {
                id: 'admin.settings.domains.sectionDomainDialog.addedSelectSave',
                defaultMessage: '{hostname} is added. Select Save to use it for {section}.',
              },
              { hostname, section: label }
            ),
            tone: 'note',
          })
        } else {
          setError(
            errorText(
              err,
              intl.formatMessage({
                id: 'admin.settings.domains.sectionDomainDialog.saveFailed',
                defaultMessage: "Couldn't save the custom domain.",
              })
            )
          )
        }
        return
      }
      if (!result.ok) {
        // A refusal comes back as a value with a code this page words.
        const refusal = sectionDomainRefusalText(intl, result, hostname)
        setError(
          wasAdded
            ? intl.formatMessage(
                {
                  id: 'admin.settings.domains.sectionDomainDialog.wasAdded',
                  defaultMessage: '{hostname} was added. {refusal}',
                },
                { hostname, refusal }
              )
            : refusal
        )
        return
      }
      onSaved()
      const entry = result.sectionDomains[usedFor]
      if (!entry || entry.verifiedAt) {
        onClose()
        return
      }
      await openDns(usedFor, hostname, entry)
    } finally {
      setSaving(false)
    }
  }

  if (dns) {
    return (
      <PointDns
        step={dns}
        cloud={cloud}
        primaryHost={primaryHost}
        loadCloudRecords={loadCloudRecords}
        onStep={setDns}
        onChecked={onSaved}
        onDone={onClose}
      />
    )
  }

  const tiles = [
    ...(cloud
      ? [
          {
            value: 'portal' as const,
            title: usedForName(intl, 'portal'),
            description: intl.formatMessage({
              id: 'admin.settings.domains.sectionDomainDialog.primaryDomain',
              defaultMessage: 'Primary domain',
            }),
          },
        ]
      : []),
    ...sections.map((value) => ({
      value,
      title: usedForName(intl, value),
      description: map[value]?.hostname,
      // Its row's Change edits a domain a section has already.
      disabled: !!map[value],
    })),
  ]

  const choiceItems = [
    ...options.map((option) => ({
      value: option.value,
      // The tile picks the domain; the field under it picks the name.
      title: option.domain ?? option.hostname,
      description:
        readySet.has(option.hostname) && !option.domain
          ? intl.formatMessage({
              id: 'admin.settings.domains.sectionDomainDialog.ready',
              defaultMessage: 'Ready',
            })
          : undefined,
    })),
    { value: OTHER, title: intl.formatMessage(SECTION_WORDS.anotherDomain) },
  ]
  const asSelect = choiceItems.length > MAX_DOMAIN_TILES
  const single = options.length === 1 && !!options[0].domain
  const showChoices = !!section && !suffix && options.length > 0
  const showingEmptyState =
    !!section && !loading && !suffix && !showChoices && emptyState && chosen !== OTHER

  const pickChoice = (next: string) => {
    setChoice(next)
    setPrefix(null)
    setError(null)
  }

  const invalid = (describedBy?: string) => ({
    'aria-invalid': error ? true : undefined,
    'aria-describedby':
      [describedBy, error ? ERROR_ID : null].filter(Boolean).join(' ') || undefined,
  })

  const prefixField = (domain: string) => (
    <div className="space-y-2">
      <SuffixField
        id="section-domain-prefix"
        value={prefixValue}
        suffix={`.${domain}`}
        label={intl.formatMessage(
          {
            id: 'admin.settings.domains.sectionDomainDialog.nameInFront',
            defaultMessage: 'Name in front of {domain}',
          },
          { domain }
        )}
        disabled={saving}
        invalid={invalid}
        onChange={(value) => {
          setPrefix(value)
          setError(null)
        }}
      />
      <FieldError message={message} />
    </div>
  )

  /** The free field. Named Domain where nothing else is; Hostname under a list named Domain. */
  const freeField = (named: 'Domain' | 'Hostname' | 'labelled') =>
    section && (
      <div className="space-y-2">
        {suffix ? (
          <SuffixField
            id="section-domain-hostname"
            value={typed}
            suffix={`.${suffix}`}
            label={intl.formatMessage(
              {
                id: 'admin.settings.domains.sectionDomainDialog.nameInFront',
                defaultMessage: 'Name in front of {domain}',
              },
              { domain: suffix }
            )}
            disabled={saving}
            invalid={invalid}
            onChange={(value) => {
              setTyped(value)
              setError(null)
            }}
          />
        ) : (
          <Input
            id="section-domain-hostname"
            aria-label={
              named === 'labelled'
                ? undefined
                : named === 'Domain'
                  ? intl.formatMessage({
                      id: 'admin.settings.domains.sectionDomainDialog.domain',
                      defaultMessage: 'Domain',
                    })
                  : intl.formatMessage({
                      id: 'admin.settings.domains.sectionDomainDialog.hostname',
                      defaultMessage: 'Hostname',
                    })
            }
            aria-labelledby={named === 'labelled' ? DOMAIN_HEADING : undefined}
            value={typed}
            placeholder={`${DEFAULT_PREFIX[section]}.example.com`}
            onChange={(e) => {
              setTyped(e.target.value)
              setError(null)
            }}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={saving}
            {...invalid()}
          />
        )}
        <FieldError message={message} />
      </div>
    )

  const textLink = (label: string, onClick: () => void) => (
    <button type="button" className={`${INLINE_LINK} text-[13px]`} onClick={onClick}>
      {label}
    </button>
  )

  const heading = (
    <p id={DOMAIN_HEADING} className="text-sm font-medium">
      <FormattedMessage
        id="admin.settings.domains.sectionDomainDialog.domain"
        defaultMessage="Domain"
      />
    </p>
  )

  let domainBlock: ReactNode = null
  if (section && loading) {
    domainBlock = (
      <div className="space-y-2" aria-busy="true">
        {heading}
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    )
  } else if (section && suffix) {
    domainBlock = (
      <div className="space-y-2">
        {heading}
        {freeField('labelled')}
      </div>
    )
  } else if (section && single) {
    // One Verified domain and nothing else to pick: its name field alone.
    const only = options[0]
    domainBlock = (
      <div className="space-y-2">
        {heading}
        {chosen === OTHER ? (
          <>
            {freeField('labelled')}
            {textLink(
              intl.formatMessage(
                {
                  id: 'admin.settings.domains.sectionDomainDialog.useHostname',
                  defaultMessage: 'Use {hostname}',
                },
                { hostname: only.hostname }
              ),
              () => pickChoice(only.value)
            )}
          </>
        ) : (
          <>
            {prefixField(only.domain ?? '')}
            {textLink(intl.formatMessage(SECTION_WORDS.anotherDomain), () => pickChoice(OTHER))}
          </>
        )}
      </div>
    )
  } else if (section && showChoices) {
    const fieldFor = (value: string) => {
      if (value !== chosen) return null
      if (chosenOption?.domain && value === chosenOption.value) {
        return <div className="ps-10">{prefixField(chosenOption.domain)}</div>
      }
      if (value === OTHER) return <div className="ps-10">{freeField('Hostname')}</div>
      return null
    }
    domainBlock = (
      <div className="space-y-2">
        {heading}
        {asSelect ? (
          <>
            <Select value={chosen || null} onValueChange={(next) => pickChoice(String(next))}>
              <SelectTrigger aria-labelledby={DOMAIN_HEADING} className="w-full" disabled={saving}>
                <SelectValue
                  placeholder={intl.formatMessage({
                    id: 'admin.settings.domains.sectionDomainDialog.chooseADomain',
                    defaultMessage: 'Choose a domain',
                  })}
                />
              </SelectTrigger>
              <SelectContent>
                {choiceItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {chosenOption?.domain && prefixField(chosenOption.domain)}
            {chosen === OTHER && freeField('Hostname')}
          </>
        ) : (
          <div data-slot="domain-choices">
            <VisibilityTiles
              name="domain"
              value={chosen}
              onChange={pickChoice}
              options={choiceItems}
              disabled={saving}
              aria-labelledby={DOMAIN_HEADING}
              renderAfter={fieldFor}
            />
          </div>
        )}
        {/* A refusal for a ready custom domain, which has no field of its own. */}
        {chosenOption && !chosenOption.domain && <FieldError message={message} />}
      </div>
    )
  } else if (showingEmptyState && section) {
    domainBlock = (
      <div className="space-y-2">
        {heading}
        <NoVerifiedDomains
          onAddDomain={() => {
            onClose()
            onAddVerifiedDomain?.(section)
          }}
        />
        {textLink(
          intl.formatMessage({
            id: 'admin.settings.domains.sectionDomainDialog.typeADomain',
            defaultMessage: 'Type a domain',
          }),
          () => pickChoice(OTHER)
        )}
      </div>
    )
  } else if (section) {
    domainBlock = (
      <div className="space-y-2">
        {heading}
        {freeField('labelled')}
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
      <div
        data-slot="section-domain-body"
        className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 py-1"
      >
        {unreadable && (
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage(DOMAIN_WORDS.customDomainsUnreadable)}
          </p>
        )}
        {changing && initial ? (
          <div
            data-slot="used-for-detail"
            className="flex items-center justify-between gap-4 text-sm"
          >
            <span className="text-muted-foreground">
              <FormattedMessage
                id="admin.settings.domains.sectionDomainDialog.usedFor"
                defaultMessage="Used for"
              />
            </span>
            <span className="font-medium">{usedForName(intl, initial)}</span>
          </div>
        ) : (
          <div className="space-y-2">
            <p id={USED_FOR_HEADING} className="text-sm font-medium">
              <FormattedMessage
                id="admin.settings.domains.sectionDomainDialog.usedFor2"
                defaultMessage="Used for"
              />
            </p>
            <div data-slot="used-for-tiles">
              <VisibilityTiles
                name="used-for"
                value={usedFor ?? ''}
                onChange={(next) => choose(next as CustomDomainUsedFor)}
                options={tiles}
                disabled={saving}
                aria-labelledby={USED_FOR_HEADING}
                truncateDescriptions
                className="grid-cols-2"
              />
            </div>
          </div>
        )}

        {usedFor === 'portal' && (
          <div className="space-y-2">
            {portalChoices.length > 0 ? (
              <>
                {heading}
                <VisibilityTiles
                  name="hostname"
                  value={picked}
                  onChange={setPicked}
                  options={portalChoices.map((hostname) => ({ value: hostname, title: hostname }))}
                  disabled={saving}
                  aria-labelledby={DOMAIN_HEADING}
                />
              </>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.domains.sectionDomainDialog.noCustomDomainsReady"
                  defaultMessage="No custom domains ready yet."
                />
              </p>
            )}
            {onAddDomain &&
              textLink(
                intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.addDomain',
                  defaultMessage: 'Add domain',
                }),
                () => {
                  onClose()
                  onAddDomain()
                }
              )}
          </div>
        )}

        {domainBlock}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          <FormattedMessage
            id="admin.settings.domains.sectionDomainDialog.cancel"
            defaultMessage="Cancel"
          />
        </Button>
        {/* Nothing to save while the empty state asks for a domain first. */}
        {usedFor && !showingEmptyState && (
          <Button type="submit" disabled={saving || !canSave}>
            {showRecord
              ? intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.showDnsRecord',
                  defaultMessage: 'Show DNS record',
                })
              : intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.save',
                  defaultMessage: 'Save',
                })}
          </Button>
        )}
      </DialogFooter>
    </form>
  )
}

/**
 * After Save: the hostname and its state, the record to add, Verify to check
 * it now and Verify later. Closing early is fine; the card's row keeps its
 * Verify. Once verified, only the hostname, its badge and Done remain.
 */
function PointDns({
  step,
  cloud,
  primaryHost,
  loadCloudRecords,
  onStep,
  onChecked,
  onDone,
}: {
  step: DnsStep
  cloud: boolean
  primaryHost: string | null
  loadCloudRecords?: (hostname: string) => Promise<DnsRecordRow[]>
  onStep: (step: DnsStep) => void
  onChecked: () => void
  onDone: () => void
}) {
  const intl = useIntl()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const verifyRef = useRef<HTMLButtonElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const state = sectionDomainState(step.entry)
  const verified = state === 'verified'
  const records = relativeTo(
    cloud
      ? (step.cloudRecords ?? [])
      : primaryHost
        ? [cnameRecord(step.entry, primaryHost, step.check, intl)]
        : [],
    step.zone
  )

  // The next thing to do: Verify, once the record is in; Done, once it is verified.
  useEffect(() => {
    if (verified) doneRef.current?.focus()
    else verifyRef.current?.focus()
  }, [verified])

  const verify = async () => {
    setError(null)
    setBusy(true)
    onStep({ ...step, outcome: '' })
    try {
      // Cloud: ask the control plane to look again first, as the Domain verification card does.
      if (cloud) {
        await mutateCloudCustomDomainFn({ data: { action: 'refresh', hostname: step.hostname } })
      }
      const result = await verifySectionDomainFn({ data: { section: step.section } })
      if (!result.ok) {
        setError(sectionDomainRefusalText(intl, result, step.hostname))
        return
      }
      const entry = result.sectionDomains[step.section] ?? step.entry
      const cloudRecords = cloud
        ? ((await readRecords(loadCloudRecords, step.hostname)) ?? step.cloudRecords)
        : undefined
      onStep({
        ...step,
        entry,
        check: result.status ?? undefined,
        cloudRecords,
        outcome: outcomeOf(intl, entry),
      })
      onChecked()
    } catch (err) {
      setError(
        errorText(
          err,
          intl.formatMessage({
            id: 'admin.settings.domains.sectionDomainDialog.verifyFailed',
            defaultMessage: "Couldn't verify the custom domain.",
          })
        )
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div
        data-slot="section-domain-body"
        className="-mx-1 min-h-0 flex-1 space-y-3 overflow-y-auto px-1 py-1"
      >
        <div
          data-slot="point-dns-hostname"
          className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium"
        >
          <span className="min-w-0 break-all">{step.hostname}</span>
          <StateBadge state={STATE_BADGE[state]} />
        </div>
        {verified ? null : records.length > 0 ? (
          <>
            <p className="text-sm">
              {step.zone
                ? intl.formatMessage(
                    {
                      id: 'admin.settings.domains.sectionDomainDialog.addRecordsZone',
                      defaultMessage:
                        '{count, plural, one {Add this record where you manage DNS for {zone}, then select Verify.} other {Add these records where you manage DNS for {zone}, then select Verify.}}',
                    },
                    { count: records.length, zone: step.zone }
                  )
                : intl.formatMessage(
                    {
                      id: 'admin.settings.domains.sectionDomainDialog.addRecordsHost',
                      defaultMessage:
                        '{count, plural, one {Add this record at your DNS host, then select Verify.} other {Add these records at your DNS host, then select Verify.}}',
                    },
                    { count: records.length }
                  )}
            </p>
            <DnsRecordTable records={records} hideLabels={records.length === 1} />
            {!step.zone && (
              <p className="text-xs text-muted-foreground">{intl.formatMessage(FULL_NAMES_NOTE)}</p>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            {intl.formatMessage(
              cloud ? SECTION_WORDS.noRecordCloud : SECTION_WORDS.noRecordSelfHosted
            )}
          </p>
        )}
        {/* Always mounted, so a result is announced; once verified the badge says it on screen. */}
        <p
          role="status"
          aria-live="polite"
          className={verified ? 'sr-only' : 'text-[13px] text-muted-foreground'}
        >
          {step.outcome}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      {/* On a phone the footer stacks in reverse, so the last button here is the top one. */}
      <DialogFooter>
        <Button
          ref={doneRef}
          type="button"
          variant={verified ? 'default' : 'outline'}
          onClick={onDone}
          disabled={busy}
        >
          {verified
            ? intl.formatMessage({
                id: 'admin.settings.domains.sectionDomainDialog.done',
                defaultMessage: 'Done',
              })
            : intl.formatMessage({
                id: 'admin.settings.domains.sectionDomainDialog.verifyLater',
                defaultMessage: 'Verify later',
              })}
        </Button>
        {!verified && (
          <Button
            ref={verifyRef}
            type="button"
            onClick={() => void verify()}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy
              ? intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.verifying',
                  defaultMessage: 'Verifying…',
                })
              : intl.formatMessage({
                  id: 'admin.settings.domains.sectionDomainDialog.verify',
                  defaultMessage: 'Verify',
                })}
          </Button>
        )}
      </DialogFooter>
    </div>
  )
}
