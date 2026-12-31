// @vitest-environment happy-dom
/**
 * A custom domain goes live only after the workspace proves it controls the
 * hostname's DNS, so the card must show both records a pending domain needs:
 * the CNAME that routes traffic and the TXT record that proves ownership.
 */
import { renderInEnglish } from '@/test/english-intl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { DomainsCard, hostnameRecords } from '../domains-cards'
import { DOMAIN_VERIFICATION_ANCHOR } from '@/lib/shared/domains-permissions'
import { FULL_NAMES_NOTE } from '@/components/shared/dns-record-table'
import type { CustomDomainInstruction } from '@/lib/server/control-plane/client'
import type { ShownProofSource } from '@/lib/shared/domain-proof'

afterEach(cleanup)

function renderCard(
  domains: (CustomDomainInstruction & { provenBy?: ShownProofSource | null })[],
  usedBySection?: (hostname: string) => boolean
) {
  return renderInEnglish(
    <DomainsCard
      usedBySection={usedBySection}
      entitled
      domains={domains}
      hostname=""
      pending={false}
      error={null}
      onHostnameChange={vi.fn()}
      onAdd={vi.fn()}
      onRefresh={vi.fn()}
      onMakePrimary={vi.fn()}
      onRemove={vi.fn()}
    />
  )
}

const base = {
  hostname: 'feedback.example.com',
  isPrimary: false,
  cnameTarget: 'edge.example.net',
} as const

describe('<DomainsCard>', () => {
  it('says when the custom domains could not be read, and adds none until they are', () => {
    renderInEnglish(
      <DomainsCard
        entitled
        domains={[]}
        domainsUnavailable
        hostname="help.example.com"
        pending={false}
        error={null}
        onHostnameChange={vi.fn()}
        onAdd={vi.fn()}
        onRefresh={vi.fn()}
        onMakePrimary={vi.fn()}
        onRemove={vi.fn()}
      />
    )
    expect(screen.getByRole('alert').textContent).toBe(
      "Couldn't load your custom domains. Try again."
    )
    expect((screen.getByRole('button', { name: 'Add domain' }) as HTMLButtonElement).disabled).toBe(
      true
    )
  })

  it('offers Make primary for a ready domain no section uses, and never for one a section uses', () => {
    const ready = (hostname: string) =>
      ({ ...base, hostname, readiness: 'ready', ownershipTxt: null }) as CustomDomainInstruction
    renderCard(
      [ready('feedback.example.com'), ready('help.example.com')],
      (hostname) => hostname === 'help.example.com'
    )
    expect(screen.getAllByRole('button', { name: 'Make primary' })).toHaveLength(1)
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]!.textContent).toContain('Make primary')
    expect(rows[1]!.textContent).not.toContain('Make primary')
  })

  it('carries the anchor Add a new domain lands on', () => {
    const { container } = renderCard([])
    expect(container.querySelector(`section#${DOMAIN_VERIFICATION_ANCHOR}`)).not.toBeNull()
  })

  it('shows the ownership TXT record next to the CNAME for a pending domain', () => {
    renderCard([
      {
        ...base,
        readiness: 'pending',
        ownershipTxt: null,
        ownershipProof: {
          name: '_quackback-challenge.feedback.example.com',
          value: 'proof-token-1',
        },
      } as CustomDomainInstruction,
    ])
    expect(screen.getByText('edge.example.net')).toBeTruthy()
    expect(screen.getByText('_quackback-challenge.feedback.example.com')).toBeTruthy()
    expect(screen.getByText('proof-token-1')).toBeTruthy()
  })

  it('asks for no TXT record once ownership is verified', () => {
    renderCard([
      {
        ...base,
        readiness: 'pending',
        ownershipTxt: null,
        ownershipProof: null,
      } as CustomDomainInstruction,
    ])
    expect(screen.getByText('edge.example.net')).toBeTruthy()
    expect(screen.queryByText(/TXT record/i)).toBeNull()
  })

  it('never shows the hosting provider validation record', () => {
    renderCard([
      {
        ...base,
        readiness: 'pending',
        ownershipTxt: {
          name: '_provider-validation.feedback.example.com',
          value: 'provider-token',
        },
        ownershipProof: null,
      } as CustomDomainInstruction,
    ])
    expect(screen.queryByText(/provider-token/)).toBeNull()
    expect(screen.queryByText(/TXT record/i)).toBeNull()
  })

  it("lists a pending hostname's records as waiting, with no fix yet", () => {
    renderCard([
      {
        ...base,
        readiness: 'pending',
        ownershipTxt: null,
        ownershipProof: { name: '_quackback-challenge.feedback.example.com', value: 'proof-1' },
      } as CustomDomainInstruction,
    ])
    const rows = [...document.querySelectorAll('[data-slot="dns-record"]')]
    expect(rows.map((r) => r.textContent)).toEqual([
      'Waiting: Routingfeedback.example.comCNAMEedge.example.net',
      'Waiting: Verification_quackback-challenge.feedback.example.comTXTproof-1',
    ])
    expect(document.querySelectorAll('[data-slot="dns-record-fix"]')).toHaveLength(0)
    // The hostname's zone is not known, so names are shown in full and the card says so.
    expect(screen.getByText(FULL_NAMES_NOTE.defaultMessage)).toBeTruthy()
  })

  it('explains a failed hostname once, under its last record', () => {
    renderCard([
      {
        ...base,
        readiness: 'failed',
        ownershipTxt: null,
        ownershipProof: { name: '_quackback-challenge.feedback.example.com', value: 'proof-1' },
      } as CustomDomainInstruction,
    ])
    const rows = [...document.querySelectorAll('[data-slot="dns-record"]')]
    expect(rows.every((r) => r.textContent?.startsWith('Needs a fix:'))).toBe(true)
    const fixes = document.querySelectorAll('[data-slot="dns-record-fix"]')
    expect(fixes).toHaveLength(1)
    expect(rows[1]!.nextElementSibling).toBe(fixes[0])
  })

  /** A pending hostname the operator still sends a challenge record for. */
  const challenged = (provenBy: ShownProofSource | null) => ({
    ...base,
    readiness: 'pending' as const,
    updatedAt: '2026-10-01T12:00:00.000Z',
    ownershipTxt: null,
    ownershipProof: { name: '_quackback-challenge.feedback.example.com', value: 'proof-1' },
    provenBy,
  })

  /** A hostname whose ownership the operator accepted through a proven zone. */
  const accepted = (provenBy: ShownProofSource) => ({
    ...base,
    readiness: 'pending' as const,
    updatedAt: '2026-10-01T12:00:00.000Z',
    ownershipTxt: null,
    ownershipProof: null,
    ownership: 'proven-zone' as const,
    routing: 'pending' as const,
    ownershipVerified: true,
    provenBy,
  })

  const rowTexts = () =>
    [...document.querySelectorAll('[data-slot="dns-record"]')].map((r) => r.textContent)

  it('shows each record its own state when routing is ready but ownership is not', () => {
    renderCard([{ ...challenged(null), routing: 'ready', ownershipVerified: false }])
    expect(rowTexts()).toEqual([
      'Found: Routingfeedback.example.comCNAMEedge.example.net',
      'Waiting: Verification_quackback-challenge.feedback.example.comTXTproof-1',
    ])
    expect(screen.queryByText(/Already verified/)).toBeNull()
  })

  it('keeps asking for the challenge record while ownership is not accepted', () => {
    renderCard([challenged('email-sending')])
    expect(rowTexts()).toEqual([
      'Waiting: Routingfeedback.example.comCNAMEedge.example.net',
      'Waiting: Verification_quackback-challenge.feedback.example.comTXTproof-1',
    ])
  })

  it('says how ownership was accepted and waits only on routing', () => {
    renderCard([accepted('email-sending')])
    expect(rowTexts()).toEqual(['Waiting: Routingfeedback.example.comCNAMEedge.example.net'])
    expect(screen.getByText('Already verified through email sending')).toBeTruthy()
  })

  it('says only that the workspace proved it when the viewer may not see the source', () => {
    renderCard([accepted('workspace')])
    expect(screen.getByText('Already verified by this workspace')).toBeTruthy()
    expect(screen.queryByText(/email sending|single sign-on/)).toBeNull()
  })

  it('follows overall readiness for every row when the operator sends no per-record state', () => {
    renderCard([challenged(null)])
    expect(rowTexts()).toEqual([
      'Waiting: Routingfeedback.example.comCNAMEedge.example.net',
      'Waiting: Verification_quackback-challenge.feedback.example.comTXTproof-1',
    ])
    cleanup()
    renderCard([{ ...challenged(null), readiness: 'failed' }])
    expect(rowTexts().every((t) => t?.startsWith('Needs a fix:'))).toBe(true)
  })

  it('explains a failure only under a record that is not found', () => {
    renderCard([
      { ...challenged(null), readiness: 'failed', routing: 'ready', ownershipVerified: false },
    ])
    const rows = [...document.querySelectorAll('[data-slot="dns-record"]')]
    expect(rows.map((r) => r.textContent?.split(':')[0])).toEqual(['Found', 'Needs a fix'])
    const fixes = document.querySelectorAll('[data-slot="dns-record-fix"]')
    expect(fixes).toHaveLength(1)
    expect(rows[1]!.nextElementSibling).toBe(fixes[0])
  })

  it('explains a failed route under the routing record once ownership is accepted', () => {
    renderCard([{ ...accepted('email-sending'), readiness: 'failed', routing: 'failed' }])
    const rows = [...document.querySelectorAll('[data-slot="dns-record"]')]
    expect(rows.map((r) => r.textContent?.split(':')[0])).toEqual(['Needs a fix'])
    expect(document.querySelectorAll('[data-slot="dns-record-fix"]')).toHaveLength(1)
  })

  it('asks for the challenge record as before when nothing covers the hostname', () => {
    renderCard([challenged(null)])
    expect(screen.getByText('proof-1')).toBeTruthy()
    expect(screen.queryByText(/Already verified/)).toBeNull()
  })

  it('calls the card Domain verification, the field Domain and the re-check Verify', () => {
    renderCard([challenged(null)])
    // Custom domains is the card above it, where each domain's use is set.
    expect(screen.getByText('Domain verification')).toBeTruthy()
    expect(screen.queryByText('Custom domains')).toBeNull()
    expect(screen.getByLabelText('Domain')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy()
    expect(screen.queryByText('Web addresses')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull()
  })

  it('says Pending while waiting and tells a failed domain to verify again', () => {
    renderCard([challenged(null)])
    expect(screen.getByText('Pending')).toBeTruthy()
    cleanup()
    renderCard([{ ...challenged(null), readiness: 'failed' }])
    expect(screen.getByText('Needs attention')).toBeTruthy()
    expect(
      screen.getByText("We couldn't confirm these records. Check each name and value, then verify.")
    ).toBeTruthy()
  })

  it('marks every record found for a ready hostname from an older operator', () => {
    const records = hostnameRecords({ ...challenged(null), readiness: 'ready' })
    expect(records.map((r) => [r.label, r.state])).toEqual([
      ['Routing', 'found'],
      ['Verification', 'found'],
    ])
  })

  it('treats a proven zone from an older operator as verified ownership', () => {
    renderCard([
      {
        ...challenged('email-sending'),
        ownership: 'proven-zone',
        ownershipSource: 'email-sending',
      },
    ])
    expect(rowTexts()).toEqual(['Waiting: Routingfeedback.example.comCNAMEedge.example.net'])
    expect(screen.queryByText('proof-1')).toBeNull()
    expect(screen.getByText('Already verified through email sending')).toBeTruthy()
  })

  it('names no hosting provider in its description', () => {
    renderCard([])
    expect(screen.queryByText(/cloud/i)).toBeNull()
    expect(
      screen.getByText('Add a domain here, then choose what it is used for under Custom domains.')
    ).toBeTruthy()
  })
})
