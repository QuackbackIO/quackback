import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const log = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}))

vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => log },
}))

vi.mock('@/lib/server/workspaces/workspace-context', () => ({
  getCurrentWorkspace: () => ({ workspaceKey: 'inst_a' }),
}))

describe('job-wake publisher', () => {
  beforeEach(() => {
    vi.resetModules()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response(null, { status: 202 }))
    log.info.mockReset()
    log.warn.mockReset()
    log.error.mockReset()
    log.debug.mockReset()
    delete process.env.QUACKBACK_JOB_WORKER_URL
    delete process.env.QUACKBACK_FLEET_INTERNAL_TOKEN
    process.env.QUACKBACK_ROLE = 'web'
  })

  afterEach(async () => {
    const { __resetJobWakePublisherForTests } = await import('../wake')
    __resetJobWakePublisherForTests()
    const { __resetAfterCommitForTests } = await import('@/lib/server/workspaces/after-commit')
    __resetAfterCommitForTests()
    delete process.env.QUACKBACK_ROLE
    delete process.env.QUACKBACK_JOB_WORKER_URL
    delete process.env.QUACKBACK_FLEET_INTERNAL_TOKEN
    vi.useRealTimers()
  })

  it('does not subscribe when ROLE is not web', async () => {
    process.env.QUACKBACK_ROLE = 'all'
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not subscribe on a worker, which claims its own commits in process', async () => {
    process.env.QUACKBACK_ROLE = 'worker'
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('subscribes on a prober, which runs no job loop, so a transition wakes the worker', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_ROLE = 'prober'
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { startJobWakePublisher, postJobWakeAbort } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))
    expect(body).toMatchObject({
      workspaceKey: 'inst_a',
      jobIds: ['job_01aaaaaaaaaaaaaaaaaaaaaaaa'],
    })
    // Aborts come from chat turns on web, never from a prober.
    postJobWakeAbort({ team: 't', channel: 'c', thread: 'h' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('posts a bare wake for the current workspace, so the worker looks at it again', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { postJobWake } = await import('../wake')
    postJobWake()
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))
    expect(body).toMatchObject({ workspaceKey: 'inst_a', jobIds: [] })
  })

  it('posts no bare wake off the web role, or without a worker to post to', async () => {
    vi.useFakeTimers()
    const { postJobWake } = await import('../wake')
    postJobWake()
    await vi.advanceTimersByTimeAsync(15)
    process.env.QUACKBACK_ROLE = 'worker'
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    postJobWake()
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('POSTs workspace key and job ids after commit, coalesced', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker.railway.internal:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'fleet-token'
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    noteDurableWork('inst_a', { jobId: 'job_01bbbbbbbbbbbbbbbbbbbbbbbb' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://worker.railway.internal:3000/api/internal/job-wake')
    expect(init.headers).toMatchObject({ authorization: 'Bearer fleet-token' })
    const body = JSON.parse(String(init.body)) as { workspaceKey: string; jobIds: string[] }
    expect(body.workspaceKey).toBe('inst_a')
    expect(body.jobIds.sort()).toEqual([
      'job_01aaaaaaaaaaaaaaaaaaaaaaaa',
      'job_01bbbbbbbbbbbbbbbbbbbbbbbb',
    ])
  })

  it('retries a failed POST and succeeds without throwing', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker.railway.internal:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'fleet-token'
    fetchMock
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(new Response(null, { status: 202 }))
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('retries a failing POST three times and does not throw', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker.railway.internal:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'fleet-token'
    fetchMock.mockRejectedValue(new Error('network down'))
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('does not subscribe when the fleet token is missing', async () => {
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(
      'QUACKBACK_FLEET_INTERNAL_TOKEN unset — job-wake publisher idle; poll is the floor'
    )
  })

  it('does not subscribe when the worker URL includes credentials', async () => {
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://user:pass@worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(
      { reason: 'credentials' },
      'QUACKBACK_JOB_WORKER_URL rejected — job-wake publisher idle; poll is the floor'
    )
  })

  it('does not subscribe when the worker URL is not http(s)', async () => {
    process.env.QUACKBACK_JOB_WORKER_URL = 'ftp://worker:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'token'
    const { startJobWakePublisher } = await import('../wake')
    startJobWakePublisher()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(
      { reason: 'protocol' },
      'QUACKBACK_JOB_WORKER_URL rejected — job-wake publisher idle; poll is the floor'
    )
  })

  it('retries a 503 and does not treat it as delivered', async () => {
    vi.useFakeTimers()
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker.railway.internal:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'fleet-token'
    fetchMock.mockResolvedValue(new Response(null, { status: 503 }))
    const { startJobWakePublisher } = await import('../wake')
    const { noteDurableWork } = await import('@/lib/server/workspaces/after-commit')
    startJobWakePublisher()
    noteDurableWork('inst_a', { jobId: 'job_01aaaaaaaaaaaaaaaaaaaaaaaa' })
    await vi.advanceTimersByTimeAsync(15)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('POSTs an abort payload immediately when the publisher can send', async () => {
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker.railway.internal:3000'
    process.env.QUACKBACK_FLEET_INTERNAL_TOKEN = 'fleet-token'
    const { postJobWakeAbort } = await import('../wake')
    postJobWakeAbort({ team: 'T1', channel: 'C1', thread: '1.2' })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toMatchObject({
      workspaceKey: 'inst_a',
      abort: { team: 'T1', channel: 'C1', thread: '1.2' },
    })
  })

  it('does not POST an abort when the fleet token is missing', async () => {
    process.env.QUACKBACK_JOB_WORKER_URL = 'http://worker:3000'
    const { postJobWakeAbort } = await import('../wake')
    postJobWakeAbort({ team: 'T1', channel: 'C1', thread: '1.2' })
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
