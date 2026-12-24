// @vitest-environment happy-dom
/**
 * A template search that matches nothing says so, instead of leaving an empty
 * bordered box and the footnote.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const TEMPLATE = {
  id: 'status_incident_template_1',
  name: 'API outage',
  title: 'API errors',
  body: 'We are investigating.',
  impact: 'major',
  componentIds: [],
  usageCount: 2,
}

vi.mock('@tanstack/react-router', () => ({
  useRouteContext: ({ select }: { select: (context: unknown) => unknown }) =>
    select({ permissions: ['status_page.publish', 'status_page.manage'] }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (opts: { queryKey: string[] }) =>
    opts.queryKey.includes('templates')
      ? { data: [TEMPLATE], isLoading: false }
      : { data: undefined, isLoading: false },
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusTemplateQueries: { list: () => ({ queryKey: ['status', 'templates'] }) },
  statusComponentQueries: { list: () => ({ queryKey: ['status', 'components'] }) },
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useCreateStatusIncidentTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateStatusIncidentTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteStatusIncidentTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

import { StatusTemplatesView } from '../status-templates-view'

afterEach(cleanup)

describe('StatusTemplatesView search', () => {
  it('shows a no-match state, not an empty list and the footnote, when nothing matches', () => {
    renderInEnglish(<StatusTemplatesView />)
    fireEvent.change(screen.getByPlaceholderText('Search templates…'), { target: { value: 'zzz' } })

    expect(screen.queryByText('API outage')).toBeNull()
    expect(screen.getByText('No results')).toBeTruthy()
    expect(screen.queryByText(/Templates pre-fill/)).toBeNull()
  })
})
