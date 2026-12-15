/**
 * Inbound email parsing for the email channel, kept pure so it's unit-tested
 * directly. Two front doors feed the same shape: a provider webhook posts an
 * already-parsed object (`parseInboundEmail`), and the IMAP poller hands us a
 * raw RFC822 message (`parseRawEmail`). Both normalize the fields the ingest
 * path needs and strip quoted reply history so the stored message is only what
 * the visitor actually wrote.
 */
import { realEmail } from '@/lib/shared/anonymous-email'
import {
  decodeCharset,
  decodeCharsetStrict,
  decodeHexEscapes,
  decodeUndeclaredText,
  normalizeCharsetLabel,
} from './conversation.email-charset'

/**
 * One decoded MIME attachment part (inline image or a discrete file). Produced
 * by both front doors — the IMAP MIME walk and the webhook payload mapping — and
 * consumed by the ingest layer, which rehosts each part to workspace storage
 * (inline `cid:` images rewritten into the HTML; other files → `attachments[]`).
 */
export interface ParsedEmailAttachment {
  /** Decoded raw bytes (base64 / quoted-printable resolved). */
  bytes: Buffer
  /** Declared MIME type, lowercased and param-stripped (e.g. `image/png`); `''` when absent. */
  contentType: string
  /** Filename from Content-Disposition `filename` or Content-Type `name`, or
   *  null. RFC 2231 extended and continued values (`filename*=`, `filename*0*=`)
   *  and RFC 2047 encoded-words are decoded (see `decodeEncodedWords`). */
  filename: string | null
  /** Bare `Content-ID` (angle brackets stripped) for `cid:` matching, or null. */
  contentId: string | null
  /** Content-Disposition kind; inferred as `inline` for a part carrying a Content-ID. */
  disposition: 'inline' | 'attachment'
}

export interface ParsedInboundEmail {
  /** Recipient addresses (one is our plus-addressed `<slug>+c<id>.<tag>@domain`). */
  toAddresses: string[]
  /** Cc addresses. Cold-inbound (§4.8) turns these into group participants;
   *  the reply path ignores them. Bcc never appears on a received message. */
  ccAddresses: string[]
  /**
   * `Reply-To` addresses, empty when the message carries none.
   *
   * The mail-loop guard's evidence, and the reason it is a field rather than
   * something read where it is needed. On our own outbound mail this is the
   * plus-address we minted; a reply carries none, or the replier's own, because
   * a client answering our mail does not copy the header it is answering. That
   * difference is what lets the guard tell a copy of our own message from an
   * answer to it — see {@link mailLoopSignal}.
   *
   * Kept apart from {@link toAddresses} deliberately. Every genuine reply is
   * ADDRESSED to an address we minted; only a copy of our own message carries
   * one of ours here.
   */
  replyToAddresses: string[]
  from: string | null
  subject: string | null
  text: string | null
  /** HTML body: the provider's `html` field (webhook) or the first `text/html`
   *  MIME part (IMAP). Set alongside `text` when a message carries both; set
   *  alone for an HTML-only message, which `text` (`''`) no longer represents
   *  as "no body" — callers must check both fields for emptiness. */
  html?: string
  /** Provider Message-ID (header preferred, email id as fallback) for dedupe. */
  messageId: string | null
  /** The delivering transport's own id for this message, when the front door
   *  that accepted it carries one. Only a FALLBACK dedupe key, read when
   *  {@link messageId} is null — see {@link inboundDedupeKey}. Absent on every
   *  front door that sends no such id, which is every one but the edge bridge. */
  transportMessageId?: string | null
  /** Provider email id (Resend `email_id`) — used to fetch the body when the
   *  webhook payload is metadata-only (Resend `email.received`, #320). Null for
   *  the IMAP front door, which already carries the full RFC822 body. */
  emailId: string | null
  /** Threading parent from the `In-Reply-To` header (bare id, no `<>`), or null. */
  inReplyTo: string | null
  /** All `References` ids (bare, no `<>`), oldest first — the threading chain. */
  references: string[]
  /** `Auto-Submitted` header value (RFC 3834), or null. */
  autoSubmitted: string | null
  /** `X-Auto-Response-Suppress` header value, or null. */
  autoResponseSuppress: string | null
  /** `Precedence` header value, or null. */
  precedence: string | null
  /** Whether any `List-*` header is present (mailing-list / bulk mail). */
  hasListHeaders: boolean
  /** `Authentication-Results` header the receiving MTA stamped (SPF/DKIM/DMARC),
   *  or null — the cold-inbound trust gate (§4.8) reads it. */
  authenticationResults: string | null
  /** MIME attachment parts (inline images + files), or undefined when the message
   *  carries none. The ingest layer rehosts each to storage. */
  attachments?: ParsedEmailAttachment[]
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

/**
 * The namespace a transport-supplied id is held in, so it can never be read as a
 * `Message-ID`.
 *
 * The two kinds of id are stored in one column and compared with one equality,
 * which is what lets both share the partial unique index that is the hard
 * backstop against a double insert. Sharing a column means sharing a value
 * space, so the two are separated by construction instead: a real `Message-ID`
 * is stored exactly as the message carried it, and a transport id is only ever
 * stored and only ever looked up behind this prefix.
 *
 * WHICH DIRECTION THIS DEFENDS. A transport id is not covered by the delivery
 * signature, so it is chosen by whoever put it on the wire. Every `Message-ID`
 * we have ever stored is visible to anyone who was on the thread it came from,
 * so without the prefix a chosen transport id equal to one of them would
 * suppress a message by matching a row it has nothing to do with. Prefixed, no
 * chosen value can name a stored `Message-ID` at all.
 *
 * The mirror — a message crafted with a `Message-ID` spelled like a namespaced
 * transport key, to suppress a later message — needs the transport's own id for
 * that later message, assigned by the mail service at receipt and not knowable
 * in advance. The prefix closes the direction that is free; the other one costs
 * a guess nobody can make.
 */
const TRANSPORT_MESSAGE_ID_NAMESPACE = 'qb-transport:'

/**
 * Longest dedupe key worth storing, whichever kind of id it was made from.
 *
 * The key is written into message metadata and indexed, and a btree entry has a
 * hard size ceiling — so an oversized value is not a bad dedupe key, it is an
 * INSERT that throws: a 500, a retry, and a message that never lands. The cap
 * therefore belongs to the KEY rather than to either source of one. A
 * `Message-ID` arrives in a header nobody upstream bounds, and the transport id
 * arrives in another; capping only the id our own sender sets would leave the
 * exposed one uncapped in the same index.
 *
 * Over the cap the message is treated as offering no key at all, exactly like
 * one that carried neither id. Truncating instead would be worse than the
 * throw it avoids: two distinct long ids would truncate to one key, and the
 * second message would be silently suppressed as a duplicate of the first.
 */
export const MAX_DEDUPE_KEY_CHARS = 255

/**
 * Longest transport id a front door should carry, so that a plausible one always
 * fits {@link MAX_DEDUPE_KEY_CHARS} once namespaced.
 *
 * Derived rather than typed a second time: two independently chosen numbers for
 * one ceiling are two numbers that can drift, and the drift would show up as a
 * value accepted at the door that then produces no key at all.
 */
export const MAX_TRANSPORT_MESSAGE_ID_CHARS =
  MAX_DEDUPE_KEY_CHARS - TRANSPORT_MESSAGE_ID_NAMESPACE.length

/**
 * The value this message deduplicates on, or null when it offers none.
 *
 * The message's own `Message-ID` whenever it has one, unchanged and unprefixed:
 * that is what is already stored against every message ingested before this
 * fallback existed, and re-spelling it would make today's copy of a redelivered
 * message fail to match yesterday's row.
 *
 * The transport's id is a FALLBACK and only that. A message that carries a
 * `Message-ID` is deduplicated on it even when a transport id is present, so the
 * unsigned header can never displace the signed message's own identity — and a
 * message carrying neither is exactly as undeduplicable as it was before.
 *
 * One derivation, spent by every reader and every writer of the key: the value
 * looked up before an insert and the value stamped by it come from here, so the
 * two cannot come to disagree and file one message under two spellings.
 */
export function inboundDedupeKey(parsed: ParsedInboundEmail): string | null {
  if (parsed.messageId) {
    return parsed.messageId.length <= MAX_DEDUPE_KEY_CHARS ? parsed.messageId : null
  }
  const transport = parsed.transportMessageId?.trim()
  if (!transport) return null
  const key = `${TRANSPORT_MESSAGE_ID_NAMESPACE}${transport}`
  return key.length <= MAX_DEDUPE_KEY_CHARS ? key : null
}

/** Read a header value case-insensitively from either an array of
 *  `{name,value}` entries or a plain object map. */
function readHeader(headers: unknown, name: string): string | null {
  const want = name.toLowerCase()
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (
        h &&
        typeof h === 'object' &&
        String((h as { name?: unknown }).name).toLowerCase() === want
      ) {
        return asString((h as { value?: unknown }).value)
      }
    }
    return null
  }
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
      if (k.toLowerCase() === want) return asString(v)
    }
  }
  return null
}

/** True when any header name begins with `list-` (List-Id, List-Unsubscribe, …). */
function headersIncludeList(headers: unknown): boolean {
  if (Array.isArray(headers)) {
    return headers.some(
      (h) =>
        h &&
        typeof h === 'object' &&
        String((h as { name?: unknown }).name)
          .toLowerCase()
          .startsWith('list-')
    )
  }
  if (headers && typeof headers === 'object') {
    return Object.keys(headers as Record<string, unknown>).some((k) =>
      k.toLowerCase().startsWith('list-')
    )
  }
  return false
}

/**
 * Pull the addr-spec out of a From header value (`Jane <jane@x>` or a bare
 * address), normalized to lower case. Returns null when no plausible single
 * address is present — callers treat that as "sender unknown", never as a
 * wildcard match.
 */
export function extractEmailAddress(raw: string | null): string | null {
  if (!raw) return null
  const angled = raw.match(/<([^<>]+)>\s*$/)
  const candidate = (angled ? angled[1] : raw).trim().toLowerCase()
  if (!candidate || /[\s<>,;"]/.test(candidate)) return null
  const at = candidate.indexOf('@')
  if (at <= 0 || at !== candidate.lastIndexOf('@') || at === candidate.length - 1) return null
  return candidate
}

/**
 * The canonical form of an inbound sender: the bare lower-cased address, with
 * synthetic anonymous placeholders screened out. Both halves are load-bearing —
 * `extractEmailAddress` pulls the addr-spec out of a `Name <addr>` header, and
 * `realEmail` rejects the never-deliverable `temp-<id>@anon.…` domain. Skipping
 * either produces a DIFFERENT rate-limit key, a different stored contact and a
 * different `visitorEmail` per display name, which is exactly how a throttle
 * keyed on the sender becomes evadable by retyping your own name.
 *
 * The one place cold inbound answers "who is this from", so every caller that
 * needs a sender address derives it here rather than re-composing the pair.
 */
export function normalizeSenderAddress(raw: string | null): string | null {
  return realEmail(extractEmailAddress(raw))
}

/** Strip a single surrounding pair of angle brackets from a Message-ID token,
 *  trimmed. Shared with the email store's `normalizeMessageId`. */
export function stripAngleBrackets(id: string): string {
  return id.trim().replace(/^<|>$/g, '')
}

/** One run of adjacent encoded-words that share a charset. */
interface EncodedWordRun {
  charset: string | null
  words: { bytes: Buffer; raw: string }[]
}

/** Decode a run: joined when that is valid text, otherwise word by word, with
 *  any word that still cannot be decoded left as it was written. */
function decodeEncodedWordRun(run: EncodedWordRun): string {
  const { charset, words } = run
  if (words.length > 1) {
    const joined = decodeCharsetStrict(Buffer.concat(words.map((word) => word.bytes)), charset)
    if (joined !== null) return joined
  }
  return words.map((word) => decodeCharsetStrict(word.bytes, charset) ?? word.raw).join('')
}

/**
 * Decode RFC 2047 encoded-words (`=?utf-8?Q?caf=C3=A9?=`) in a header value.
 *
 * Any non-ASCII header (a subject in French or Japanese, a sender's display
 * name, an attachment filename) arrives in this form. Left encoded it reaches
 * the agent inbox, AI transcripts and outbound webhooks as visible gibberish,
 * and `email-cold-inbound` truncates the subject to 200 chars, which can sever
 * an encoded-word and make it undecodable after the fact.
 *
 * Each word is decoded in the charset it names (any label the runtime's
 * `TextDecoder` knows, in any case, with an optional RFC 2231 `*lang` suffix).
 * Adjacent words in the same charset are joined as bytes before decoding,
 * because senders split long text at byte positions and a multi-byte character
 * cut in two is not decodable one word at a time. When a joined run is not
 * valid text, its words are decoded one at a time instead, so one bad word
 * does not keep its neighbours encoded.
 *
 * Plain ASCII passes through untouched, so this is safe to apply to any header.
 * An unknown charset or malformed payload keeps the original token rather than
 * throwing, since a mangled subject beats a rejected message.
 */
export function decodeEncodedWords(value: string | null): string | null {
  if (!value || !value.includes('=?')) return value
  let out = ''
  let last = 0
  let run: EncodedWordRun | null = null
  const flush = (): void => {
    if (run) out += decodeEncodedWordRun(run)
    run = null
  }
  for (const match of value.matchAll(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g)) {
    const [whole, charsetLabel, encoding, payload] = match
    const gap = value.slice(last, match.index)
    last = match.index + whole.length
    const charset = normalizeCharsetLabel(charsetLabel)
    // Q-encoding is quoted-printable with `_` standing in for a space.
    const bytes =
      encoding!.toUpperCase() === 'B'
        ? Buffer.from(payload!, 'base64')
        : decodeHexEscapes(payload!, '=', true)
    // Whitespace *between* two encoded-words is folding artefact, not content.
    const adjacent: boolean = run !== null && gap.trim() === ''
    if (adjacent && run!.charset === charset) {
      run!.words.push({ bytes, raw: whole })
      continue
    }
    flush()
    if (!adjacent) out += gap
    run = { charset, words: [{ bytes, raw: whole }] }
  }
  flush()
  return out + value.slice(last)
}

/** Extract every `<...>` Message-ID token from a header, bare (no angle
 *  brackets) and trimmed. A header with no angle-bracket tokens falls back to
 *  treating its whole trimmed value as one id (some clients omit the brackets). */
export function parseMessageIdList(raw: string | null): string[] {
  if (!raw) return []
  const matches = [...raw.matchAll(/<([^<>]+)>/g)].map((m) => m[1].trim()).filter(Boolean)
  if (matches.length > 0) return matches
  const bare = stripAngleBrackets(raw)
  return bare && !/\s/.test(bare) ? [bare] : []
}

/** The domain part of a Message-ID (`<local@domain>` or bare `local@domain`). */
export function messageIdDomain(messageId: string | null): string | null {
  const [id] = parseMessageIdList(messageId)
  if (!id) return null
  const at = id.lastIndexOf('@')
  if (at === -1 || at === id.length - 1) return null
  return id.slice(at + 1).toLowerCase()
}

function readThreadingHeaders(
  headers: unknown
): Pick<
  ParsedInboundEmail,
  | 'inReplyTo'
  | 'references'
  | 'autoSubmitted'
  | 'autoResponseSuppress'
  | 'precedence'
  | 'hasListHeaders'
  | 'authenticationResults'
> {
  return {
    inReplyTo: parseMessageIdList(readHeader(headers, 'in-reply-to'))[0] ?? null,
    references: parseMessageIdList(readHeader(headers, 'references')),
    autoSubmitted: readHeader(headers, 'auto-submitted'),
    autoResponseSuppress: readHeader(headers, 'x-auto-response-suppress'),
    precedence: readHeader(headers, 'precedence'),
    hasListHeaders: headersIncludeList(headers),
    authenticationResults: readHeader(headers, 'authentication-results'),
  }
}

/** Normalize a provider recipient field (array of strings or a single string). */
function addressArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === 'string')
  return typeof raw === 'string' ? [raw] : []
}

/**
 * Every address in EVERY instance of an address-list header, in the order the
 * message carried them.
 *
 * `readHeader` answers with the first value, which is right for a header that
 * names one thing (`Subject`, `Message-ID`) and wrong for an address list: RFC
 * 5322 permits one `Reply-To`, so a message with two is malformed and no reading
 * of it is more correct than another, but the two front doors must not disagree
 * about it — a guard whose verdict depends on which door a message arrived
 * through has a second, undocumented rule. Both doors read their address lists
 * through here, and reading all of them is also the reading that cannot be
 * evaded by prepending a decoy.
 *
 * An absent or empty value yields no entries rather than one holding nothing, so
 * a caller iterating the list never has to special-case a blank member.
 */
function headerAddresses(headers: unknown, name: string): string[] {
  const want = name.toLowerCase()
  const values: string[] = []
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (!h || typeof h !== 'object') continue
      if (String((h as { name?: unknown }).name).toLowerCase() !== want) continue
      const value = asString((h as { value?: unknown }).value)
      if (value) values.push(value)
    }
  } else {
    // An object-shaped map has one entry per name by construction, so there is
    // nothing to collect beyond it.
    const single = readHeader(headers, name)
    if (single) values.push(single)
  }
  return values.flatMap((value) =>
    value
      .split(',')
      .map((address) => address.trim())
      .filter(Boolean)
  )
}

/**
 * The `Reply-To` addresses of a provider webhook payload.
 *
 * Header block first, payload field second: a provider that hands us the raw
 * headers and one that lifts `Reply-To` into a field of its own both occur, and
 * the mail-loop guard downstream has no other evidence to fall back on.
 *
 * The field is read by the same array-aware reader `to` and `cc` beside it use,
 * because what it lifts out is an address LIST and a list arrives as an array. A
 * string-only reader answered "no Reply-To at all" for the exact payload shape
 * the branch was written for, which is a guard silently wired to nothing.
 * Entries are taken as they stand there (one address per element), while a
 * header LINE is split on commas, which is the shape each actually has.
 */
function webhookReplyToAddresses(d: Record<string, unknown>): string[] {
  const fromHeaderBlock = headerAddresses(d.headers, 'reply-to')
  if (fromHeaderBlock.length > 0) return fromHeaderBlock
  const lifted = addressArray(d.reply_to)
  return lifted.length > 0 ? lifted : addressArray(d.replyTo)
}

/**
 * Map a provider webhook's `attachments` array to decoded parts. Resend's
 * `email.received` event embeds each attachment's payload as a base64 `content`
 * string (the webhook handler sizes its body limit for exactly this); we tolerate
 * both snake_case and camelCase field spellings and a Node-Buffer JSON shape.
 * Parts with no decodable content are skipped.
 */
function parseWebhookAttachments(raw: unknown): ParsedEmailAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: ParsedEmailAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const content = rec.content
    let bytes: Buffer | null = null
    if (typeof content === 'string') {
      try {
        bytes = Buffer.from(content, 'base64')
      } catch {
        bytes = null
      }
    } else if (
      content &&
      typeof content === 'object' &&
      Array.isArray((content as { data?: unknown }).data)
    ) {
      bytes = Buffer.from((content as { data: number[] }).data)
    }
    if (!bytes || bytes.length === 0) continue
    const contentType = asString(rec.content_type ?? rec.contentType) ?? ''
    const cid = asString(rec.content_id ?? rec.contentId)
    const disp = asString(rec.content_disposition ?? rec.disposition)
    out.push({
      bytes,
      contentType: contentType.split(';')[0]!.trim().toLowerCase(),
      filename: asString(rec.filename ?? rec.name),
      contentId: cid ? stripAngleBrackets(cid) || null : null,
      disposition: disp && /inline/i.test(disp) ? 'inline' : cid ? 'inline' : 'attachment',
    })
  }
  return out
}

export function parseInboundEmail(data: unknown): ParsedInboundEmail {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const attachments = parseWebhookAttachments(d.attachments)
  return {
    toAddresses: addressArray(d.to),
    ccAddresses: addressArray(d.cc),
    replyToAddresses: webhookReplyToAddresses(d),
    from: asString(d.from),
    subject: asString(d.subject),
    text: asString(d.text),
    html: asString(d.html) ?? undefined,
    messageId:
      readHeader(d.headers, 'message-id') ??
      asString(d.message_id) ??
      asString(d.email_id) ??
      asString(d.id),
    emailId: asString(d.email_id) ?? asString(d.id),
    ...readThreadingHeaders(d.headers),
    ...(attachments.length > 0 ? { attachments } : {}),
  }
}

// ============================================================================
// Raw RFC822 parsing (IMAP poller, edge handler). Minimal by design: enough to
// read the headers plus-address/threading routing needs and the bodies, with
// no mail-parsing dependency. Not a general MIME parser.
//
// The message is held as a byte-per-character string (each char code is one
// octet of the wire message), so a part's bytes are still intact when its own
// charset is known. Text is decoded per header block and per part, never for
// the message as a whole: a message has no single character set.
// ============================================================================

/** True when a string holds anything outside 7-bit ASCII. */
function hasNonAscii(value: string): boolean {
  return /[\u0080-\uffff]/.test(value)
}

/** The wire message as a byte-per-character string. Bytes map one to one. A
 *  string is taken as already-decoded text, so its non-ASCII characters are
 *  put back into the UTF-8 octets a mail server would have delivered. */
function toWireString(raw: string | Uint8Array): string {
  if (typeof raw !== 'string') {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('latin1')
  }
  return hasNonAscii(raw) ? Buffer.from(raw, 'utf8').toString('latin1') : raw
}

/** Decode the octets of one header line, or of a value taken from one. Headers
 *  are ASCII by rule; raw 8-bit text in one is UTF-8 (RFC 6532) or, from older
 *  software, a legacy code page. Decided line by line, so one header written
 *  in a legacy code page does not change how the others are read. */
function decodeHeaderOctets(octets: string): string {
  if (!hasNonAscii(octets)) return octets
  return decodeUndeclaredText(Buffer.from(octets, 'latin1'))
}

interface RawHeader {
  name: string
  /** The value as text. */
  value: string
  /** The value as it arrived, one character per octet. Parameters are read
   *  from this: a boundary has to match the body byte for byte, and an
   *  RFC 2231 value names the charset its own bytes are in. */
  octets: string
}

/** The undecoded value of a raw header, or null. */
function readHeaderOctets(headers: RawHeader[], name: string): string | null {
  const want = name.toLowerCase()
  for (const header of headers) {
    if (header.name.toLowerCase() === want) return header.octets || null
  }
  return null
}

/** Split a raw message into its header block and body at the first blank line. */
function splitHeadersAndBody(raw: string): { headerBlock: string; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n')
  const sep = normalized.indexOf('\n\n')
  if (sep === -1) return { headerBlock: normalized, body: '' }
  return { headerBlock: normalized.slice(0, sep), body: normalized.slice(sep + 2) }
}

/** Parse a header block into ordered {name,value} entries, unfolding
 *  continuation lines (leading whitespace) per RFC 5322. */
function parseRawHeaders(headerBlock: string): RawHeader[] {
  const headers: RawHeader[] = []
  for (const line of headerBlock.split('\n')) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      const last = headers[headers.length - 1]
      const octets = line.trim()
      last.value += ' ' + decodeHeaderOctets(octets)
      last.octets += ' ' + octets
      continue
    }
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const octets = line.slice(colon + 1).trim()
    headers.push({ name: line.slice(0, colon).trim(), value: decodeHeaderOctets(octets), octets })
  }
  return headers
}

/** Decode a quoted-printable body (soft line breaks + `=XX` octets) to raw bytes.
 *  `=XX` yields a raw byte, so multi-byte sequences are collected as-is. */
function decodeQuotedPrintableBytes(input: string): Buffer {
  return decodeHexEscapes(input.replace(/=\r?\n/g, ''), '=')
}

/** Decode a body segment to raw bytes given its own transfer encoding. */
function decodeBodyBytes(cte: string | null, body: string): Buffer {
  const enc = (cte ?? '').trim().toLowerCase()
  if (enc === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64')
  if (enc === 'quoted-printable') return decodeQuotedPrintableBytes(body)
  // 7bit / 8bit / binary / none: the segment's characters are its octets.
  return Buffer.from(body, 'latin1')
}

/**
 * The longest multipart boundary that is used to split a body. RFC 2046 allows
 * 70 characters; the headroom is for software that runs a little over. The
 * bound is what keeps the split cheap: the delimiter is searched for as plain
 * text, and that search is quick for a short delimiter however the body is
 * written, while a long one can be made to cost its length at every position.
 */
const MAX_MIME_BOUNDARY_LENGTH = 100

/** Read the boundary token from a multipart Content-Type value. Null when
 *  there is none or it is over `MAX_MIME_BOUNDARY_LENGTH`. */
function boundaryOf(contentType: string): string | null {
  const m = /boundary="?([^";]+)"?/i.exec(contentType)
  if (!m || m[1].length > MAX_MIME_BOUNDARY_LENGTH) return null
  return m[1]
}

/** Decode a text body: its transfer encoding to bytes, then those bytes in the
 *  part's declared character set (see `decodeCharset` for the fallbacks). */
function decodeTextBody(cte: string | null, charset: string | null, body: string): string {
  return decodeCharset(decodeBodyBytes(cte, body), charset)
}

/** Extracted bodies + attachment parts from a walked MIME tree. `text`/`html`
 *  may be `''` when the message doesn't carry that part. */
interface ExtractedMime {
  text: string
  html: string
  attachments: ParsedEmailAttachment[]
}

/** A header carries a handful of parameters; more than this is not read. */
const MAX_MIME_PARAMS = 64

interface MimeParam {
  /** Lowercased, including any RFC 2231 `*`, `*0` or `*0*` suffix. */
  name: string
  value: string
}

/**
 * Split the `; name=value` parameters off a Content-Type or
 * Content-Disposition value. One pass, no backtracking: a quoted value runs to
 * its closing quote (with `\"` and `\\` unescaped), a bare one to the next `;`.
 */
function parseMimeParams(header: string): MimeParam[] {
  const params: MimeParam[] = []
  let i = header.indexOf(';')
  while (i !== -1 && i < header.length && params.length < MAX_MIME_PARAMS) {
    i++
    const nameStart = i
    while (i < header.length && header[i] !== '=' && header[i] !== ';') i++
    if (i >= header.length) break
    if (header[i] === ';') continue
    const name = header.slice(nameStart, i).trim().toLowerCase()
    i++
    while (i < header.length && (header[i] === ' ' || header[i] === '\t')) i++
    let value = ''
    if (header[i] === '"') {
      i++
      let segmentStart = i
      while (i < header.length && header[i] !== '"') {
        const next = header[i + 1]
        if (header[i] === '\\' && (next === '"' || next === '\\')) {
          value += header.slice(segmentStart, i)
          segmentStart = i + 1
          i++
        }
        i++
      }
      value += header.slice(segmentStart, i)
      while (i < header.length && header[i] !== ';') i++
    } else {
      const valueStart = i
      while (i < header.length && header[i] !== ';') i++
      value = header.slice(valueStart, i).trim()
    }
    if (name) params.push({ name, value })
  }
  return params
}

/** Decode an RFC 2231 extended value: `charset'language'percent-encoded`. */
function decodeExtendedParam(value: string): string {
  const first = value.indexOf("'")
  const second = first === -1 ? -1 : value.indexOf("'", first + 1)
  if (second === -1) return decodeCharset(decodeHexEscapes(value, '%'), null)
  return decodeCharset(decodeHexEscapes(value.slice(second + 1), '%'), value.slice(0, first))
}

/** Join RFC 2231 continuation sections (`name*0`, `name*1*`, ...) in order. The
 *  charset is declared once, on the first section; sections marked `*` are
 *  percent-encoded and the bytes are joined before decoding, since a multi-byte
 *  character may be split across two sections. */
function decodeContinuedParam(sections: { encoded: boolean; value: string }[]): string {
  if (!sections.some((section) => section.encoded)) {
    return decodeHeaderOctets(sections.map((section) => section.value).join(''))
  }
  let charset: string | null = null
  const chunks: Buffer[] = []
  sections.forEach((section, index) => {
    let value = section.value
    if (index === 0 && section.encoded) {
      const first = value.indexOf("'")
      const second = first === -1 ? -1 : value.indexOf("'", first + 1)
      if (second !== -1) {
        charset = value.slice(0, first)
        value = value.slice(second + 1)
      }
    }
    chunks.push(section.encoded ? decodeHexEscapes(value, '%') : Buffer.from(value, 'latin1'))
  })
  return decodeCharset(Buffer.concat(chunks), charset)
}

/**
 * Read a parameter from an undecoded header value (see `RawHeader.octets`), or
 * null. Understands the three ways a value is written: plain (`name="value"` /
 * `name=value`), RFC 2231 extended (`name*=utf-8''%E2%82%AC.pdf`) and RFC 2231
 * continued (`name*0*=`, `name*1=`). The RFC 2231 forms win over the plain one,
 * which a sender includes only as an ASCII fallback for old software.
 *
 * `encodedWords` also decodes RFC 2047 encoded-words, which many senders put
 * in a plain value. An RFC 2231 value is never read that way: it already says
 * what its bytes are.
 */
function readParam(header: string | null, name: string, encodedWords = false): string | null {
  if (!header) return null
  const want = name.toLowerCase()
  let plain: string | null = null
  let extended: string | null = null
  const sections = new Map<number, { encoded: boolean; value: string }>()
  for (const param of parseMimeParams(header)) {
    if (param.name === want) {
      plain ??= param.value
    } else if (param.name === `${want}*`) {
      extended ??= param.value
    } else if (param.name.startsWith(`${want}*`)) {
      const section = /^(\d{1,2})(\*?)$/.exec(param.name.slice(want.length + 1))
      if (section && !sections.has(Number(section[1]))) {
        sections.set(Number(section[1]), { encoded: section[2] === '*', value: param.value })
      }
    }
  }
  let value: string | null = null
  if (plain !== null) {
    value = decodeHeaderOctets(plain)
    if (encodedWords) value = decodeEncodedWords(value)
  }
  if (extended !== null) {
    value = decodeExtendedParam(extended)
  } else if (sections.has(0)) {
    const ordered: { encoded: boolean; value: string }[] = []
    for (let index = 0; sections.has(index); index++) ordered.push(sections.get(index)!)
    value = decodeContinuedParam(ordered)
  }
  return value?.trim() || null
}

/** The Content-Disposition kind, or null when the header is absent/unknown. */
function readDisposition(cd: string | null): 'inline' | 'attachment' | null {
  if (!cd) return null
  if (/^\s*inline/i.test(cd)) return 'inline'
  if (/^\s*attachment/i.test(cd)) return 'attachment'
  return null
}

/** The bare MIME type (no params), lowercased. */
function mimeOnly(contentType: string): string {
  return contentType.split(';')[0]!.trim().toLowerCase()
}

/**
 * Recursively walk a MIME tree, capturing the first text/plain and text/html
 * bodies and collecting every attachment part (inline images + files) — deeper
 * than the old flat one-level scan, so `multipart/mixed(multipart/alternative,
 * <image>, <file>)` reaches its attachments. A text/plain or text/html part is a
 * BODY (not an attachment) only when it has no filename and isn't marked
 * `Content-Disposition: attachment`; everything else at a leaf is an attachment.
 * A leaf with no MIME headers at all is multipart preamble/epilogue, not a part,
 * and is skipped — so only the top-level bare-body message defaults to text/plain.
 */
// Bounds on the MIME walk — a hostile message can nest multipart containers or
// fan out parts without limit; both are capped so a crafted email can't overflow
// the stack (a poison pill the IMAP poller would retry forever) or exhaust memory.
const MAX_MIME_DEPTH = 20
const MAX_MIME_PARTS = 100

function walkMime(
  headers: RawHeader[],
  body: string,
  out: ExtractedMime,
  topLevel: boolean,
  depth = 0
): void {
  if (depth > MAX_MIME_DEPTH) return
  const ctHeader = readHeader(headers, 'content-type')
  let contentType = ctHeader ?? (topLevel ? 'text/plain' : '')
  const ctOctets = readHeaderOctets(headers, 'content-type')

  if (/^multipart\//i.test(contentType)) {
    // From the undecoded header: the body is still octets, and the boundary
    // has to match it byte for byte.
    const boundary = boundaryOf(ctOctets ?? '')
    if (boundary) {
      // Split on the delimiter as plain text. The boundary is the sender's, so
      // no pattern is built from it.
      for (const segment of body.split(`--${boundary}`)) {
        const trimmed = segment.replace(/^\n+/, '')
        if (!trimmed || /^--/.test(trimmed)) continue
        const { headerBlock, body: partBody } = splitHeadersAndBody(trimmed)
        walkMime(parseRawHeaders(headerBlock), partBody, out, false, depth + 1)
      }
      return
    }
    // No boundary to split on (none given, or one too long to be a real one):
    // the body cannot be taken apart, so it is read whole as plain text rather
    // than dropped.
    contentType = 'text/plain'
  }

  const cte = readHeader(headers, 'content-transfer-encoding')
  const cd = readHeader(headers, 'content-disposition')
  const cidHeader = readHeader(headers, 'content-id')
  // A segment carrying no MIME headers at all is preamble/epilogue text between
  // boundaries, not a real part — ignore it (only the top-level bare body counts).
  if (!ctHeader && !cd && !cidHeader && !cte && !topLevel) return

  const disposition = readDisposition(cd)
  const filename =
    readParam(readHeaderOctets(headers, 'content-disposition'), 'filename', true) ??
    readParam(ctOctets, 'name', true)
  const isTextPlain = /^text\/plain/i.test(contentType)
  const isTextHtml = /^text\/html/i.test(contentType)
  const isBodyPart = (isTextPlain || isTextHtml) && disposition !== 'attachment' && !filename

  if (isBodyPart) {
    const charset = readParam(ctOctets, 'charset')
    if (isTextPlain && !out.text) out.text = decodeTextBody(cte, charset, body)
    else if (isTextHtml && !out.html) out.html = decodeTextBody(cte, charset, body)
    return
  }

  const bytes = decodeBodyBytes(cte, body)
  if (bytes.length === 0) return
  // Bound the collected part count; the rehoster caps uploads separately, but
  // this keeps a fan-out message from filling memory before it gets there.
  if (out.attachments.length >= MAX_MIME_PARTS) return
  const contentId = cidHeader ? stripAngleBrackets(cidHeader) || null : null
  out.attachments.push({
    bytes,
    contentType: mimeOnly(contentType),
    filename,
    contentId,
    disposition: disposition ?? (contentId ? 'inline' : 'attachment'),
  })
}

/** Walk a message's MIME tree from its top-level headers + body. */
function extractMime(headers: RawHeader[], body: string): ExtractedMime {
  const out: ExtractedMime = { text: '', html: '', attachments: [] }
  walkMime(headers, body, out, true)
  return out
}

/**
 * Parse a raw RFC822 message into the same shape the webhook path produces.
 *
 * Pass the message as the bytes that arrived whenever they are available: a
 * message decoded to a string first has already lost every 8-bit character
 * that was not UTF-8. A string is accepted as already-decoded text.
 */
export function parseRawEmail(raw: string | Uint8Array): ParsedInboundEmail {
  const { headerBlock, body } = splitHeadersAndBody(toWireString(raw))
  const headers = parseRawHeaders(headerBlock)
  const { text, html, attachments } = extractMime(headers, body)
  return {
    toAddresses: headerAddresses(headers, 'to'),
    ccAddresses: headerAddresses(headers, 'cc'),
    replyToAddresses: headerAddresses(headers, 'reply-to'),
    // Raw headers, unlike a provider webhook payload, still carry RFC 2047
    // encoded-words for any non-ASCII display name or subject.
    from: decodeEncodedWords(readHeader(headers, 'from')),
    subject: decodeEncodedWords(readHeader(headers, 'subject')),
    text,
    html: html || undefined,
    messageId: readHeader(headers, 'message-id'),
    emailId: null,
    ...readThreadingHeaders(headers),
    ...(attachments.length > 0 ? { attachments } : {}),
  }
}

/**
 * Loop / auto-mail suppression: drop a message that is machine-generated (an
 * autoresponder, vacation reply, bounce, mailing-list blast) or one of our own
 * outbound mails echoed back. Kept out of the ingest core so it's tested in
 * isolation and shared by every front door.
 */
export function isAutoGeneratedEmail(
  parsed: ParsedInboundEmail,
  ownMessageIdDomains: ReadonlySet<string> = new Set()
): boolean {
  // RFC 3834: anything other than "no" marks an auto-generated/auto-replied mail.
  if (parsed.autoSubmitted && parsed.autoSubmitted.trim().toLowerCase() !== 'no') return true
  // Any suppression hint at all means the sender is a mailbox that won't read a
  // reply (OOF/AutoReply/All).
  if (parsed.autoResponseSuppress && parsed.autoResponseSuppress.trim() !== '') return true
  const precedence = parsed.precedence?.trim().toLowerCase()
  if (precedence === 'bulk' || precedence === 'junk' || precedence === 'list') return true
  if (parsed.hasListHeaders) return true
  // The Message-ID half of the loop question only: an id we minted is a machine
  // mail of ours by construction. The reply-address half is deliberately NOT
  // asked here — it reaches a different disposition (see `mailLoopSignal`) and
  // the ingest core asks it separately, before this.
  if (mailLoopSignal(parsed, ownMessageIdDomains) !== null) return true
  return false
}

/**
 * Why a message looks like one of OUR outbound mails coming back.
 *
 * Three members, and the vocabulary is one union rather than a boolean because
 * they are not equally good evidence and the ingest core does not treat them
 * alike. Two are facts and are dropped; one is our own inference and is
 * retained.
 *
 *   recorded_outbound  the message's own `Message-ID` is a row THIS workspace
 *                      wrote when its own mail went out. Exact, and the only
 *                      member that survives a transport which assigns its own
 *                      ids. Answered by the store, so it is not produced here.
 *   own_message_id     the id's host is a domain whose mail is this workspace's
 *                      own (see `ownMessageIdDomains`). The original test, still
 *                      whole wherever WE mint the id.
 *   own_reply_to       the message carries a reply address this workspace
 *                      minted. An INFERENCE: that address rides in a header any
 *                      sender controls, and everyone we have ever emailed holds
 *                      one.
 */
export type MailLoopSignal = 'recorded_outbound' | 'own_message_id' | 'own_reply_to'

/**
 * Mail-loop detection: one of OUR outbound mails echoing back. Split from
 * `isAutoGeneratedEmail` because the ingest core treats the two differently — a
 * loop is suppressed outright, while other auto-generated mail may be filed to
 * Spam instead.
 *
 * ## Two signals here, because there are two kinds of transport
 *
 * `Message-ID` on a domain of ours answers it wherever WE mint the id: the host
 * is then a zone we operate, and a stranger's mail does not legitimately carry
 * one. That is the whole answer on a mail server we hand a message to. The set
 * handed in must be the domains THIS workspace's own mail is minted on, not
 * every domain the process receives on — on a shared fleet those are the same
 * domains for every workspace, and a neighbour's mail read as ours is the same
 * mistake as the one below, one level in.
 *
 * It is no answer at all on a sending provider that assigns the id itself and
 * replaces ours before signing. The host on the wire is then the PROVIDER's, and
 * it is the same host for every account on that provider's region. Adding it to
 * the set of hosts that mean "ours" is the shortcut to refuse: it reads any of
 * that provider's other customers' mail as our own, converting a loop into
 * silent mail loss with a far wider blast radius — and it looks like a one-line
 * fix and passes a test that never puts a stranger's message through it. So on
 * that transport the question is asked of something we still control: the reply
 * address we minted and put on the message ourselves, which carries this
 * workspace's label under an HMAC tag. See `isOwnInboundAddress` in
 * `conversation.email-channel.ts`.
 *
 * ## Which way it fails
 *
 * `isOwnInboundAddress` is optional, and absent it means every message answers
 * "not ours" and is ingested. That is the direction to be wrong in. A missed
 * loop is a message filed, still bounded by the RFC 3834 / `Precedence` /
 * `List-*` guards beside it and by the dedupe key below. The same asymmetry
 * decides the narrow reading of `Reply-To`: a genuine reply is ADDRESSED to an
 * address we minted, so reading the recipients instead would suppress the entire
 * inbound channel.
 *
 * Reply-To is asked BEFORE the host, so that a message answering both is
 * reported as the inference and retained. Retention costs a Spam row; the other
 * order would cost the message.
 */
export function mailLoopSignal(
  parsed: ParsedInboundEmail,
  ownMessageIdDomains: ReadonlySet<string> = new Set(),
  isOwnInboundAddress?: (address: string) => boolean
): MailLoopSignal | null {
  if (isOwnInboundAddress && parsed.replyToAddresses.some((a) => isOwnInboundAddress(a))) {
    return 'own_reply_to'
  }
  const domain = messageIdDomain(parsed.messageId)
  if (domain !== null && ownMessageIdDomains.has(domain)) return 'own_message_id'
  return null
}

// Lines that mark the start of quoted history from common mail clients. These
// are deliberately well-anchored — a bare `From:` is NOT here because it occurs
// in ordinary prose and a top-level cut on it would silently drop real text.
// Each is the whole line: the same words inside a sentence are the sender's.
const ATTRIBUTION_LINE = /^On\s.+\swrote:\s*$/i // Gmail / Apple Mail
const QUOTE_SEPARATORS = [
  ATTRIBUTION_LINE,
  /^-{2,}\s*Original Message\s*-{2,}\s*$/i, // Outlook
  /^_{5,}\s*$/, // Outlook divider
]

/** A line that starts quoted history or a signature block. */
function isCutLine(line: string): boolean {
  // "-- " (trims to "--") is the standard signature delimiter.
  return line.trimEnd() === '--' || QUOTE_SEPARATORS.some((re) => re.test(line))
}

// An unquoted header block from Outlook under a reply: "From:" with "Sent:" or
// "Date:" within the next lines. Read only below an attribution line, where
// prose that opens with "From:" is not expected.
const HEADER_FROM_LINE = /^From:\s/i
const HEADER_DATE_LINE = /^(?:Sent|Date):\s/i
const HEADER_BLOCK_LINES = 3
// A quoted line at least this long that stops mid-sentence may have been
// wrapped by the sending client. One that ends a sentence was not: what
// follows it is an answer.
const WRAPPED_LINE_CHARS = 70
const SENTENCE_END = /[.?!:]\s*$/

function isQuotedLine(line: string): boolean {
  return line.trimStart().startsWith('>')
}

function startsHeaderBlock(lines: string[], index: number): boolean {
  if (!HEADER_FROM_LINE.test(lines[index])) return false
  for (let i = index + 1; i <= index + HEADER_BLOCK_LINES && i < lines.length; i++) {
    if (HEADER_DATE_LINE.test(lines[i])) return true
  }
  return false
}

/**
 * The lines to keep from the attribution line at `index` on. One pass, up to
 * the next separator, signature or unquoted header block: nothing below that
 * is kept.
 *
 * - No `>` quoted lines, or nothing of the sender's own below them: nothing.
 * - Their lines between two quoted blocks (answers written between the quoted
 *   lines): everything, quoted lines and attribution included.
 * - Their lines below a single quoted block: those lines only.
 *
 * A lone line directly between a long quoted line that stops mid-sentence and
 * another quoted line is the tail of the long line, which the sending client
 * wrapped, not the sender's own. Under a line that ends a sentence it is an
 * answer.
 */
function linesAroundQuote(lines: string[], index: number): string[] {
  let end = lines.length
  for (let i = index + 1; i < lines.length; i++) {
    if (isCutLine(lines[i]) || startsHeaderBlock(lines, i)) {
      end = i
      break
    }
  }

  const own: string[] = []
  let quoted = false
  let betweenQuotes = false
  for (let i = index + 1; i < end; i++) {
    const line = lines[i]
    if (isQuotedLine(line)) {
      quoted = true
      betweenQuotes ||= own.length > 0
      continue
    }
    if (line.trim() === '') {
      if (own.length > 0) own.push(line)
      continue
    }
    // History that is not quoted line by line has no end to write after.
    if (!quoted) return []
    const above = lines[i - 1]
    const wrappedTail =
      isQuotedLine(above) &&
      above.length >= WRAPPED_LINE_CHARS &&
      !SENTENCE_END.test(above) &&
      i + 1 < end &&
      isQuotedLine(lines[i + 1])
    if (!wrappedTail) own.push(line)
  }
  if (own.length === 0) return []
  return betweenQuotes ? lines.slice(index, end) : own
}

/**
 * Trim quoted reply history and a trailing signature so the stored message is
 * just the visitor's new text. Conservative: cut at the first quote separator
 * or signature delimiter, then drop a fully-quoted trailing block.
 *
 * Under an "On ... wrote:" line the visitor's own lines are not cut with the
 * quote: answers written between the quoted lines are kept with those lines,
 * and lines written below the quote are kept without it (see
 * `linesAroundQuote`). Showing a quote costs less than losing the reply.
 *
 * If that empties the message (e.g. a client put the attribution line first),
 * fall back to the visitor's own non-quoted lines rather than silently dropping
 * a real reply — but a genuinely all-quoted reply still resolves to empty.
 */
export function extractReplyText(raw: string): string {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')

  const cut = lines.findIndex(isCutLine)
  let kept = cut < 0 ? lines : lines.slice(0, cut)
  if (cut >= 0 && ATTRIBUTION_LINE.test(lines[cut])) {
    kept = kept.concat(linesAroundQuote(lines, cut))
  }
  // Drop any trailing run of quoted (`>`) lines and blank lines left behind.
  while (kept.length > 0) {
    const last = kept[kept.length - 1].trim()
    if (last === '' || last.startsWith('>')) kept.pop()
    else break
  }
  const result = kept.join('\n').trim()
  if (result) return result

  // Recovery: keep any non-blank, non-quoted, non-separator line the visitor
  // actually wrote. All-quoted/separator-only input correctly stays empty.
  return lines
    .filter((l) => l.trim() !== '' && !l.trimStart().startsWith('>') && !isCutLine(l))
    .join('\n')
    .trim()
}
