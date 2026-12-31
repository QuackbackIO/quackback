// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

vi.mock('@/components/admin/settings/integrations/integration-list', () => ({
  IntegrationList: () => <p>integration catalog</p>,
}))
vi.mock('@/components/admin/upgrade', () => ({
  UpgradeScreen: ({ description }: { description: { body: string } }) => <p>{description.body}</p>,
}))

const { IntegrationsSettingsBody } =
  await import('@/components/admin/settings/integrations/integrations-settings-body')

afterEach(cleanup)

describe('integrations settings page', () => {
  it('shows the in-route upgrade screen when integrations are off', async () => {
    render(<IntegrationsSettingsBody enabled={false} catalog={[]} integrations={[]} />)
    expect(await screen.findByText(/Integrations are a Business feature/)).toBeTruthy()
    expect(screen.queryByText('integration catalog')).toBeNull()
  })

  it('shows the catalog when integrations are on', () => {
    render(<IntegrationsSettingsBody enabled catalog={[]} integrations={[]} />)
    expect(screen.getByText('integration catalog')).toBeTruthy()
    expect(screen.queryByText(/Integrations are a Business feature/)).toBeNull()
  })
})
