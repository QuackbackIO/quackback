// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import '@testing-library/jest-dom/vitest'
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/components/admin/upgrade', () => ({
  UpgradeNotice: () => <p>Custom domains are a Pro feature. Upgrade to Pro to enable it.</p>,
}))

import type { CustomDomainInstruction } from '@/lib/server/control-plane/client'

const { DomainsCard, QuackbackUrlCard } = await import('@/components/admin/settings/domains-cards')

const PENDING: CustomDomainInstruction = {
  hostname: 'feedback.acme.test',
  readiness: 'pending',
  isPrimary: false,
  updatedAt: '2026-08-15T12:00:00.000Z',
  cnameTarget: 'customers.quackback.co.uk',
  ownershipTxt: { name: '_cf-custom-hostname.feedback.acme.test', value: 'token-1' },
}

describe('domains card', () => {
  it('leaves the upgrade to the plan limits notice when the page shows it', () => {
    renderInEnglish(
      <DomainsCard
        entitled={false}
        pausedNoticeShown
        domains={[]}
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
    expect(screen.queryByText(/Custom domains are a Pro feature/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Hostname')).not.toBeInTheDocument()
  })

  it('locks add on a plan without the entitlement', () => {
    renderInEnglish(
      <DomainsCard
        entitled={false}
        domains={[]}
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
    expect(screen.getByText(/Custom domains are a Pro feature/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Hostname')).not.toBeInTheDocument()
  })

  it('shows DNS instructions and does not print a provider id', () => {
    const refresh = vi.fn()
    renderInEnglish(
      <DomainsCard
        entitled
        domains={[PENDING]}
        hostname=""
        pending={false}
        error={null}
        onHostnameChange={vi.fn()}
        onAdd={vi.fn()}
        onRefresh={refresh}
        onMakePrimary={vi.fn()}
        onRemove={vi.fn()}
      />
    )
    expect(screen.getAllByText('feedback.acme.test').length).toBeGreaterThan(0)
    expect(screen.getByText(/customers\.quackback\.co\.uk/)).toBeInTheDocument()
    expect(screen.queryByText(/_cf-custom-hostname/)).not.toBeInTheDocument()
    expect(screen.queryByText(/token-1/)).not.toBeInTheDocument()
    expect(screen.queryByText(/TXT/)).not.toBeInTheDocument()
    expect(screen.queryByText(/ch_/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    expect(refresh).toHaveBeenCalledWith('feedback.acme.test')
  })
})

describe('domains card badges', () => {
  const renderWith = (domains: CustomDomainInstruction[]) =>
    renderInEnglish(
      <DomainsCard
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

  it('shows no badge when ready and names the primary hostname', () => {
    renderWith([{ ...PENDING, readiness: 'ready', isPrimary: true }])
    expect(screen.getByText('Primary')).toBeInTheDocument()
    expect(screen.queryByText('Pending')).not.toBeInTheDocument()
    expect(screen.queryByText('Needs attention')).not.toBeInTheDocument()
    expect(screen.queryByText('Ready')).not.toBeInTheDocument()
  })

  it('says Pending while pending and Needs attention when failed', () => {
    renderWith([PENDING, { ...PENDING, hostname: 'portal.acme.test', readiness: 'failed' }])
    expect(screen.getByText('Pending')).toBeInTheDocument()
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(screen.queryByText('Primary')).not.toBeInTheDocument()
  })
})

describe('Workspace URL card', () => {
  it('does not prefill a generated host into the URL field', () => {
    renderInEnglish(
      <QuackbackUrlCard
        platformLabel=""
        domainSuffix="quackback.co.uk"
        pending={false}
        error={null}
        onPlatformLabelChange={vi.fn()}
        onSubmit={vi.fn()}
      />
    )
    expect(screen.getByLabelText('Workspace URL')).toHaveValue('')
    expect(screen.queryByDisplayValue(/ws-/)).not.toBeInTheDocument()
  })

  it('shows the suffix in the field and one save action, not preview or current lines', () => {
    const save = vi.fn()
    renderInEnglish(
      <QuackbackUrlCard
        platformLabel="ws-generated"
        domainSuffix="quackback.co.uk"
        pending={false}
        error={null}
        onPlatformLabelChange={vi.fn()}
        onSubmit={save}
      />
    )

    expect(screen.getByLabelText('Workspace URL')).toHaveValue('ws-generated')
    expect(screen.getByText('.quackback.co.uk')).toBeInTheDocument()
    expect(screen.queryByText(/Preview:/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Current:/)).not.toBeInTheDocument()
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0]!)
    expect(save).toHaveBeenCalledOnce()
  })
})
