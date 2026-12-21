// @vitest-environment happy-dom
import { renderInEnglish } from '@/test/english-intl'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  preview: vi.fn(),
}))

vi.mock('@/lib/client/queries/billing', () => ({
  fetchDowngradePreviewFn: hoisted.preview,
  billingQueries: { all: ['billing'] },
}))

const { FreeDowngradeDialog, PlanDowngradeDialog } = await import('../free-downgrade-dialog')

const OVER_LIMITS = {
  planName: 'Free',
  featuresDisabled: [],
  featureKeysDisabled: [],
  info: [],
  issues: [
    {
      key: 'maxBoards',
      used: 3,
      cap: 1,
      message: 'You have 3 out of 1 boards',
      actionLabel: 'Remove 2 boards',
      href: '/admin/settings/boards',
    },
  ],
}

function renderDialog(onOpenChange = vi.fn()) {
  renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <FreeDowngradeDialog open onOpenChange={onOpenChange} cancelLabel="Back to plans" />
    </QueryClientProvider>
  )
  return onOpenChange
}

beforeEach(() => {
  hoisted.preview.mockReset()
})

afterEach(() => cleanup())

describe('FreeDowngradeDialog', () => {
  function renderPaid(approval: object | 'unavailable') {
    hoisted.preview.mockResolvedValue({ ...OVER_LIMITS, issues: [], planName: 'Pro', approval })
    renderInEnglish(
      <PlanDowngradeDialog
        open
        onOpenChange={vi.fn()}
        planId="pro"
        planName="Pro"
        checkout={{ period: 'monthly', planCents: 3700, brandingCents: 5900 }}
      />
    )
  }
  it('explains how to avoid resetting an add-on before the user confirms', async () => {
    hoisted.preview.mockResolvedValue({
      ...OVER_LIMITS,
      issues: [],
      samePeriodOnly: true,
      approval: {
        planId: 'business',
        billingPeriod: 'annual',
        revision: null,
        effectiveAt: '2031-04-18T12:00:00.000Z',
      },
    })
    renderInEnglish(
      <PlanDowngradeDialog
        open
        onOpenChange={vi.fn()}
        planId="pro"
        planName="Pro"
        checkout={{ period: 'monthly', planCents: 3700, brandingCents: null }}
      />
    )
    expect(await screen.findByText(/Choose your current billing period/)).toBeInTheDocument()
    expect(document.querySelector('form')).toBeNull()
  })

  it('warns when Free replaces a paid change and posts only the reviewed revision', async () => {
    const revision = '48ec6861-9c03-44ae-8c0c-b9d857a86a87'
    hoisted.preview.mockResolvedValue({
      ...OVER_LIMITS,
      issues: [],
      approval: {
        planId: 'business',
        billingPeriod: 'monthly',
        revision,
        effectiveAt: '2031-04-18T12:00:00.000Z',
      },
    })
    renderDialog()
    expect(await screen.findByText(/This replaces/)).toBeInTheDocument()
    const form = document.querySelector<HTMLInputElement>('input[name="revision"]')!.form!
    expect(Object.fromEntries(new FormData(form))).toEqual({
      action: 'downgrade',
      planId: 'free',
      revision,
    })
  })

  it('shows and posts the renewal date and the revision this change replaces', async () => {
    const revision = '48ec6861-9c03-44ae-8c0c-b9d857a86a87'
    const effectiveAt = '2031-04-18T12:00:00.000Z'
    renderPaid({ planId: 'enterprise', billingPeriod: 'annual', revision, effectiveAt })
    expect(await screen.findByText(/You keep your current plan until/)).toHaveTextContent(
      'April 18, 2031'
    )
    expect(screen.getByText(/Plan price/)).toHaveTextContent(
      'Plan price $37.00/mo before taxes and credits.'
    )
    expect(screen.getByText(/Remove Quackback branding/)).toHaveTextContent('$59.00/mo')
    expect(screen.getByText(/This replaces/)).toBeInTheDocument()
    const form = document.querySelector<HTMLInputElement>('input[name="intent"]')!.form!
    expect(Object.fromEntries(new FormData(form))).toEqual({
      action: 'checkout',
      planId: 'pro',
      billingPeriod: 'monthly',
      brandingRemoval: 'true',
      intent: 'downgrade',
      fromPlan: 'enterprise',
      fromPeriod: 'annual',
      revision,
      endsAt: effectiveAt,
    })
  })
  it('offers no payment form without a required renewal date', async () => {
    renderPaid('unavailable')
    expect(await screen.findByText(/Could not confirm the renewal date/)).toBeInTheDocument()
    expect(document.querySelector('form[action="/api/billing/session"]')).toBeNull()
  })

  it('only reads the preview: a look is not a choice, and closing just closes', async () => {
    hoisted.preview.mockResolvedValue(OVER_LIMITS)
    const onOpenChange = renderDialog()
    await screen.findByRole('link', { name: 'Remove 2 boards' })
    expect(hoisted.preview).toHaveBeenCalledWith({ data: { planId: 'free' } })
    fireEvent.click(screen.getByRole('button', { name: 'Back to plans' }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(hoisted.preview).toHaveBeenCalledTimes(1)
  })

  it('shows posts over the cap without blocking the switch', async () => {
    hoisted.preview.mockResolvedValue({
      ...OVER_LIMITS,
      issues: [],
      info: [{ key: 'maxPosts', used: 400, cap: 50, message: 'You have 400 out of 50 posts' }],
    })
    renderDialog()
    await screen.findByText('New posts stop at 50. Existing posts stay.')
    const row = document.querySelector('[data-plan-limit-row="maxPosts"]')
    expect(row).toHaveTextContent('Posts400 of 50')
    expect(row).toHaveAttribute('data-status', 'info')
    expect(screen.getByRole('button', { name: 'Downgrade to Free' })).toBeEnabled()
  })

  it('keeps one title while it checks and says why the switch waits', async () => {
    hoisted.preview.mockResolvedValue(OVER_LIMITS)
    renderDialog()
    expect(screen.getByRole('heading', { name: 'Downgrade to Free' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled()
    await screen.findByRole('link', { name: 'Remove 2 boards' })
    expect(screen.getByRole('heading', { name: 'Downgrade to Free' })).toBeInTheDocument()
    // While anything is over, staying is the one action: no greyed-out switch.
    expect(screen.queryByRole('button', { name: /Downgrade to Free/ })).toBeNull()
    // Solid, not the outline it is beside a switch button.
    expect(screen.getByRole('button', { name: 'Back to plans' }).className).toMatch(
      /\bbg-primary\b/
    )
    expect(screen.getByText('Fix these issues to downgrade to Free.')).toBeInTheDocument()
    const remove = screen.getByRole('link', { name: 'Remove 2 boards' })
    expect(remove.closest('[data-plan-limit-actions]')).not.toBeNull()
  })

  it('leaves out the clean-up warning when the workspace fits Free', async () => {
    hoisted.preview.mockResolvedValue({ ...OVER_LIMITS, issues: [] })
    renderDialog()
    await screen.findByText('This workspace fits the Free plan.')
    expect(screen.queryByText(/Delete extra resources first/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Downgrade to Free' })).toBeEnabled()
  })

  it('renders the same rows as the Plan limits page, and says nothing is deleted', async () => {
    hoisted.preview.mockResolvedValue({
      ...OVER_LIMITS,
      featuresDisabled: ['Webhooks pause after 7 days.'],
      featureKeysDisabled: ['webhooks'],
    })
    renderDialog()
    const link = await screen.findByRole('link', { name: 'Remove 2 boards' })
    expect(link).toHaveAttribute('href', '/admin/settings/boards')
    const row = document.querySelector('[data-plan-limit-issues] [data-plan-limit-row="maxBoards"]')
    expect(row).toHaveAttribute('data-status', 'over')
    expect(row).toHaveTextContent('Boards3 of 1')
    expect(screen.getByText('What pauses on Free')).toBeInTheDocument()
    expect(screen.getByText('Webhooks pause after 7 days.')).toBeInTheDocument()
    expect(
      screen.getByText('Nothing is deleted. It comes back when you upgrade.')
    ).toBeInTheDocument()
  })
})
