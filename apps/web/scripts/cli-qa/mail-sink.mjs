/** Loopback-only SMTP fixture. Retain the envelope, byte count and a digest
 * of Message-ID in memory. Discard all message content. Never relay. */
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'

export async function mailSink() {
  const sent = [],
    receipts = []
  let loseAck = false,
    holdGreeting = false
  let activeTransfers = 0,
    transferPeak = 0
  function holdNextGreeting() {
    holdGreeting = true
  }
  function loseNextAck() {
    loseAck = true
  }
  let remaining = 0,
    refused = 0,
    peak = 0
  function refuseNext(n) {
    if (remaining || !Number.isInteger(n) || n < 1 || n > 3)
      throw Error('Invalid fixture refusal count')
    remaining = n
  }
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    peak = Math.max(peak, sockets.size)
    let active = false
    function finishTransfer() {
      if (active) activeTransfers--
      active = false
    }
    socket.on('close', () => {
      finishTransfer()
      sockets.delete(socket)
    })
    socket.on('error', () => socket.destroy())
    socket.setTimeout(15000, () => socket.destroy())
    const say = (text) => socket.write(text + '\r\n')
    if (holdGreeting) {
      // Wait for the sending client's configured greeting timeout.
      holdGreeting = false
      socket.setTimeout(60000, () => socket.destroy())
      return
    }
    say('220 smtp.example.test ready')
    let buffer = '',
      reading = false,
      from = '',
      to = [],
      bytes = 0
    let headers = false,
      receipt
    socket.setEncoding('utf8')
    socket.on('data', (part) => {
      buffer += part
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n')
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (reading) {
          if (line !== '.') {
            if (headers && !line) headers = false
            if (headers && /^Message-ID:/i.test(line)) {
              receipt = createHash('sha256').update(line.slice(11).trim()).digest('hex')
            }
            bytes += Buffer.byteLength(line)
            continue
          }
          sent.push({ from, to, bytes })
          receipts.push(receipt)
          finishTransfer()
          reading = false
          // Simulate a lost final response after the receiving side accepted DATA.
          if (loseAck) {
            loseAck = false
            socket.destroy()
            return
          }
          say('250 accepted')
          continue
        }
        const address = line.match(/<([^>]*)>/)?.[1]
        switch (line.split(' ', 1)[0].toUpperCase()) {
          case 'EHLO':
          case 'HELO':
            say('250 smtp.example.test')
            break
          case 'MAIL':
            // A definite temporary refusal before DATA. No message accepted.
            if (remaining > 0) {
              remaining--
              refused++
              say('451 try again later')
              break
            }
            if (!active) {
              active = true
              activeTransfers++
              transferPeak = Math.max(transferPeak, activeTransfers)
            }
            from = address
            to = []
            bytes = 0
            say('250 sender')
            break
          case 'RCPT':
            to.push(address)
            say('250 recipient')
            break
          case 'DATA':
            headers = true
            receipt = undefined
            reading = true
            say('354 finish with a dot')
            break
          case 'QUIT':
            socket.end('221 bye\r\n')
            break
          default:
            say('502 unknown command')
        }
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const env = {
    EMAIL_FROM: 'workspace@example.test',
    EMAIL_SMTP_HOST: '127.0.0.1',
    EMAIL_SMTP_PORT: String(server.address().port),
    EMAIL_SMTP_SECURE: 'false',
  }
  return {
    sent,
    receipts,
    env,
    refuseNext,
    loseNextAck,
    holdNextGreeting,
    get transferPeak() {
      return transferPeak
    },
    get refused() {
      return refused
    },
    get peak() {
      return peak
    },
    async close() {
      const done = once(server, 'close')
      server.close()
      for (const socket of sockets) socket.destroy()
      await done
      sent.length = 0
      receipts.length = 0
    },
  }
}
