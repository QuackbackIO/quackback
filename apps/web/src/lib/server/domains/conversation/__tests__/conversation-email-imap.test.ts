/**
 * IMAP poller core: env config gating, the fetch/ingest/mark-seen loop with
 * per-message error isolation, and the two response parsers. The socket layer
 * is not exercised here — pollOnce runs against a fake client.
 */
import { createServer, type Server } from 'node:net'
import type { AddressInfo } from 'node:net'
import { describe, it, expect, vi } from 'vitest'
import {
  createImapClient,
  readImapConfig,
  pollOnce,
  parseSearchUids,
  parseFetchLiteral,
  type ImapClient,
  type RawImapMessage,
} from '../conversation.email-imap'
import { parseRawEmail, type ParsedInboundEmail } from '../conversation.email-inbound'
import type { IngestInboundResult } from '../conversation.email-inbound.service'

describe('readImapConfig', () => {
  it('returns null unless the IMAP provider is explicitly selected', () => {
    expect(readImapConfig({})).toBeNull()
    expect(readImapConfig({ IMAP_HOST: 'h', IMAP_USER: 'u', IMAP_PASSWORD: 'p' })).toBeNull()
    expect(readImapConfig({ EMAIL_INBOUND_PROVIDER: 'resend' })).toBeNull()
  })

  it('reads discrete fields (TLS on by default, port derived)', () => {
    expect(
      readImapConfig({
        EMAIL_INBOUND_PROVIDER: 'imap',
        IMAP_HOST: 'imap.example.com',
        IMAP_USER: 'support@example.com',
        IMAP_PASSWORD: 'secret',
      })
    ).toEqual({
      host: 'imap.example.com',
      port: 993,
      user: 'support@example.com',
      password: 'secret',
      tls: true,
      mailbox: 'INBOX',
    })
  })

  it('honors IMAP_TLS=false (plaintext port 143) and a custom mailbox', () => {
    const config = readImapConfig({
      EMAIL_INBOUND_PROVIDER: 'imap',
      IMAP_HOST: 'h',
      IMAP_USER: 'u',
      IMAP_PASSWORD: 'p',
      IMAP_TLS: 'false',
      IMAP_MAILBOX: 'Support',
    })
    expect(config).toMatchObject({ tls: false, port: 143, mailbox: 'Support' })
  })

  it('returns null when credentials are incomplete', () => {
    expect(
      readImapConfig({ EMAIL_INBOUND_PROVIDER: 'imap', IMAP_HOST: 'h', IMAP_USER: 'u' })
    ).toBeNull()
  })
})

/** A fake mailbox: raw messages in, mark-seen calls recorded. */
function fakeClient(messages: RawImapMessage[]): ImapClient & { seen: number[]; closed: boolean } {
  const seen: number[] = []
  return {
    seen,
    closed: false,
    fetchUnseen: async () => messages,
    markSeen: async (uid: number) => {
      seen.push(uid)
    },
    close: async function (this: { closed: boolean }) {
      this.closed = true
    },
  }
}

const rawWithBody = (body: string) =>
  ['From: jane@example.com', 'To: reply+x@d', 'Message-ID: <m@x>', '', body].join('\r\n')

describe('pollOnce', () => {
  it('ingests each unseen message and marks it seen', async () => {
    const client = fakeClient([
      { uid: 1, raw: rawWithBody('one') },
      { uid: 2, raw: rawWithBody('two') },
    ])
    const ingest = vi.fn(async (): Promise<IngestInboundResult> => ({
      status: 'ingested',
      conversationId: 'conversation_x' as never,
    }))

    const result = await pollOnce(client, ingest)

    expect(result).toEqual({ fetched: 2, ingested: 2, failed: 0 })
    expect(ingest).toHaveBeenCalledTimes(2)
    expect(client.seen).toEqual([1, 2])
  })

  it('marks a routable-but-dropped message seen so it is not reprocessed', async () => {
    const client = fakeClient([{ uid: 5, raw: rawWithBody('spam') }])
    const ingest = async (): Promise<IngestInboundResult> => ({ status: 'suppressed' })

    const result = await pollOnce(client, ingest)

    expect(result).toEqual({ fetched: 1, ingested: 0, failed: 0 })
    expect(client.seen).toEqual([5])
  })

  it('leaves a message unseen (for retry) when ingest throws, and isolates it', async () => {
    const client = fakeClient([
      { uid: 1, raw: rawWithBody('boom') },
      { uid: 2, raw: rawWithBody('ok') },
    ])
    const ingest = vi
      .fn<() => Promise<IngestInboundResult>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce({ status: 'ingested', conversationId: 'conversation_x' as never })

    const result = await pollOnce(client, ingest)

    expect(result).toEqual({ fetched: 2, ingested: 1, failed: 1 })
    // uid 1 failed and stays unseen; uid 2 processed and marked.
    expect(client.seen).toEqual([2])
  })

  it('passes the parsed message (not the raw) to ingest', async () => {
    const client = fakeClient([{ uid: 1, raw: rawWithBody('hello there') }])
    let received: ParsedInboundEmail | undefined
    await pollOnce(client, async (parsed) => {
      received = parsed
      return { status: 'ingested', conversationId: 'conversation_x' as never }
    })
    expect(received?.from).toBe('jane@example.com')
    expect(received?.text).toBe('hello there')
    expect(received?.html).toBeUndefined()
  })

  it('passes an HTML-only message through with html set (not dropped as empty)', async () => {
    const raw = [
      'From: jane@example.com',
      'To: reply+x@d',
      'Message-ID: <m@x>',
      'Content-Type: text/html',
      '',
      '<p>only html here</p>',
    ].join('\r\n')
    const client = fakeClient([{ uid: 7, raw }])
    let received: ParsedInboundEmail | undefined
    const ingest = vi.fn(async (parsed: ParsedInboundEmail): Promise<IngestInboundResult> => {
      received = parsed
      return { status: 'ingested', conversationId: 'conversation_x' as never }
    })

    const result = await pollOnce(client, ingest)

    expect(result).toEqual({ fetched: 1, ingested: 1, failed: 0 })
    expect(received?.text).toBe('')
    expect(received?.html).toBe('<p>only html here</p>')
  })

  it('marks a message that cannot be parsed seen, and carries on with the rest', async () => {
    const client = fakeClient([
      { uid: 1, raw: rawWithBody('unreadable') },
      { uid: 2, raw: rawWithBody('ok') },
    ])
    const ingest = vi.fn(async (): Promise<IngestInboundResult> => ({
      status: 'ingested',
      conversationId: 'conversation_x' as never,
    }))
    const parse = vi.fn((raw: string | Uint8Array) => {
      if (String(raw).includes('unreadable')) throw new SyntaxError('cannot read this message')
      return parseRawEmail(raw)
    })

    const first = await pollOnce(client, ingest, parse)

    // Parsing the same bytes fails the same way every time, so the message is
    // marked seen: left unseen it would be fetched and fail on every poll.
    expect(first).toEqual({ fetched: 2, ingested: 1, failed: 1 })
    expect(client.seen).toEqual([1, 2])
    expect(ingest).toHaveBeenCalledTimes(1)
  })

  it('ingests a message with a 1 MB multipart boundary and marks it seen', async () => {
    const boundary = 'b'.repeat(1024 * 1024)
    const raw = [
      'From: jane@example.com',
      'To: reply+x@d',
      'Message-ID: <m@x>',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain',
      '',
      'plain words',
      `--${boundary}--`,
      '',
    ].join('\r\n')
    const client = fakeClient([
      { uid: 1, raw: Buffer.from(raw, 'latin1') },
      { uid: 2, raw: rawWithBody('ok') },
    ])
    const received: ParsedInboundEmail[] = []
    const ingest = async (parsed: ParsedInboundEmail): Promise<IngestInboundResult> => {
      received.push(parsed)
      return { status: 'ingested', conversationId: 'conversation_x' as never }
    }

    const result = await pollOnce(client, ingest)

    expect(result).toEqual({ fetched: 2, ingested: 2, failed: 0 })
    expect(client.seen).toEqual([1, 2])
    expect(received[0]?.text).toContain('plain words')
  })
})

describe('parseSearchUids', () => {
  it('reads uids from an untagged SEARCH response', () => {
    expect(parseSearchUids('* SEARCH 1 4 9\r\nA1 OK done\r\n')).toEqual([1, 4, 9])
  })
  it('returns [] for an empty search', () => {
    expect(parseSearchUids('* SEARCH\r\nA1 OK done\r\n')).toEqual([])
  })
})

describe('parseFetchLiteral', () => {
  it('extracts exactly the declared literal length (CRLFs in the body are safe)', () => {
    const body = 'Subject: hi\r\n\r\nline one\r\nline two'
    const response = `* 1 FETCH (BODY[] {${body.length}}\r\n${body})\r\nA2 OK done\r\n`
    expect(parseFetchLiteral(response)).toBe(body)
  })
  it('returns null when there is no literal', () => {
    expect(parseFetchLiteral('* 1 FETCH (FLAGS (\\Seen))\r\nA2 OK done\r\n')).toBeNull()
  })
})

describe('the socket client', () => {
  /**
   * A mailbox holding one message, speaking just enough IMAP for the client:
   * greeting, LOGIN, SELECT, UID SEARCH, UID FETCH with a literal, LOGOUT.
   */
  function fakeImapServer(message: Buffer, chunkBytes = message.length): Promise<Server> {
    const server = createServer((socket) => {
      socket.setNoDelay(true)
      socket.write('* OK ready\r\n')
      let pending = ''
      socket.on('data', (chunk) => {
        pending += chunk.toString('latin1')
        let end: number
        while ((end = pending.indexOf('\r\n')) !== -1) {
          const line = pending.slice(0, end)
          pending = pending.slice(end + 2)
          const [tag, ...rest] = line.split(' ')
          const command = rest.join(' ')
          if (command.startsWith('UID SEARCH')) socket.write('* SEARCH 7\r\n')
          if (command.startsWith('UID FETCH')) {
            socket.write(`* 1 FETCH (UID 7 BODY[] {${message.length}}\r\n`)
            // In pieces, each flushed before the next, so the client sees the
            // message arrive across many reads.
            let sent = 0
            const sendNext = (): void => {
              if (sent >= message.length) {
                socket.write(`)\r\n${tag} OK done\r\n`)
                return
              }
              const piece = message.subarray(sent, sent + chunkBytes)
              sent += piece.length
              socket.write(piece, () => setImmediate(sendNext))
            }
            sendNext()
            continue
          }
          socket.write(`${tag} OK done\r\n`)
          if (command === 'LOGOUT') socket.end()
        }
      })
    })
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
  }

  it('delivers a message in a legacy charset sent as 8bit, byte for byte', async () => {
    // "Привет, счёт неверный" in KOI8-R (bytes from iconv), then an ASCII line
    // that only survives when the literal is measured in octets.
    const message = Buffer.concat([
      Buffer.from(
        [
          'From: =?KOI8-R?B?6dfBziDwxdTSz9c=?= <ivan@example.com>',
          'To: reply+x@d',
          'Message-ID: <koi8@example.com>',
          'Content-Type: text/plain; charset=koi8-r',
          'Content-Transfer-Encoding: 8bit',
          '',
          '',
        ].join('\r\n'),
        'latin1'
      ),
      Buffer.from('f0d2c9d7c5d42c20d3dea3d420cec5d7c5d2ced9ca', 'hex'),
      Buffer.from('\r\nlast line', 'latin1'),
    ])
    const server = await fakeImapServer(message)
    try {
      const client = await createImapClient({
        host: '127.0.0.1',
        port: (server.address() as AddressInfo).port,
        user: 'u',
        password: 'p',
        tls: false,
        mailbox: 'INBOX',
      })
      const ingested: ParsedInboundEmail[] = []
      const result = await pollOnce(client, async (email) => {
        ingested.push(email)
        return { status: 'ingested', conversationId: 'conversation_x' as never }
      })
      await client.close()

      expect(result).toEqual({ fetched: 1, ingested: 1, failed: 0 })
      expect(ingested[0]!.from).toBe('Иван Петров <ivan@example.com>')
      expect(ingested[0]!.text).toBe('Привет, счёт неверный\nlast line')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it.each([1, 3, 7])(
    'counts the literal in octets when multi-byte text arrives %i bytes at a time',
    async (chunkBytes) => {
      // 2-, 3- and 4-byte UTF-8 characters and line breaks, cut mid-character.
      const body = 'Größe 会话已过期 😀\r\nzweite Zeile: 王芳\r\nlast line'
      const message = Buffer.from(
        [
          'From: Jörg Müßig <j@example.com>',
          'To: reply+x@d',
          'Message-ID: <utf8@example.com>',
          'Content-Type: text/plain; charset=utf-8',
          'Content-Transfer-Encoding: 8bit',
          '',
          body,
        ].join('\r\n'),
        'utf8'
      )
      const server = await fakeImapServer(message, chunkBytes)
      try {
        const client = await createImapClient({
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          user: 'u',
          password: 'p',
          tls: false,
          mailbox: 'INBOX',
        })
        const fetched = await client.fetchUnseen()
        await client.close()

        expect(fetched).toHaveLength(1)
        expect(Buffer.from(fetched[0]!.raw as Uint8Array).equals(message)).toBe(true)
        const { parseRawEmail } = await import('../conversation.email-inbound')
        const parsed = parseRawEmail(fetched[0]!.raw)
        expect(parsed.from).toBe('Jörg Müßig <j@example.com>')
        expect(parsed.text).toBe(body.replace(/\r\n/g, '\n'))
      } finally {
        await new Promise((resolve) => server.close(resolve))
      }
    }
  )
})
