// An offline inbox can fan out several visitor messages to every teammate at
// once. Exercise the actual transport against a local relay with a small cap.
import { createServer, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { sendingAs } from './brands'

const UNCERTAIN = 'missing-ack@inbox.example'
const SLOW_ACK = 'slow-ack@inbox.example'

/**
 * A local relay that accepts at most five connections, plus the transport
 * pointed at it. The transport is a module singleton bound to the first relay
 * it sees, so each test loads its own copy of the module.
 */
async function startRelay() {
  const sockets = new Set<Socket>()
  const relay = {
    delivered: [] as string[],
    refused: 0,
    /** Arm to close the next already-used connection as it starts a message. */
    dropNextReuse: false,
    reuseDrops: 0,
  }
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    if (sockets.size > 5) {
      relay.refused++
      socket.end('421 Too many connections\r\n')
      return
    }

    let recipient = ''
    let inBody = false
    let accepted = 0
    socket.write('220 test ready\r\n')
    createInterface({ input: socket }).on('line', (line) => {
      if (inBody) {
        if (line !== '.') return
        inBody = false
        // Simulate a relay that accepted the content but lost the final
        // acknowledgement.
        const first = recipient === UNCERTAIN && !relay.delivered.includes(UNCERTAIN)
        relay.delivered.push(recipient)
        accepted++
        if (recipient === SLOW_ACK) {
          // The relay has the message. Only its final response is slow.
          const reply = setTimeout(() => socket.write('250 OK\r\n'), 16_000)
          socket.once('close', () => clearTimeout(reply))
          return
        }
        if (first) {
          socket.destroy()
          return
        }
      } else if (line.startsWith('MAIL FROM:') && relay.dropNextReuse && accepted > 0) {
        // Simulate a relay that hung up on an idle pooled connection: the
        // next message finds it dead before any of its content was read.
        relay.dropNextReuse = false
        relay.reuseDrops++
        socket.destroy()
        return
      } else if (line.startsWith('RCPT TO:')) {
        recipient = line.split('<')[1]!.split('>')[0]!
      } else if (line === 'DATA') {
        inBody = true
        socket.write('354 Go ahead\r\n')
        return
      } else if (line === 'QUIT') {
        socket.end('221 Bye\r\n')
        return
      }
      socket.write('250 OK\r\n')
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test relay port')
  for (const key of [
    'EMAIL_RESEND_API_KEY',
    'RESEND_API_KEY',
    'EMAIL_SES_ACCESS_KEY_ID',
    'EMAIL_SMTP_USER',
    'EMAIL_SMTP_PASS',
  ])
    vi.stubEnv(key, undefined)
  vi.stubEnv('EMAIL_SMTP_HOST', '127.0.0.1')
  vi.stubEnv('EMAIL_SMTP_PORT', String(address.port))
  vi.stubEnv('EMAIL_SMTP_SECURE', 'false')
  vi.resetModules()
  const { sendRawEmail } = await import('../index')
  const send = (to: string) =>
    sendRawEmail({
      from: sendingAs('support@team.example'),
      to,
      subject: 'New message',
      html: '<p>Hello</p>',
    })
  closeRelay = async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return { relay, send }
}

let closeRelay: (() => Promise<void>) | undefined

// The first load of the module is slow; keep it off the tests' own clock.
beforeAll(async () => {
  await import('../index')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await closeRelay?.()
  closeRelay = undefined
})

it('delivers an SMTP burst once per address without exhausting the relay', async () => {
  const { relay, send } = await startRelay()
  const team = Array.from({ length: 17 }, (_, i) => 'agent-' + i + '@inbox.example')
  const sent = await Promise.allSettled(team.map(send))
  expect(relay.refused).toBe(0)
  expect(relay.delivered.sort()).toEqual(team.sort())
  expect(sent.every((result) => result.status === 'fulfilled' && result.value.sent)).toBe(true)

  // A connection lost after the relay took the content is reported as a
  // failure and the transport does not send the content again by itself.
  await expect(send(UNCERTAIN)).rejects.toThrow()
  expect(relay.delivered.filter((to) => to === UNCERTAIN)).toEqual([UNCERTAIN])
})

it('still delivers when the relay has closed a pooled connection it reuses', async () => {
  const { relay, send } = await startRelay()
  const first = 'agent-first@inbox.example'
  const second = 'agent-second@inbox.example'
  expect((await send(first)).sent).toBe(true)

  // The relay read none of the second message, so the pool can safely hand it
  // to another connection. Nothing above the transport retries this failure.
  relay.dropNextReuse = true
  expect((await send(second)).sent).toBe(true)
  expect(relay.reuseDrops).toBe(1)
  expect(relay.delivered).toEqual([first, second])
})

it('waits for a slow final SMTP acknowledgement after delivery', { timeout: 40_000 }, async () => {
  const { relay, send } = await startRelay()
  expect((await send(SLOW_ACK)).sent).toBe(true)
  expect(relay.delivered).toEqual([SLOW_ACK])
})
