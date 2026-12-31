// @vitest-environment node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { MAX_EMAIL_ATTACHMENT_BYTES } from '@quackback/email'
import { withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import { resolveEmailAttachments } from '../conversation.email-attachments'

it.each(['over budget', 'unknown size'])(
  'releases the storage connection for a linked legacy attachment (%s)',
  async (size) => {
    let closed = false
    const server = createServer((_req, res) => {
      res.on('close', () => {
        closed = true
      })
      if (size === 'over budget') res.setHeader('Content-Length', MAX_EMAIL_ATTACHMENT_BYTES + 1)
      // Leave the download in progress until the reader cancels it.
      res.write('first chunk')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing test server address')
      const storage = { endpoint: `http://127.0.0.1:${address.port}`, forcePathStyle: true }
      const result = await withWorkspace(
        'mail',
        () =>
          resolveEmailAttachments([
            {
              url: '/api/storage/files/a.pdf',
              name: 'a.pdf',
              contentType: 'application/pdf',
              size: 10,
            },
          ]),
        { storage }
      )

      expect(result.linked).toHaveLength(1)
      await vi.waitFor(() => expect(closed).toBe(true))
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }
)
