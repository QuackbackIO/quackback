import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { integrationSyncOperations } from '@/lib/server/db'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { personalContext } from './personal-context'
import {
  listTicketIssues,
  listPostIssues,
  linkIssue,
  removeIssue,
  previewIssue,
  sendIssue,
  issueStatus,
  search,
  statuses,
} from '../issues'

const services = vi.hoisted(() => ({
  assertTicketVisible: vi.fn(),
  assertPostViewable: vi.fn(),
  getPostExternalLinks: vi.fn(),
  listTicketExternalLinks: vi.fn(),
  linkTicketToIssue: vi.fn(),
  unlinkTicketIssue: vi.fn(),
  listLinkableTrackers: vi.fn(),
  reviewIssue: vi.fn(),
  createIssueForTicket: vi.fn(),
  getActiveTrackerIntegration: vi.fn(),
  syncSourceForActor: vi.fn(),
  searchTracker: vi.fn(),
  externalStatuses: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('../../tickets/ticket.service', () => services)
vi.mock('../../tickets/ticket-external-links.service', () => services)
vi.mock('../../tickets/issue-review', () => services)
vi.mock('../../posts/post.access', () => services)
vi.mock('../../posts/post.cascade-delete', () => services)
vi.mock('@/lib/server/integrations/manual-links', () => services)
vi.mock('@/lib/server/integrations/remote-lookup', () => services)
vi.mock('@/lib/server/integrations/sync/eligibility', () => services)
vi.mock('@/lib/server/integrations', () => ({
  getIntegration: (provider: string) =>
    provider === 'github'
      ? { externalLinks: { search: vi.fn() }, listExternalStatuses: vi.fn() }
      : undefined,
}))

const auth = personalContext(['write:chat', 'write:account', 'read:feedback'])
const ticketId = createId('ticket'),
  postId = createId('post')
const caller = expect.objectContaining({
  principalId: auth.principalId,
  scopePrincipalId: auth.scopePrincipalId,
})
const tracker = { provider: 'github' }
const url = (q = '') => new URL('https://workspace.example.test/api/v1/test?provider=github' + q)
beforeEach(() => vi.resetAllMocks())

it('checks ticket and post visibility before listing links', async () => {
  const unavailable = new NotFoundError('NOT_FOUND', 'Unavailable')
  services.assertTicketVisible.mockRejectedValueOnce(unavailable)
  services.assertPostViewable.mockRejectedValueOnce(unavailable)
  await expect(listTicketIssues(auth, ticketId)).rejects.toBe(unavailable)
  await expect(listPostIssues(auth, postId)).rejects.toBe(unavailable)
  expect(services.assertTicketVisible).toHaveBeenCalledWith(ticketId, caller)
  expect(services.assertPostViewable).toHaveBeenCalledWith(postId, caller)
  expect(services.listTicketExternalLinks).not.toHaveBeenCalled()
  expect(services.listLinkableTrackers).not.toHaveBeenCalled()
  expect(services.getPostExternalLinks).not.toHaveBeenCalled()
})
it('keeps link identifiers and display fields without forwarding the external URL', async () => {
  const id = createId('ticket_external_link'),
    createdAt = new Date()
  const details = { id, integrationType: 'github', externalId: '23', remoteTitle: 'Task' }
  const link = { ...details, externalUrl: 'https://example.test/item' }
  services.listTicketExternalLinks.mockResolvedValue([{ ...link, createdAt }])
  services.linkTicketToIssue.mockResolvedValue({ ...link, createdAt })
  services.listLinkableTrackers.mockResolvedValue([tracker])
  services.getPostExternalLinks.mockResolvedValue({ links: [link] })
  expect(await listTicketIssues(auth, ticketId)).toEqual({
    links: [{ ...details, createdAt: createdAt.toISOString() }],
    trackers: [tracker],
  })
  expect(await listPostIssues(auth, postId)).toEqual([details])
  const result = await linkIssue(auth, ticketId, { ...tracker, reference: 'org/repo#23' })
  expect(result).toEqual({ ...details, createdAt: createdAt.toISOString() })
  expect(services.linkTicketToIssue).toHaveBeenCalledWith(ticketId, 'org/repo#23', caller, 'github')
  await removeIssue(auth, ticketId, id)
  expect(services.unlinkTicketIssue).toHaveBeenCalledWith(ticketId, id, caller)
})
it('checks source eligibility before reviewing a ticket, omitting customer text by default', async () => {
  services.syncSourceForActor.mockResolvedValueOnce(false).mockResolvedValue(true)
  services.getActiveTrackerIntegration.mockResolvedValue(tracker)
  await expect(previewIssue(auth, ticketId, url())).rejects.toMatchObject({
    code: 'TICKET_NOT_FOUND',
  })
  expect(services.getActiveTrackerIntegration).not.toHaveBeenCalled()
  expect(services.reviewIssue).not.toHaveBeenCalled()
  await previewIssue(auth, ticketId, url())
  expect(services.syncSourceForActor).toHaveBeenCalledWith(
    { sourceType: 'ticket', sourceId: ticketId },
    caller
  )
  expect(services.reviewIssue).toHaveBeenCalledWith(ticketId, tracker, 'omit', caller)
  await previewIssue(auth, ticketId, url('&message=include'))
  expect(services.reviewIssue).toHaveBeenLastCalledWith(ticketId, tracker, 'include', caller)
})
it('carries the personal approver, initiating key, revision and message choice through dispatch', async () => {
  const input = { ...tracker, message: 'omit' as const, revision: 'a'.repeat(64) }
  await expect(
    sendIssue({ ...auth, apiKey: { ...auth.apiKey, kind: 'workspace' } }, ticketId, input)
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(services.createIssueForTicket).not.toHaveBeenCalled()
  await sendIssue(auth, ticketId, input)
  expect(services.createIssueForTicket).toHaveBeenCalledExactlyOnceWith(
    ticketId,
    'github',
    caller,
    {
      who: {
        principalId: auth.scopePrincipalId,
        key: { id: auth.apiKey.id, prefix: auth.apiKey.keyPrefix },
      },
      revision: input.revision,
      message: 'omit',
    }
  )
})
it('looks up the selected tracker and returns only documented issue and status fields', async () => {
  services.searchTracker.mockResolvedValue([
    { externalId: '23', title: 'Task', url: 'https://example.test/item', displayId: 'org/repo#23' },
  ])
  expect(await search(url('&query=task'))).toEqual([
    { externalId: '23', displayId: 'org/repo#23', title: 'Task' },
  ])
  expect(services.searchTracker).toHaveBeenCalledExactlyOnceWith('github', 'task')
  services.externalStatuses.mockResolvedValue([{ id: '23', name: 'Ready', details: 'internal' }])
  expect(await statuses(url())).toEqual([{ id: '23', name: 'Ready' }])
  await expect(search(url('&query=' + 'x'.repeat(161)))).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  })
  expect(services.searchTracker).toHaveBeenCalledOnce()
})
it('distinguishes an unconfigured destination, a changed connection and no matches', async () => {
  services.searchTracker
    .mockRejectedValueOnce(new ValidationError('NOT_CONFIGURED', 'No selection'))
    .mockRejectedValueOnce(new ValidationError('CONNECTION_CHANGED', 'Reselect'))
    .mockResolvedValueOnce([])
  for (const code of ['SYNC_CONNECTION_UNAVAILABLE', 'SYNC_CONNECTION_CHANGED'])
    await expect(search(url('&query=task'))).rejects.toMatchObject({ code })
  expect(await search(url('&query=task'))).toEqual([])
})
const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('issue creation progress', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('reads the operation only for the visible ticket and its outbound create request', async () => {
    const base = {
      integrationId: createId('integration'),
      installation: 'example',
      provider: 'github',
      direction: 'outbound',
      sourceType: 'ticket',
      sourceId: ticketId,
      kind: 'create',
      destination: {},
      destinationKey: 'example',
    }
    const [operation, ...others] = await testDb
      .insert(integrationSyncOperations)
      .values(
        [{}, { kind: 'update' }, { sourceType: 'post' }, { direction: 'inbound' }].map(
          (fields) => ({ ...base, ...fields, operationKey: crypto.randomUUID() })
        )
      )
      .returning()
    const id = operation!.id
    services.assertTicketVisible.mockRejectedValueOnce(
      new NotFoundError('TICKET_NOT_FOUND', 'Unavailable')
    )
    await expect(issueStatus(auth, ticketId, id)).rejects.toMatchObject({
      code: 'TICKET_NOT_FOUND',
    })
    expect(services.assertTicketVisible).toHaveBeenCalledWith(ticketId, caller)
    await expect(issueStatus(auth, createId('ticket'), id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    for (const row of others)
      await expect(issueStatus(auth, ticketId, row.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await issueStatus(auth, ticketId, id)).toEqual({
      operationId: id,
      state: operation!.state,
      provider: 'github',
      updatedAt: operation!.updatedAt.toISOString(),
    })
  })
})
