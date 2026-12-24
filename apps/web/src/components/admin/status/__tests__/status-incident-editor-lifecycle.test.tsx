// @vitest-environment happy-dom
/**
 * The incident page's editor around publishing and posting: what it says about the
 * publish email, which lifecycle moves it offers, and how a sidebar edit made
 * just before posting lands relative to the post.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'

const INCIDENT_ID = 'status_incident_01h455vb4pex5vsknk084sn02q'
const API = 'status_component_01h455vb4pex5vsknk084sn02b'

function incident(overrides: Record<string, unknown> = {}) {
  return {
    id: INCIDENT_ID,
    kind: 'incident',
    title: 'Elevated errors',
    status: 'investigating',
    impact: 'major',
    impactOverride: false,
    scheduledStartAt: null,
    scheduledEndAt: null,
    autoStart: true,
    autoComplete: true,
    startedAt: '2026-10-10T08:00:00.000Z',
    resolvedAt: null,
    backfilled: false,
    notifiedAt: '2026-10-10T08:00:01.000Z',
    notifySubscribers: true,
    createdBy: null,
    createdAt: '2026-10-10T08:00:00.000Z',
    updatedAt: '2026-10-10T08:00:00.000Z',
    notifiedSubscriberCount: 12,
    affectedComponents: [{ componentId: API, componentStatus: 'major_outage', name: 'API' }],
    updates: [
      {
        id: 'status_incident_update_1',
        status: 'investigating',
        body: 'Looking into it.',
        createdAt: '2026-10-10T08:00:00.000Z',
      },
    ],
    ...overrides,
  }
}

let detail: ReturnType<typeof incident>
const choices = { groups: [], ungrouped: [{ id: API, name: 'API' }] }
const mockUpdate = vi.fn()
const mockPost = vi.fn()
const mockDelete = vi.fn()
const mockToastError = vi.fn()

let wide = true
let suggestedUpdates: Record<string, string> | undefined
const mockRefetch = vi.fn()
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (opts: { queryKey: string[] }) => {
    if (opts.queryKey.includes('choices')) return { data: choices, isLoading: false }
    if (opts.queryKey.includes('templates')) return { data: [] }
    if (opts.queryKey.includes('report'))
      return { data: suggestedUpdates && { downtimes: [], authorNames: {}, suggestedUpdates } }
    if (opts.queryKey.includes('links')) return { data: undefined }
    return {
      data: detail,
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: mockRefetch,
    }
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useHydrated: () => true,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('@/lib/client/queries/status-links', () => ({
  statusLinkQueries: { incident: (id: string) => ({ queryKey: ['links', id] }) },
  statusLinkKeys: { incident: (id: string) => ['links', id] },
}))
// Wide enough for the details column, where these tests edit them.
vi.mock('@/lib/client/hooks/use-media-query', () => ({ useMediaQuery: () => wide }))
vi.mock('../incidents/linked-conversations', () => ({ LinkedConversations: () => null }))
let access = { canPublish: true, canManage: true }
vi.mock('../status-access', () => ({
  useStatusAccess: () => access,
  StatusNoAccess: () => <p>No access</p>,
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusIncidentQueries: { detail: (id: string) => ({ queryKey: ['status', 'detail', id] }) },
  statusComponentQueries: { choices: () => ({ queryKey: ['status', 'components', 'choices'] }) },
  statusTemplateQueries: { list: () => ({ queryKey: ['status', 'templates'] }) },
  statusDowntimeQueries: { report: (id: string) => ({ queryKey: ['status', 'report', id] }) },
  statusKeys: { components: () => ['status', 'components'] },
}))
vi.mock('@/lib/client/error-notice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/error-notice')>()),
  toastError: (...args: unknown[]) => mockToastError(...args),
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useUpdateStatusIncident: () => ({ mutateAsync: mockUpdate, isPending: false }),
  usePostStatusIncidentUpdate: () => ({ mutateAsync: mockPost, isPending: false }),
  useDeleteStatusIncident: () => ({ mutate: mockDelete, isPending: false }),
}))

import { IncidentReport } from '../incidents/incident-report'
import { IncidentPage } from '../incidents/incident-page'

function renderEditor() {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <IncidentReport incidentId={INCIDENT_ID} />
    </IntlProvider>
  )
}

beforeEach(() => {
  access = { canPublish: true, canManage: true }
  wide = true
  suggestedUpdates = undefined
  mockRefetch.mockReset()
  detail = incident()
  mockUpdate.mockReset()
  mockPost.mockReset()
  mockDelete.mockReset()
  mockToastError.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('incident editor, the publish email', () => {
  it('says subscribers were emailed, with the count, when they were', () => {
    renderEditor()
    expect(screen.getAllByText(/emailed ~12 subscribers/).length).toBeGreaterThan(0)
  })

  it('says they were not when "Email subscribers" was off, though notifiedAt is set', () => {
    // An unticked publish is stamped notified_at so an older version's
    // sweep never sends it; the choice, not the stamp, says what happened.
    detail = incident({ notifySubscribers: false, notifiedSubscriberCount: null })
    renderEditor()

    expect(screen.getAllByText('Published · subscribers not emailed').length).toBeGreaterThan(0)
    expect(screen.queryByText(/emailed ~/)).toBeNull()
    expect(screen.queryByText('Published')).toBeNull()
  })
  it('gives the number the send recorded, without the "~"', () => {
    detail = incident({ notifiedRecipientCount: 5, notifiedSubscriberCount: null })
    renderEditor()

    expect(screen.getAllByText('Published · emailed 5 subscribers').length).toBeGreaterThan(0)
    expect(screen.queryByText(/~/)).toBeNull()
  })

  it('says nobody was emailed when the send chose nobody', () => {
    detail = incident({ notifiedRecipientCount: 0, notifiedSubscriberCount: null })
    renderEditor()

    expect(screen.getAllByText('Published · no subscribers emailed').length).toBeGreaterThan(0)
    expect(screen.queryByText('Published')).toBeNull()
  })
})

describe('incident editor, the status an update posts as', () => {
  const box = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/What's the latest\?/)
  const pick = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
  const type = (value: string) => fireEvent.change(box(), { target: { value } })

  beforeEach(() => {
    mockPost.mockResolvedValue(detail)
    suggestedUpdates = { identified: 'Cause found.', resolved: 'All fixed.' }
  })

  it('starts on the current status, so an update alone changes nothing', async () => {
    renderEditor()
    expect(screen.getByRole('radio', { name: 'Investigating' })).toBeChecked()
    type('Still looking.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Post update' })))
    expect(mockPost.mock.calls[0][0]).toMatchObject({
      status: 'investigating',
      body: 'Still looking.',
    })
  })

  it('goes straight from the first status to the last, with the message filled in', async () => {
    renderEditor()
    pick('Resolved')
    expect(box()).toHaveValue('All fixed.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Resolve incident' })))
    expect(mockPost.mock.calls[0][0]).toMatchObject({ status: 'resolved', body: 'All fixed.' })
    expect(box()).toHaveValue('')
  })

  it('swaps the message with the status, and empties it back on the current one', () => {
    renderEditor()
    pick('Resolved')
    pick('Identified')
    expect(box()).toHaveValue('Cause found.')
    pick('Monitoring')
    expect(box()).toHaveValue('')
    pick('Resolved')
    pick('Investigating')
    expect(box()).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Post update' })).toBeDisabled()
  })

  it('never replaces words someone wrote', () => {
    renderEditor()
    type('My own words.')
    pick('Resolved')
    expect(box()).toHaveValue('My own words.')
    pick('Investigating')
    expect(box()).toHaveValue('My own words.')
  })

  it('keeps the status as it is now, not as the page loaded it', async () => {
    mockRefetch.mockResolvedValue({ data: { ...detail, status: 'resolved' } })
    renderEditor()
    type('One more note.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Post update' })))
    expect(mockPost.mock.calls[0][0]).toMatchObject({ status: 'resolved' })
  })

  it('follows the incident when it moves on while nothing is picked', () => {
    const view = renderEditor()
    detail = incident({ status: 'monitoring' })
    view.rerender(
      <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
        <IncidentReport incidentId={INCIDENT_ID} />
      </IntlProvider>
    )
    expect(screen.getByRole('radio', { name: 'Monitoring' })).toBeChecked()
  })

  it('does not post on a status it could not read', async () => {
    // React Query keeps the old copy when a refetch fails.
    mockRefetch.mockResolvedValue({ data: detail, isError: true })
    renderEditor()
    type('One more note.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Post update' })))
    expect(mockPost).not.toHaveBeenCalled()
    expect(mockToastError).toHaveBeenCalled()
    expect(box()).toHaveValue('One more note.')
  })

  it('lets go of a picked status the incident reached on its own', () => {
    const view = renderEditor()
    const rerender = () =>
      view.rerender(
        <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
          <IncidentReport incidentId={INCIDENT_ID} />
        </IntlProvider>
      )
    pick('Identified')
    detail = incident({ status: 'identified' })
    rerender()
    expect(box()).toHaveValue('')
    // Moving on again takes the picker along, instead of holding the old pick.
    detail = incident({ status: 'resolved' })
    rerender()
    expect(screen.getByRole('radio', { name: 'Resolved' })).toBeChecked()
  })

  it('shows Posting from the click, and keeps words typed meanwhile', async () => {
    let answer!: () => void
    mockPost.mockImplementation(() => new Promise((resolve) => (answer = () => resolve(detail))))
    renderEditor()
    type('First.')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Post update' })))
    expect(screen.getByRole('button', { name: 'Posting…' })).toBeDisabled()
    type('Second.')
    await act(async () => answer())
    expect(box()).toHaveValue('Second.')
  })

  it('names the services it restores, only on the status that restores them', () => {
    renderEditor()
    const restore = 'Restore API to operational'
    expect(screen.queryByRole('checkbox', { name: restore })).toBeNull()
    pick('Resolved')
    expect(screen.getByRole('checkbox', { name: restore })).toBeChecked()
  })
})

describe('incident editor, notifying subscribers of an update', () => {
  const notify = () => screen.getByRole('checkbox', { name: 'Notify subscribers' })
  function postAs(stage: string, label: string) {
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(stage) }))
    fireEvent.change(screen.getByPlaceholderText(/What's the latest\?/), {
      target: { value: 'Latest news.' },
    })
    fireEvent.click(screen.getByRole('button', { name: label }))
  }
  const sentNotify = () =>
    (mockPost.mock.calls[0][0] as { notifySubscribers?: boolean }).notifySubscribers

  // A Base UI checkbox clicks its hidden input, and happy-dom's <label> then
  // clicks the checkbox again (a browser skips label activation for a click on
  // interactive content inside the label), so the box toggles until the stack
  // overflows and lands on either state. The box is clicked with its label's
  // activation switched off.
  function clickInLabel(box: HTMLElement) {
    const label = box.closest('label')!
    const plain = Object.getPrototypeOf(Object.getPrototypeOf(label)) as HTMLElement
    label.dispatchEvent = plain.dispatchEvent.bind(label)
    fireEvent.click(box)
  }

  beforeEach(() => mockPost.mockResolvedValue(detail))

  it('starts off for an update that does not resolve, and sends that', async () => {
    renderEditor()
    expect(notify()).not.toBeChecked()
    await act(async () => postAs('Identified', 'Set to Identified'))
    expect(sentNotify()).toBe(false)
  })

  it('starts on for the update that resolves, and sends that', async () => {
    renderEditor()
    fireEvent.click(screen.getByRole('radio', { name: /Resolved/ }))
    expect(notify()).toBeChecked()
    await act(async () => postAs('Resolved', 'Resolve incident'))
    expect(sentNotify()).toBe(true)
  })

  it('sends the choice the poster makes', async () => {
    renderEditor()
    fireEvent.click(screen.getByRole('radio', { name: /Resolved/ }))
    clickInLabel(notify())
    expect(notify()).not.toBeChecked()
    await act(async () => postAs('Resolved', 'Resolve incident'))
    expect(sentNotify()).toBe(false)
  })

  it('starts off on resolve for an incident published without the email', () => {
    detail = incident({ notifySubscribers: false, notifiedSubscriberCount: null })
    renderEditor()
    fireEvent.click(screen.getByRole('radio', { name: /Resolved/ }))
    expect(notify()).not.toBeChecked()
  })

  it('marks the updates subscribers were emailed in the timeline', () => {
    detail = incident({
      updates: [
        ...incident().updates,
        {
          id: 'status_incident_update_2',
          status: 'resolved',
          body: 'Fixed.',
          notifiedAt: '2026-10-10T09:00:00.000Z',
          createdAt: '2026-10-10T09:00:00.000Z',
        },
      ],
    })
    renderEditor()
    expect(screen.getAllByText('Emailed subscribers')).toHaveLength(1)
  })

  it('gives the number each emailed update reached once the send recorded it', () => {
    const emailed = (id: string, count: number | null) => ({
      id,
      status: 'monitoring',
      body: 'Watching.',
      notifiedAt: '2026-10-10T09:00:00.000Z',
      notifiedRecipientCount: count,
      createdAt: `2026-10-10T09:0${id.slice(-1)}:00.000Z`,
    })
    detail = incident({
      updates: [
        ...incident().updates,
        emailed('status_incident_update_2', 3),
        emailed('status_incident_update_3', 1),
        emailed('status_incident_update_4', 0),
      ],
    })
    renderEditor()
    expect(screen.getAllByText('Emailed 3 subscribers')).toHaveLength(1)
    expect(screen.getAllByText('Emailed 1 subscriber')).toHaveLength(1)
    expect(screen.getAllByText('No subscribers emailed')).toHaveLength(1)
    expect(screen.queryByText('Emailed subscribers')).toBeNull()
  })
})

describe('incident editor, a logged past incident', () => {
  it('offers no reopen: only the resolved stage can be posted to', () => {
    detail = incident({
      status: 'resolved',
      resolvedAt: '2026-10-10T09:00:00.000Z',
      backfilled: true,
      notifiedAt: null,
      notifySubscribers: false,
      notifiedSubscriberCount: null,
    })
    renderEditor()

    const stage = (name: string) => screen.getByRole('radio', { name: new RegExp(name) })
    for (const earlier of ['Investigating', 'Identified', 'Monitoring']) {
      expect(stage(earlier)).toBeDisabled()
    }
    expect(stage('Resolved')).toBeEnabled()
    expect(screen.queryByText(/reopen/)).toBeNull()
    // A logged past incident never emails, so there is nothing to choose.
    expect(screen.queryByRole('checkbox', { name: 'Notify subscribers' })).toBeNull()
  })

  it('still offers a reopen on a resolved incident that was live', () => {
    detail = incident({ status: 'resolved', resolvedAt: '2026-10-10T09:00:00.000Z' })
    renderEditor()
    expect(screen.getByRole('radio', { name: /Monitoring/ })).toBeEnabled()
  })
})

describe('incident editor, posting with a sidebar edit still pending', () => {
  // A completed window whose end has passed. Reopening it switches
  // auto-complete off server-side, or the sweep would complete it again.
  const completedWindow = () =>
    incident({
      kind: 'maintenance',
      title: 'Database upgrade',
      status: 'completed',
      impact: 'maintenance',
      scheduledStartAt: '2026-10-10T08:00:00.000Z',
      scheduledEndAt: '2026-10-10T09:00:00.000Z',
      resolvedAt: '2026-10-10T09:00:00.000Z',
      affectedComponents: [{ componentId: API, componentStatus: 'under_maintenance', name: 'API' }],
      updates: [
        {
          id: 'status_incident_update_1',
          status: 'completed',
          body: 'Done.',
          createdAt: '2026-10-10T09:00:00.000Z',
        },
      ],
    })
  type Save = { title: string; autoComplete: boolean }

  function editTitle(value: string) {
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    fireEvent.change(screen.getByDisplayValue(/^Database upgrade/), { target: { value } })
  }
  function reopenAsVerifying() {
    fireEvent.click(screen.getByRole('radio', { name: /Verifying/ }))
    fireEvent.change(screen.getByPlaceholderText(/What's the latest\?/), {
      target: { value: 'Still checking replicas.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reopen as Verifying' }))
  }

  it('saves the edit before posting, so it never lands on top of the reopen', async () => {
    vi.useFakeTimers()
    detail = completedWindow()
    const calls: string[] = []
    mockUpdate.mockImplementation(async (input: Save) => {
      calls.push(`save ${input.title}`)
      return { ...detail, title: input.title }
    })
    mockPost.mockImplementation(async () => {
      calls.push('post')
      return { ...detail, status: 'verifying', resolvedAt: null, autoComplete: false }
    })
    renderEditor()

    editTitle('Database upgrade, phase 2')
    reopenAsVerifying()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(calls).toEqual(['save Database upgrade, phase 2', 'post'])
  })

  it('takes the reopen into an edit made while the post is in flight', async () => {
    vi.useFakeTimers()
    detail = completedWindow()
    let finishPost!: () => void
    mockUpdate.mockImplementation(async (input: Save) => ({ ...detail, title: input.title }))
    mockPost.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishPost = () =>
            resolve({ ...detail, status: 'verifying', resolvedAt: null, autoComplete: false })
        })
    )
    renderEditor()

    reopenAsVerifying()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    editTitle('Database upgrade, phase 2')
    // The post answers (and the editor renders it) before the edit's
    // debounce runs out.
    await act(async () => {
      finishPost()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][0]).toMatchObject({
      title: 'Database upgrade, phase 2',
      autoComplete: false,
    })
  })

  it('does not post when the pending edit fails to save, and keeps the update', async () => {
    vi.useFakeTimers()
    detail = completedWindow()
    mockUpdate.mockRejectedValue(new Error('Could not save'))
    renderEditor()

    editTitle('Database upgrade, phase 2')
    reopenAsVerifying()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    // Posting now would act on the window as the database still has it.
    expect(mockPost).not.toHaveBeenCalled()
    expect(screen.getByPlaceholderText(/What's the latest\?/)).toHaveValue(
      'Still checking replicas.'
    )
  })

  it('keeps a window edit made while the post is in flight, on top of the post', async () => {
    const tz = process.env.TZ
    process.env.TZ = 'UTC'
    try {
      vi.useFakeTimers()
      detail = completedWindow()
      let finishPost!: () => void
      mockUpdate.mockImplementation(async (input: Save) => ({ ...detail, title: input.title }))
      mockPost.mockImplementation(
        () =>
          new Promise((resolve) => {
            finishPost = () =>
              resolve({
                ...detail,
                status: 'verifying',
                resolvedAt: null,
                scheduledStartAt: '2026-10-10T07:30:00.000Z',
                scheduledEndAt: '2026-10-10T09:30:00.000Z',
                autoComplete: false,
              })
          })
      )
      renderEditor()

      reopenAsVerifying()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      // The end moved by hand while the post is still on its way.
      const endField = screen.getByText('End').parentElement as HTMLElement
      fireEvent.click(within(endField).getByRole('button'))
      const times = document.querySelectorAll<HTMLInputElement>('input[type="time"]')
      fireEvent.change(times[times.length - 1], { target: { value: '11:00' } })
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
      await act(async () => {
        finishPost()
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000)
      })

      const field = (label: string) =>
        (screen.getByText(label).parentElement as HTMLElement).textContent ?? ''
      expect(field('End')).toContain('11:00')
      expect(field('Start')).toContain('07:30')
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      const save = mockUpdate.mock.calls[0][0] as {
        scheduledStartAt: Date
        scheduledEndAt: Date
        autoComplete: boolean
      }
      expect(save.scheduledEndAt.toISOString()).toBe('2026-10-10T11:00:00.000Z')
      expect(save.scheduledStartAt.toISOString()).toBe('2026-10-10T07:30:00.000Z')
      expect(save.autoComplete).toBe(false)
    } finally {
      process.env.TZ = tz
    }
  })
})

describe('incident page, updated on the page', () => {
  it('has the update box on the page, and no Add update or Comments tab', () => {
    renderEditor()
    expect(screen.getByPlaceholderText(/What's the latest\?/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Post update' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Add update' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Comments' })).toBeNull()
  })

  it('lists the updates newest first', () => {
    detail = incident({
      updates: [
        ...incident().updates,
        {
          id: 'status_incident_update_2',
          status: 'identified',
          body: 'Found it.',
          notifiedAt: null,
          createdAt: '2026-10-10T08:30:00.000Z',
        },
      ],
    })
    renderEditor()
    const bodies = [...document.querySelectorAll('[data-timeline="public"]')].map((li) =>
      li.textContent?.includes('Found it.') ? 'identified' : 'investigating'
    )
    expect(bodies).toEqual(['identified', 'investigating'])
  })

  it('says in one line that a backfilled incident was never emailed', () => {
    detail = incident({
      status: 'resolved',
      resolvedAt: '2026-10-10T09:00:00.000Z',
      backfilled: true,
      notifiedAt: null,
      notifySubscribers: false,
      notifiedSubscriberCount: null,
    })
    renderEditor()
    expect(
      screen.getByText('Backfilled incident: subscribers were never emailed.')
    ).toBeInTheDocument()
    expect(screen.getByText('Backfilled · no emails sent')).toBeInTheDocument()
  })
})

describe('incident page, without the right to publish', () => {
  it('offers no update box and no Delete, only the no-access state', () => {
    access = { canPublish: false, canManage: true }
    render(
      <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
        <IncidentPage incidentId={INCIDENT_ID} />
      </IntlProvider>
    )
    expect(screen.getByText('No access')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText(/What's the latest\?/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull()
    expect(screen.queryByText('Delete')).toBeNull()
  })

  it('offers both to someone who can publish', () => {
    render(
      <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
        <IncidentPage incidentId={INCIDENT_ID} />
      </IntlProvider>
    )
    expect(screen.queryByText('No access')).toBeNull()
    expect(screen.getByPlaceholderText(/What's the latest\?/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions' })).toBeInTheDocument()
  })
})

describe('incident page, the details in one place', () => {
  const titles = () => screen.queryAllByDisplayValue('Elevated errors')

  it('shows them in the column when there is room, with no Details button', () => {
    renderEditor()
    expect(screen.getByRole('heading', { name: 'Affected services' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
    // The title is renamed in the header.
    expect(titles()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    expect(titles()).toHaveLength(1)
  })

  it('below that, mounts them only in the sheet the Details button opens', () => {
    wide = false
    renderEditor()
    expect(titles()).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Edit title' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Affected services' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByRole('heading', { name: 'Affected services' })).toBeInTheDocument()
    expect(titles()).toHaveLength(1)
  })
})

describe('incident page, renaming in the header', () => {
  const heading = () => screen.getByRole('heading', { level: 1 })
  const edit = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Edit title' }))
    return screen.getByRole('textbox', { name: 'Title' })
  }

  it('keeps the new title on Enter and gives focus back to the pencil', () => {
    renderEditor()
    const field = edit()
    fireEvent.change(field, { target: { value: 'Slow API' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(heading()).toHaveTextContent('Slow API')
    expect(screen.getByRole('button', { name: 'Edit title' })).toHaveFocus()
  })

  it('puts the old title back on Escape', () => {
    renderEditor()
    const field = edit()
    fireEvent.change(field, { target: { value: 'Slow API' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(heading()).toHaveTextContent('Elevated errors')
  })

  it('shows the saved title again when the new one was not saved', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new Error('nope'))
    renderEditor()
    const field = edit()
    fireEvent.change(field, { target: { value: 'Slow API' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(heading()).toHaveTextContent('Elevated errors')
  })

  it("follows a teammate's rename", () => {
    const view = renderEditor()
    detail = incident({ title: 'API outage' })
    view.rerender(
      <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
        <IncidentReport incidentId={INCIDENT_ID} />
      </IntlProvider>
    )
    expect(heading()).toHaveTextContent('API outage')
  })
})

describe('incident page, a delete that fails', () => {
  it('says so and leaves the page as it was', async () => {
    const failure = new Error('nope')
    mockDelete.mockImplementation((_id: string, opts: { onError: (e: Error) => void }) =>
      opts.onError(failure)
    )
    renderEditor()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))

    expect(mockDelete).toHaveBeenCalledWith(INCIDENT_ID, expect.anything())
    expect(mockToastError).toHaveBeenCalledWith(failure, 'Something went wrong. Try again.')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByPlaceholderText(/What's the latest\?/)).toBeInTheDocument()
  })
})
