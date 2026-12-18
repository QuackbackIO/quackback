/**
 * The server entry caps every request body before the framework handler, and
 * so before any route or server function, sees the request.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const frameworkFetch = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-start/server-entry', () => ({
  default: { fetch: frameworkFetch },
  createServerEntry: (entry: unknown) => entry,
}))
vi.mock('@/lib/server/boot-config', () => ({ assertBootConfigurationOrExit: () => undefined }))
vi.mock('@/lib/server/startup', () => ({
  installEmailSettings: async () => undefined,
  logStartupBanner: () => undefined,
}))
vi.mock('@/lib/server/runtime-error-log', () => ({ installRuntimeErrorLog: () => undefined }))
vi.mock('@/lib/server/process-role', () => ({ isRemoteProber: () => true }))

import entry from '../server'
import { PUBLIC_REQUEST_BODY_LIMIT } from '@/lib/server/request-body-limit'

const serverEntry = entry as unknown as { fetch: (request: Request) => Promise<Response> }

function post(path: string, bytes: number): Request {
  return new Request(`http://acme.example${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(bytes) },
    body: 'x',
  })
}

describe('server entry', () => {
  beforeEach(() => {
    frameworkFetch.mockReset()
    frameworkFetch.mockImplementation(async () => new Response('handled'))
  })

  it('answers 413 for an oversized body on a public endpoint without running the handler', async () => {
    for (const path of [
      '/api/widget/identify',
      '/api/auth/sign-in/email',
      '/api/integrations/github/webhook',
    ]) {
      const response = await serverEntry.fetch(post(path, PUBLIC_REQUEST_BODY_LIMIT + 1))
      expect(response.status, path).toBe(413)
    }
    expect(frameworkFetch).not.toHaveBeenCalled()
  })

  it('hands a body within the limit to the handler', async () => {
    const request = post('/api/widget/identify', 512)
    const response = await serverEntry.fetch(request)
    expect(response.status).toBe(200)
    expect(frameworkFetch).toHaveBeenCalledWith(request)
  })
})
