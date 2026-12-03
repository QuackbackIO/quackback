/**
 * A scripted DNS server on UDP for tests: the DNS monitor's unit tests and
 * the e2e suites' fake target (e2e/support/stand-ins/monitor-target.ts) point
 * the probe's resolver at it.
 *
 * Answers are scripted per name: records by type, or an rcode (`nxdomain`,
 * `servfail`, `refused`), or `drop` to never answer. A name with no script
 * is NXDOMAIN; a scripted name with no records of the asked type is an empty
 * NOERROR answer. Every query is recorded.
 */
import { createSocket, type Socket } from 'node:dgram'

export type DnsStubType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS'

export interface DnsStubScript {
  records?: Partial<{
    A: string[]
    AAAA: string[]
    CNAME: string[]
    NS: string[]
    MX: Array<{ priority: number; exchange: string }>
    /** Each record is a list of character strings. */
    TXT: string[][]
  }>
  rcode?: 'nxdomain' | 'servfail' | 'refused'
  /** Never answer, so the client times out. */
  drop?: boolean
}

export interface DnsStubQuery {
  name: string
  type: string
}

const TYPE_CODES: Record<DnsStubType, number> = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28 }
const TYPE_NAMES = new Map(Object.entries(TYPE_CODES).map(([name, code]) => [code, name]))
const RCODES = { nxdomain: 3, servfail: 2, refused: 5 } as const

function encodeName(name: string): Buffer {
  const parts = name
    .replace(/\.$/, '')
    .split('.')
    .filter(Boolean)
    .map((label) => {
      const bytes = Buffer.from(label, 'ascii')
      return Buffer.concat([Buffer.from([bytes.length]), bytes])
    })
  return Buffer.concat([...parts, Buffer.from([0])])
}

function expandIpv6(text: string): Buffer {
  const [head, tail] = text.includes('::') ? text.split('::') : [text, null]
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const groups =
    tail === null ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  const out = Buffer.alloc(16)
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || '0', 16), i * 2))
  return out
}

function rdataFor(type: DnsStubType, value: unknown): Buffer {
  switch (type) {
    case 'A':
      return Buffer.from((value as string).split('.').map(Number))
    case 'AAAA':
      return expandIpv6(value as string)
    case 'CNAME':
    case 'NS':
      return encodeName(value as string)
    case 'MX': {
      const mx = value as { priority: number; exchange: string }
      const pref = Buffer.alloc(2)
      pref.writeUInt16BE(mx.priority)
      return Buffer.concat([pref, encodeName(mx.exchange)])
    }
    case 'TXT':
      return Buffer.concat(
        (value as string[]).map((chunk) => {
          const bytes = Buffer.from(chunk, 'utf8')
          return Buffer.concat([Buffer.from([bytes.length]), bytes])
        })
      )
  }
}

/** Read the question's name and type; null for a packet that is not a plain query. */
function parseQuestion(msg: Buffer): { name: string; type: number; end: number } | null {
  if (msg.length < 12 || msg.readUInt16BE(4) !== 1) return null
  const labels: string[] = []
  let offset = 12
  for (;;) {
    if (offset >= msg.length) return null
    const len = msg[offset]
    if (len === 0) break
    if (len > 63) return null
    labels.push(msg.subarray(offset + 1, offset + 1 + len).toString('ascii'))
    offset += 1 + len
  }
  if (offset + 5 > msg.length) return null
  return {
    name: labels.join('.').toLowerCase(),
    type: msg.readUInt16BE(offset + 1),
    end: offset + 5,
  }
}

export class DnsStub {
  private readonly scripts = new Map<string, DnsStubScript>()
  readonly queries: DnsStubQuery[] = []
  private socket: Socket | null = null
  port = 0

  /** Script the answers for one name (case-insensitive, trailing dot ignored). */
  set(name: string, script: DnsStubScript): void {
    this.scripts.set(name.toLowerCase().replace(/\.$/, ''), script)
  }

  clear(): void {
    this.scripts.clear()
    this.queries.length = 0
  }

  async start(port = 0, host = '127.0.0.1'): Promise<number> {
    const socket = createSocket(host.includes(':') ? 'udp6' : 'udp4')
    socket.on('message', (msg, rinfo) => {
      const reply = this.answer(msg)
      if (reply) socket.send(reply, rinfo.port, rinfo.address)
    })
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(port, host, () => resolve())
    })
    this.socket = socket
    this.port = socket.address().port
    return this.port
  }

  async stop(): Promise<void> {
    const socket = this.socket
    this.socket = null
    if (socket) await new Promise<void>((resolve) => socket.close(() => resolve()))
  }

  /** The reply to one packet, or null to stay silent. */
  answer(msg: Buffer): Buffer | null {
    const question = parseQuestion(msg)
    if (!question) return null
    const typeName = TYPE_NAMES.get(question.type) ?? String(question.type)
    this.queries.push({ name: question.name, type: typeName })
    const script = this.scripts.get(question.name)
    if (script?.drop) return null
    const rcode = script ? (script.rcode ? RCODES[script.rcode] : 0) : RCODES.nxdomain
    const values =
      rcode === 0 && script?.records
        ? ((script.records[typeName as DnsStubType] as unknown[] | undefined) ?? [])
        : []

    const header = Buffer.alloc(12)
    header.writeUInt16BE(msg.readUInt16BE(0), 0)
    // QR, opcode 0, AA, RD copied, RA, rcode.
    header.writeUInt16BE(0x8400 | (msg.readUInt16BE(2) & 0x0100) | 0x0080 | rcode, 2)
    header.writeUInt16BE(1, 4)
    header.writeUInt16BE(values.length, 6)
    const answers = values.map((value) => {
      const rdata = rdataFor(typeName as DnsStubType, value)
      const fixed = Buffer.alloc(12)
      fixed.writeUInt16BE(0xc00c, 0) // the question's name
      fixed.writeUInt16BE(question.type, 2)
      fixed.writeUInt16BE(1, 4)
      fixed.writeUInt32BE(60, 6)
      fixed.writeUInt16BE(rdata.length, 10)
      return Buffer.concat([fixed, rdata])
    })
    return Buffer.concat([header, msg.subarray(12, question.end), ...answers])
  }
}
