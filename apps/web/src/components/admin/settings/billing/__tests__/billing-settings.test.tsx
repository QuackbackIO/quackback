// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'
import type { BillingCatalogue } from '@/lib/server/control-plane/client'
import type { BillingProjectionOverview } from '@/lib/server/domains/billing/projection-overview'
import { BillingPlansView, EmailsPausedNotice } from '../billing-settings'
import type { PlanLimitsPage } from '@/lib/server/domains/plan-limits/plan-limits.page'
import { overLimits } from './plan-limits-fixtures'

const catalogue: BillingCatalogue = {
  version: 1,
  currency: 'usd',
  annualDiscountMonths: 2,
  recommendedPlanId: 'pro',
  brandingRemoval: { monthlyCents: 5900, annualCents: 59000 },
  aiIncludedCentsPerMonth: { free: 0, pro: 1000, business: 3000, enterprise: 10000 },
  aiBlendedCentsPerMTok: 500,
  plans: [
    {
      id: 'free',
      name: 'Free',
      rank: 0,
      priceMonthlyCents: 0,
      priceYearlyCents: 0,
      billedPer: 'workspace',
      bestFor: 'For trying Quackback out',
      highlights: ['1 seat', 'Unlimited boards & posts'],
      recommended: false,
    },
    {
      id: 'pro',
      name: 'Pro',
      rank: 1,
      priceMonthlyCents: 3700,
      priceYearlyCents: 34800,
      billedPer: 'workspace',
      bestFor: 'For small teams getting started',
      highlights: ['Custom domain', 'Standard AI usage included'],
      recommended: false,
    },
    {
      id: 'business',
      name: 'Business',
      rank: 2,
      priceMonthlyCents: 7500,
      priceYearlyCents: 70800,
      billedPer: 'workspace',
      bestFor: 'For teams working the inbox daily',
      highlights: ['Workflows & SLAs', 'Higher AI usage'],
      recommended: true,
    },
    {
      id: 'enterprise',
      name: 'Enterprise',
      rank: 3,
      priceMonthlyCents: 12900,
      priceYearlyCents: 118800,
      billedPer: 'workspace',
      bestFor: 'For orgs with compliance needs',
      highlights: ['SSO (SAML & OIDC)', 'Maximum AI usage'],
      recommended: false,
    },
  ],
}

const paidOverview: BillingProjectionOverview = {
  plan: 'business',
  planName: 'Business',
  status: 'active',
  trialActive: false,
  trialExpiresAt: null,
  renewalAt: '2026-09-12T00:00:00.000Z',
  cancellationAt: null,
  canUpgrade: false,
  canManageBilling: true,
  purchasablePlans: [
    { id: 'pro', name: 'Pro' },
    { id: 'business', name: 'Business' },
    { id: 'enterprise', name: 'Enterprise' },
  ],
  seats: { used: 7, pending: 1, members: 6, limit: 20 },
  ai: { includedCents: 3000, usedCents: 2520, resetsAt: null },
  hideBranding: false,
}

/** A date as the viewer's own zone shows it, as the page formats it. */
function localDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

/** The plan card at the top of the page, found by the plan name in its heading. */
function currentPlanCard(planName: string): HTMLElement {
  const card = screen.getByRole('heading', { level: 2, name: planName }).closest('section')
  if (!card) throw new Error(`no plan card for ${planName}`)
  return card
}

function renderView(
  overrides: {
    overview?: BillingProjectionOverview
    catalogue?: BillingCatalogue | null
    usage?: Array<{ key: string; label: string; used: number; limit: number | null }>
    locale?: string
    messages?: Record<string, string>
    limits?: PlanLimitsPage | null
    canChangePlan?: boolean
    justResumed?: boolean
  } = {}
) {
  return render(
    <IntlProvider locale={overrides.locale ?? 'en'} messages={overrides.messages ?? {}}>
      <BillingPlansView
        overview={overrides.overview ?? paidOverview}
        catalogue={overrides.catalogue === undefined ? catalogue : overrides.catalogue}
        catalogueError={null}
        invoices={[
          {
            id: 'in_1',
            number: 'INV-1001',
            createdAt: '2026-08-14T00:00:00.000Z',
            amountCents: 288000,
            currency: 'usd',
            status: 'paid',
            hostedUrl: 'https://billing.example.com/invoice/in_1',
          },
        ]}
        invoicesError={null}
        usage={overrides.usage}
        limits={overrides.limits}
        canChangePlan={overrides.canChangePlan}
        justResumed={overrides.justResumed}
      />
    </IntlProvider>
  )
}

describe('BillingPlansView', () => {
  const scheduledDowngrade = {
    planId: 'pro' as const,
    billingPeriod: 'annual' as const,
    brandingRemoval: true,
    effectiveAt: '2031-04-18T12:00:00.000Z',
    revision: '48ec6861-9c03-44ae-8c0c-b9d857a86a87',
  }
  it('separates the current plan from the next one and confirms undo for the shown revision', async () => {
    renderView({ catalogue: { ...catalogue, scheduledDowngrade }, canChangePlan: true })
    expect(screen.getByText('Pro starts on Apr 18, 2031')).toBeInTheDocument()
    expect(screen.getByText(/Plan price/)).toHaveTextContent('$348.00/year')
    expect(screen.getByText(/Plan price/)).toHaveTextContent('$590.00/year')
    expect(screen.queryByText(/^Renews /)).toBeNull()
    const form = document.querySelector<HTMLInputElement>('input[value="keep-plan"]')!.form!
    expect(Object.fromEntries(new FormData(form))).toEqual({
      action: 'keep-plan',
      revision: scheduledDowngrade.revision,
    })
    const submit = vi.spyOn(form, 'requestSubmit').mockImplementation(() => {})
    fireEvent.click(screen.getByRole('button', { name: 'Keep Business' }))
    const confirm = await screen.findByRole('alertdialog')
    expect(confirm).toHaveTextContent('Cancel the downgrade to Pro?')
    expect(submit).not.toHaveBeenCalled()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep Business' }))
    expect(submit).toHaveBeenCalledOnce()
  })

  it('offers no keep-plan form without billing authority', () => {
    renderView({ catalogue: { ...catalogue, scheduledDowngrade }, canChangePlan: false })
    expect(screen.getByText(/Pro starts on/)).toBeInTheDocument()
    expect(document.querySelector('input[value="keep-plan"]')).toBeNull()
  })

  it('shows the trial end as the AI reset during a trial crossing a month', () => {
    renderView({
      overview: {
        ...paidOverview,
        status: null,
        trialActive: true,
        trialExpiresAt: '2026-11-08T09:00:00.000Z',
        ai: { ...paidOverview.ai!, resetsAt: '2026-11-08T09:00:00.000Z' },
      },
      usage: [{ key: 'emailsPerMonth', label: 'emails', used: 1840, limit: 10_000 }],
    })
    expect(screen.getByText(/Resets Nov 8/)).toBeInTheDocument()
    // Other meters keep their calendar reset.
    expect(screen.getByText(/Monthly meters reset/)).toBeInTheDocument()
  })

  it('localises the AI reset', () => {
    renderView({
      overview: {
        ...paidOverview,
        ai: { ...paidOverview.ai!, resetsAt: '2026-11-08T09:00:00.000Z' },
      },
      locale: 'de',
      messages: de,
    })
    expect(screen.getByText(/Wird am .*zurückgesetzt/)).toBeInTheDocument()
  })

  it('keeps only the monthly reset copy outside a trial', () => {
    renderView()
    expect(screen.queryByText(/Resets /)).not.toBeInTheDocument()
    expect(screen.getByText(/Monthly meters reset/)).toBeInTheDocument()
  })

  it('renders the active paid plan and invoices', () => {
    renderView()

    expect(screen.getByRole('heading', { level: 2, name: 'Business' })).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.getByText(/Renews/)).toBeInTheDocument()
    expect(screen.queryByText(/\/seat/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add seats' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove seats' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Plans' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Downgrade to Free' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Downgrade to Pro' })).toBeInTheDocument()
    const switchLinks = screen.getAllByRole('link', { name: 'Upgrade to Enterprise' })
    expect(switchLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/admin/settings/billing/checkout?plan=enterprise&period=annual',
    ])
    expect(screen.getByText('INV-1001')).toBeInTheDocument()
  })

  it('shows AI usage as a period percent and an emails meter', () => {
    renderView({
      usage: [{ key: 'emailsPerMonth', label: 'emails', used: 1840, limit: 10_000 }],
    })
    expect(screen.getByText('AI usage')).toBeInTheDocument()
    expect(screen.getByText('84% used this period')).toBeInTheDocument()
    expect(screen.getByText('Included usage this period.')).toBeInTheDocument()
    expect(screen.queryByText(/\$25\.20/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\$30\/mo included/)).not.toBeInTheDocument()
    expect(screen.getByText('Emails')).toBeInTheDocument()
    expect(screen.getByText('Changelog and status-page mail this month.')).toBeInTheDocument()
    expect(screen.getByText('1,840 of 10,000')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Top up' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Add-ons' })).toBeInTheDocument()
    expect(screen.getByText('Remove Quackback branding')).toBeInTheDocument()
    const addBranding = screen.getByRole('button', { name: 'Add' })
    expect(addBranding).toBeEnabled()
    const brandingForm = addBranding.closest('form')
    expect(brandingForm).toHaveAttribute('action', '/api/billing/session')
    expect(brandingForm?.querySelector('input[name="action"]')).toHaveValue('branding')
    expect(brandingForm?.querySelector('input[name="billingPeriod"]')).toHaveValue('annual')
  })

  it('lets a purchased branding add-on be removed', () => {
    renderView({ overview: { ...paidOverview, hideBranding: true } })
    const remove = screen.getByRole('button', { name: 'Remove' })
    expect(remove).toBeEnabled()
    expect(remove.closest('form')?.querySelector('input[name="action"]')).toHaveValue(
      'branding-remove'
    )
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument()
  })

  it('does not offer a per-seat purchase path', () => {
    renderView()
    expect(screen.queryByRole('button', { name: 'Add seats' })).not.toBeInTheDocument()
    expect(screen.queryByText(/per-seat pricing/)).not.toBeInTheDocument()
  })

  it('shows no AI meter on Free without included usage', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        canUpgrade: true,
        canManageBilling: true,
        renewalAt: null,
        seats: { used: 1, pending: 0, members: 1 },
        ai: { includedCents: 0, usedCents: 0, resetsAt: null },
      },
    })
    expect(screen.queryByText('AI usage')).not.toBeInTheDocument()
  })

  it('hides the seat meter on Free and offers trials', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        canUpgrade: true,
        canManageBilling: false,
        renewalAt: null,
        seats: { used: 1, pending: 0, members: 1 },
        ai: { includedCents: 0, usedCents: 0, resetsAt: null },
      },
    })
    expect(screen.queryByRole('button', { name: 'Add seats' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Start 7-day trial' })).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Downgrade' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Downgrade to Free' })).not.toBeInTheDocument()
  })

  it('shows trial expiry, Upgrade to the trialed plan, and included seats', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'pro',
        planName: 'Pro',
        status: null,
        trialActive: true,
        trialPlanId: 'pro',
        trialPlanName: 'Pro',
        trialExpiresAt: '2026-09-01T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        seats: { used: 3, pending: 0, members: 3, limit: 5 },
      },
    })
    expect(screen.getAllByText('Trial').length).toBeGreaterThan(0)
    expect(screen.getByText(/Trial ends/)).toBeInTheDocument()
    expect(screen.getByText('3 of 5 seats included with Pro')).toBeInTheDocument()
    const card = currentPlanCard('Pro')
    expect(within(card).getByRole('button', { name: 'Upgrade to Pro' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Continue with/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add seats' })).not.toBeInTheDocument()
  })

  it('sends an ended trial to the choose-a-plan page with payment', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        trialActive: false,
        trialEnded: true,
        trialPlanId: 'pro',
        trialPlanName: 'Pro',
        trialExpiresAt: '2026-08-18T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        seats: { used: 3, pending: 0, members: 3 },
      },
    })
    expect(screen.getByText('Order summary')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue to payment' })).toBeInTheDocument()
    expect(screen.getByText('Current')).toBeInTheDocument()
    expect(screen.getByText(/Downgrade to Free plan/)).toBeInTheDocument()
  })

  it('does not call a Free trial when the last plan name is missing', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        trialActive: false,
        trialEnded: true,
        trialPlanId: null,
        trialPlanName: null,
        trialExpiresAt: '2026-08-18T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        seats: { used: 3, pending: 0, members: 3 },
      },
    })
    expect(screen.getByText('Order summary')).toBeInTheDocument()
    expect(screen.queryByText(/Your Free trial ended/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue to payment' })).toBeInTheDocument()
  })

  it('does not offer Upgrade on the plan card when the catalogue did not load', () => {
    renderView({
      catalogue: null,
      overview: {
        ...paidOverview,
        plan: 'pro',
        planName: 'Pro',
        status: null,
        trialActive: true,
        trialPlanId: 'pro',
        trialPlanName: 'Pro',
        trialExpiresAt: '2026-09-01T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        seats: { used: 4, pending: 1, members: 3 },
      },
    })
    expect(within(currentPlanCard('Pro')).queryByRole('button', { name: /Upgrade to/ })).toBeNull()
  })

  it('does not offer Upgrade on the plan card for a historical trial on a paid plan', () => {
    renderView({
      overview: {
        ...paidOverview,
        canUpgrade: true,
        trialPlanId: null,
        trialPlanName: null,
      },
    })
    expect(
      within(currentPlanCard(paidOverview.planName)).queryByRole('button', { name: /Upgrade to/ })
    ).toBeNull()
  })

  it('shows annual monthly equivalent from the catalogue', () => {
    renderView()
    expect(screen.getByText(/Moving up applies now/)).toBeInTheDocument()
    expect(screen.getByText('$59')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }))
    expect(screen.getByText('$75')).toBeInTheDocument()
  })

  it('shows annual savings for the selected expired-trial plan, not the recommended one', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        trialActive: false,
        trialEnded: true,
        trialPlanId: 'business',
        trialPlanName: 'Business',
        trialExpiresAt: '2026-08-18T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        renewalAt: null,
        seats: { used: 3, pending: 0, members: 3 },
      },
    })
    expect(screen.getByRole('radio', { name: /Save \$192\/yr/ })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /For small teams getting started/ }))
    expect(screen.getByRole('radio', { name: /Save \$96\/yr/ })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /Save \$192\/yr/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /For trying Quackback out/ }))
    expect(screen.queryByText(/Save \$/)).not.toBeInTheDocument()
  })

  it('opens the subscribe dialog on the selected billing period', () => {
    renderView({
      overview: {
        ...paidOverview,
        plan: 'free',
        planName: 'Free',
        status: null,
        trialActive: false,
        trialEnded: true,
        trialPlanId: 'pro',
        trialPlanName: 'Pro',
        trialExpiresAt: '2026-08-18T00:00:00.000Z',
        canUpgrade: true,
        canManageBilling: false,
        renewalAt: null,
        seats: { used: 3, pending: 0, members: 3 },
      },
    })
    fireEvent.click(screen.getByRole('radio', { name: 'Monthly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Continue to payment' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(document.querySelector('form input[name="billingPeriod"]')).toHaveValue('monthly')
  })

  it('closes the downgrade dialog with Cancel, never by naming the plan to keep', async () => {
    renderView()
    fireEvent.click(screen.getByRole('button', { name: 'Downgrade to Pro' }))
    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 })
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /^Keep/ })).toBeNull()
  })

  it('offers no top-up on any usage meter, even when the emails meter is at its limit', () => {
    renderView({
      usage: [{ key: 'emailsPerMonth', label: 'emails', used: 10_000, limit: 10_000 }],
    })
    expect(screen.getByText('Emails')).toBeInTheDocument()
    expect(screen.getByText('AI usage')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Top up' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('meters AI against the included usage alone', () => {
    renderView({
      overview: {
        ...paidOverview,
        ai: { includedCents: 3000, usedCents: 3000, resetsAt: null },
      },
    })
    expect(screen.getByText('Included usage this period.')).toBeInTheDocument()
    expect(screen.getByText('100% used this period')).toBeInTheDocument()
    expect(screen.queryByText(/extra credit/)).not.toBeInTheDocument()
  })

  it('shows API requests and finite plan limits for the current subscription', () => {
    renderView({
      usage: [
        { key: 'apiRequestsPerMonth', label: 'API requests', used: 1200, limit: 250_000 },
        { key: 'maxStatusComponents', label: 'status components', used: 4, limit: 25 },
        { key: 'maxCustomRoles', label: 'custom roles', used: 1, limit: 5 },
        { key: 'maxSendingDomains', label: 'sending domains', used: 0, limit: 3 },
        { key: 'maxTeamSeats', label: 'seats', used: 7, limit: 10 },
        { key: 'aiTokensPerMonth', label: 'AI tokens this month', used: 100, limit: 6_000_000 },
        { key: 'maxBoards', label: 'boards', used: 2, limit: null },
      ],
    })
    expect(screen.getByText('AI usage')).toBeInTheDocument()
    expect(screen.getByText('API requests')).toBeInTheDocument()
    expect(screen.getByText('REST API calls this month.')).toBeInTheDocument()
    expect(screen.getByText('1,200 of 250,000')).toBeInTheDocument()
    expect(screen.getByText('Status components')).toBeInTheDocument()
    expect(screen.getByText('4 of 25')).toBeInTheDocument()
    expect(screen.getByText('Custom roles')).toBeInTheDocument()
    expect(screen.getByText('1 of 5')).toBeInTheDocument()
    expect(screen.getByText('Sending domains')).toBeInTheDocument()
    expect(screen.getByText('0 of 3')).toBeInTheDocument()
    const usage = screen.getByRole('heading', { name: 'Usage' }).closest('section')
    expect(usage).toBeTruthy()
    expect(within(usage as HTMLElement).queryByText('Seats')).not.toBeInTheDocument()
    expect(screen.queryByText('AI tokens this month')).not.toBeInTheDocument()
    expect(screen.queryByText('Boards')).not.toBeInTheDocument()
  })
})

describe('the monthly reset date', () => {
  const originalTz = process.env.TZ

  afterEach(() => {
    vi.useRealTimers()
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  // The allowance resets at 00:00 UTC on the 1st. That instant is still the
  // 31st in Los Angeles and already the 1st in Tokyo, so the label names the
  // UTC day in every viewer's zone.
  it.each([
    ['America/Los_Angeles', '2026-10-19T02:00:00.000Z', 'Nov 1'],
    ['Asia/Tokyo', '2026-10-31T23:30:00.000Z', 'Nov 1'],
  ])('names the reset day in UTC for a viewer in %s', (zone, now, label) => {
    process.env.TZ = zone
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    renderView({ usage: [{ key: 'emailsPerMonth', label: 'emails', used: 1840, limit: 10_000 }] })
    expect(screen.getByText(`Monthly meters reset ${label}`)).toBeInTheDocument()
  })
})

describe('the emails allowance notice', () => {
  it('says emails are paused until the reset once the month allowance is used up', () => {
    renderView({
      usage: [{ key: 'emailsPerMonth', label: 'emails', used: 10_000, limit: 10_000 }],
    })
    expect(screen.getByText('10,000 of 10,000')).toBeInTheDocument()
    expect(
      screen.getByText(
        /^Changelog and status page emails are paused until your allowance resets on [A-Z][a-z]{2} 1\. Sign-in and support emails still send\.$/
      )
    ).toBeInTheDocument()
  })

  it('shows no pause notice while the month allowance has room left', () => {
    renderView({
      usage: [{ key: 'emailsPerMonth', label: 'emails', used: 1840, limit: 10_000 }],
    })
    expect(screen.getByText('1,840 of 10,000')).toBeInTheDocument()
    expect(screen.queryByText(/paused until your allowance/)).not.toBeInTheDocument()
  })

  it('leaves the date out when the reset is not known', () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <EmailsPausedNotice resetsOn={null} />
      </IntlProvider>
    )
    expect(
      screen.getByText(
        'Changelog and status page emails are paused until your allowance resets. Sign-in and support emails still send.'
      )
    ).toBeInTheDocument()
  })
})

describe('BillingPlansView with plan limits', () => {
  const usage = [
    { key: 'maxBoards', label: 'boards', used: 3, limit: 1 },
    { key: 'maxTeamSeats', label: 'team seats', used: 3, limit: 2 },
    { key: 'maxPosts', label: 'posts', used: 77, limit: 50 },
    { key: 'maxSendingDomains', label: 'sending domains', used: 0, limit: 0 },
  ]
  const meter = (label: string) =>
    screen.getByText(label, { selector: 'div' }).closest('.px-6') as HTMLElement
  // The fixture's dates are in this clock's year, so they show no year.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-18T12:00:00.000Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('links each meter over a cap to the Plan limits page, with the date', () => {
    renderView({ usage, limits: overLimits() })
    // The whole row links to Plan limits, with a small badge and the date in the caption.
    const boards = meter('Boards').querySelector('a[data-usage-meter-link]')
    expect(boards).toHaveAttribute('href', '/admin/settings/billing/limits')
    expect(within(meter('Boards')).getByText('Over limit')).toHaveAttribute(
      'data-variant',
      'destructive'
    )
    expect(within(meter('Boards')).getByText('3 of 1 · fix by Nov 24')).toBeInTheDocument()
    const boardsBar = within(meter('Boards')).getByRole('progressbar')
    expect(boardsBar).toHaveAttribute('data-tone', 'over')
    expect(boardsBar.className).toMatch(/bg-destructive\/15/)
    expect(boardsBar.firstElementChild).toHaveAttribute('data-level', 'over')
    expect(boardsBar.firstElementChild?.className).toMatch(/\bbg-destructive\b/)
    // A meter within its cap keeps the normal bar.
    expect(within(meter('Sending domains')).getByRole('progressbar')).not.toHaveAttribute(
      'data-tone'
    )
    // Seats show on the usage card once they are over.
    expect(meter('Team seats').querySelector('a[data-usage-meter-link]')).not.toBeNull()
    expect(within(meter('Sending domains')).queryByRole('link')).toBeNull()
  })

  it('notes that only new posts stop, with no link', () => {
    renderView({ usage, limits: overLimits() })
    expect(meter('Posts')).toHaveTextContent('New posts stop at 50. Existing posts stay.')
    expect(within(meter('Posts')).getByRole('progressbar')).toHaveAttribute('data-tone', 'muted')
    expect(within(meter('Posts')).queryByRole('link')).toBeNull()
  })

  it('flags the plan card and links to the Plan limits page', () => {
    renderView({ usage, limits: overLimits() })
    expect(screen.getByText('Over limits')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See plan limits' })).toHaveAttribute(
      'href',
      '/admin/settings/billing/limits'
    )
  })

  it('says nothing new without plan billing', () => {
    renderView({ usage, limits: overLimits({ enabled: false }) })
    expect(screen.queryByText('Over limits')).toBeNull()
    expect(screen.queryByRole('link', { name: /Over limit|See plan limits/ })).toBeNull()
    expect(screen.queryByText(/New posts stop/)).toBeNull()
    expect(screen.queryByText('Team seats', { selector: 'div' })).toBeNull()
    expect(document.querySelector('[data-tone]')).toBeNull()
  })

  describe('plan card calls to action', () => {
    it('offers Upgrade to each higher plan from Free, and marks the current card', () => {
      renderView({
        overview: {
          ...paidOverview,
          plan: 'free',
          planName: 'Free',
          status: null,
          renewalAt: null,
          canUpgrade: true,
        },
        catalogue: { ...catalogue, trialedPlanIds: ['pro', 'business', 'enterprise'] },
      })
      for (const name of ['Pro', 'Business', 'Enterprise']) {
        expect(screen.getByRole('button', { name: `Upgrade to ${name}` })).toBeInTheDocument()
      }
      expect(screen.queryByRole('button', { name: /Subscribe to/ })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
    })
  })
})

describe('BillingPlansView with a plan set to end', () => {
  const ending: BillingProjectionOverview = {
    ...paidOverview,
    renewalAt: null,
    cancellationAt: '2026-09-12T12:00:00.000Z',
  }
  const monthlyCatalogue: BillingCatalogue = { ...catalogue, currentBillingPeriod: 'monthly' }

  it('offers Resume plan on the current plan, posting it on its current period', () => {
    renderView({ overview: ending, catalogue: monthlyCatalogue, canChangePlan: true })
    // The page toggle starts on annual; the resume keeps the plan's own period.
    const resume = screen.getByRole('button', { name: 'Resume plan' })
    const form = resume.closest('form')
    expect(form).toHaveAttribute('action', '/api/billing/session')
    expect(form).toHaveAttribute('method', 'post')
    expect(form?.querySelector('input[name="action"]')).toHaveValue('checkout')
    expect(form?.querySelector('input[name="planId"]')).toHaveValue('business')
    expect(form?.querySelector('input[name="billingPeriod"]')).toHaveValue('monthly')
    expect(form?.querySelector('input[name="intent"]')).toHaveValue('resume')
    expect(form?.querySelector('input[name="endsAt"]')).toHaveValue(ending.cancellationAt)
    expect(screen.queryByRole('button', { name: 'Current plan' })).not.toBeInTheDocument()
    expect(screen.getByText(`Ends ${localDay(ending.cancellationAt!)}`)).toBeInTheDocument()
  })

  it('prices the plan being resumed on its own period, whatever the toggle shows', () => {
    renderView({ overview: ending, catalogue: monthlyCatalogue, canChangePlan: true })
    const card = screen.getByRole('button', { name: 'Resume plan' }).closest('article')!
    expect(within(card).getByText('$75')).toBeInTheDocument()
    expect(within(card).getByText('billed monthly')).toBeInTheDocument()
    expect(within(card).queryByText('$708 billed yearly')).toBeNull()
  })

  it('shows no Resume to a viewer who cannot change the plan', () => {
    renderView({ overview: ending, catalogue: monthlyCatalogue, canChangePlan: false })
    expect(screen.queryByRole('button', { name: 'Resume plan' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
  })

  it('shows the current plan, not Resume, while the resumed notice waits for new billing state', () => {
    renderView({
      overview: ending,
      catalogue: monthlyCatalogue,
      canChangePlan: true,
      justResumed: true,
    })
    expect(screen.queryByRole('button', { name: 'Resume plan' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
  })

  it('shows no Resume when the plan is not set to end', () => {
    renderView({ overview: paidOverview, catalogue: monthlyCatalogue, canChangePlan: true })
    expect(screen.queryByRole('button', { name: 'Resume plan' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Current plan' })).toBeDisabled()
  })

  it('says invoices are listed on this page', () => {
    render(
      <IntlProvider locale="en" messages={{}}>
        <BillingPlansView
          overview={paidOverview}
          catalogue={catalogue}
          catalogueError={null}
          invoices={[]}
          invoicesError={null}
        />
      </IntlProvider>
    )
    expect(screen.getByText('No invoices yet.')).toBeInTheDocument()
    expect(screen.queryByText(/Manage billing\./)).not.toBeInTheDocument()
  })
})

describe('BillingPlansView billing account actions', () => {
  function portalForm(name: string): HTMLFormElement | null {
    return screen.getByRole('button', { name }).closest('form')
  }

  it('offers the payment method and the billing details as separate actions', () => {
    renderView({ canChangePlan: true })
    const card = portalForm('Update payment method')
    expect(card).toHaveAttribute('action', '/api/billing/session')
    expect(card?.querySelector('input[name="action"]')).toHaveValue('portal')
    expect(card?.querySelector('input[name="flow"]')).toHaveValue('card')
    const details = portalForm('Update billing details')
    expect(details?.querySelector('input[name="action"]')).toHaveValue('portal')
    expect(details?.querySelector('input[name="flow"]')).toHaveValue('details')
    expect(screen.queryByRole('button', { name: /Manage billing/ })).not.toBeInTheDocument()
  })

  it('shows neither to a viewer who cannot change the plan', () => {
    renderView({ canChangePlan: false })
    expect(screen.queryByRole('button', { name: /Update payment method/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Update billing details/ })).toBeNull()
  })

  it('shows neither without a billing account', () => {
    renderView({ overview: { ...paidOverview, canManageBilling: false }, canChangePlan: true })
    expect(screen.queryByRole('button', { name: /Update payment method/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Update billing details/ })).toBeNull()
  })
})
