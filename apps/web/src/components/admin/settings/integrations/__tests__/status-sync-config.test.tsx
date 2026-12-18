// @vitest-environment happy-dom
/**
 * <StatusSyncConfig> — webhook secret surfacing for manual integrations.
 *
 * Manual-webhook platforms (Shortcut, Azure DevOps) can't auto-register their
 * webhook, so the admin must paste both the URL *and* the signing secret into
 * the external platform. The secret must therefore be visible in the UI.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { screen, cleanup, fireEvent, within } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { StatusSyncConfig } from '../status-sync-config'

vi.mock('@tanstack/react-query', () => ({
  useSuspenseQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data:
      queryKey[0] === 'statuses'
        ? [{ id: 'done', name: 'Done' }]
        : [{ id: 'roadmap', name: 'Roadmap' }],
  }),
}))

vi.mock('@/lib/server/functions/status-sync', () => ({ fetchStatusRuleBoardsFn: vi.fn() }))
vi.mock('@/lib/client/hooks/use-root-context', () => ({ useBaseUrl: () => 'https://demo.example' }))
const save = vi.fn()
const idleMutation = { mutate: vi.fn(), isPending: false, isError: false, error: null }
vi.mock('@/lib/client/mutations', () => ({
  useEnableStatusSync: () => idleMutation,
  useDisableStatusSync: () => idleMutation,
  useUpdateStatusRules: () => ({ ...idleMutation, mutate: save }),
}))

vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: { statuses: () => ({ queryKey: ['statuses'], queryFn: async () => [] }) },
}))

afterEach(() => {
  cleanup()
  save.mockReset()
})

const SECRET = 'whsec_test_secret_123'

function renderConfig(overrides: Record<string, unknown> = {}) {
  return renderInEnglish(
    <StatusSyncConfig
      integrationId="int_1"
      integrationType="shortcut"
      config={{ statusSyncEnabled: true, webhookSecret: SECRET }}
      enabled
      externalStatuses={[]}
      isManual
      {...overrides}
    />
  )
}

describe('StatusSyncConfig — manual webhook secret', () => {
  it('renders the webhook signing secret for a manual integration', () => {
    renderConfig()
    expect(screen.getByText(SECRET)).toBeTruthy()
  })

  it('does not render the secret for an auto-registered integration', () => {
    renderConfig({ isManual: false })
    expect(screen.queryByText(SECRET)).toBeNull()
  })
})

describe('StatusSyncConfig post rules', () => {
  const props = {
    integrationType: 'github',
    isManual: false,
    externalStatuses: [{ id: 'Closed', name: 'Fermé' }],
  }
  it('adds, cycles and removes drafts before saving without side effects', () => {
    renderConfig(props)
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(screen.getByText('1 rule')).toBeVisible()
    const notify = screen.getByRole('switch', { name: 'Notify voters' })
    expect(notify).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'Both ways' }))
    expect(notify).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Posts to GitHub only' }))
    fireEvent.click(screen.getByRole('button', { name: 'GitHub to posts only' }))
    expect(screen.getByRole('button', { name: 'Both ways' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Remove rule' }))
    expect(screen.getByText('0 rules')).toBeVisible()
    expect(save).not.toHaveBeenCalled()
  })
  it('writes the canonical tracker name, a stable UUID and a quiet default only on save', () => {
    renderConfig(props)
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(screen.getByText('Fermé')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save.mock.calls[0][0]).toEqual({
      integrationId: 'int_1',
      rules: [
        {
          id: expect.stringMatching(/^[a-f0-9-]{36}$/),
          postStatusId: 'done',
          externalStatus: 'Closed',
          boardId: null,
          direction: 'both',
          notify: false,
        },
      ],
    })
  })
  it('limits review-only providers to outbound proposals with no voter notices', () => {
    renderConfig({ ...props, integrationType: 'asana' })
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    expect(screen.getByText(/Review incoming changes/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Posts to Asana only' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Notify voters' })).toBeDisabled()
  })
  it('displays a duplicate refusal on the rejected row and preserves the draft', () => {
    save.mockImplementation((input, opts) =>
      opts.onSuccess({
        ok: false,
        code: 'duplicate',
        ruleId: input.rules[1].id,
        externalStatus: 'Closed',
      })
    )
    renderConfig({
      ...props,
      config: { statusSyncEnabled: true, statusMappings: { Closed: 'done' } },
    })
    expect(screen.getByRole('switch', { name: 'Notify voters' })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add rule' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const rows = screen.getAllByRole('group')
    expect(within(rows[1]).getByRole('alert')).toHaveTextContent('Closed')
    expect(within(rows[0]).queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryAllByRole('group')).toHaveLength(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
