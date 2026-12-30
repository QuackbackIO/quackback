import { setTimeout as delay } from 'node:timers/promises'
import { test, expect } from '../../support/fixtures'
import { supportEnv } from '../../support/env'
import { mintVisitor } from '../../support/widget-portal'
import { portalCustomer } from '../../product/feedback-portal'

for (const surface of ['portal', 'widget']) {
  test(
    `A slow ${surface} upload reaches file validation`,
    { tag: '@nightly' },
    async ({ browser, marker }) => {
      const headers = new Headers()
      if (surface === 'portal') {
        const { context } = await portalCustomer(browser, marker)
        const cookies = await context.cookies()
        headers.set('cookie', cookies.map(({ name, value }) => `${name}=${value}`).join('; '))
      } else {
        const { token } = await mintVisitor({ email: marker + '@customers.example' })
        headers.set('authorization', `Bearer ${token}`)
      }

      // Send continuously past Bun's default timeout. Invalid PNG bytes prove the
      // whole form arrived without depending on a write to object storage.
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(128 * 1024)], { type: 'image/png' }), 'slow.png')
      const encoded = new Response(form)
      const bytes = new Uint8Array(await encoded.arrayBuffer())
      headers.set('content-type', encoded.headers.get('content-type')!)
      headers.set('content-length', String(bytes.length))
      let offset = 0
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (offset) await delay(500)
          controller.enqueue(bytes.subarray(offset, offset + 4096))
          offset += 4096
          if (offset >= bytes.length) controller.close()
        },
      })
      const url = `http://127.0.0.1:${supportEnv().port}/api/${surface}/upload`
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        duplex: 'half',
      } as RequestInit)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'File content does not match its type' })
    }
  )
}
