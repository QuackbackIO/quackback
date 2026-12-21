/**
 * Character sets in inbound email.
 *
 * Every expected string here is written out, and the bytes it is decoded from
 * were produced outside the app (the `iconv` command) and pasted as hex. A
 * fixture that encoded its text with the same runtime that decodes it could
 * agree with itself and still be wrong.
 */
import { describe, expect, it } from 'vitest'
import { MAX_CHARSET_LABEL_CHARS, normalizeCharsetLabel } from '../conversation.email-charset'
import { decodeEncodedWords, parseRawEmail } from '../conversation.email-inbound'

const hex = (value: string): Buffer => Buffer.from(value, 'hex')

/** Quoted-printable with every byte escaped and soft breaks, as a mailer wraps it. */
function quotedPrintable(bytes: Buffer): string {
  const escaped = [...bytes].map((b) => '=' + b.toString(16).toUpperCase().padStart(2, '0'))
  const lines: string[] = []
  for (let i = 0; i < escaped.length; i += 20) lines.push(escaped.slice(i, i + 20).join(''))
  return lines.join('=\r\n')
}

/** Base64 wrapped at 76 columns. */
function base64(bytes: Buffer): string {
  return (bytes.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
}

/** A single-part message as wire bytes. `charsetParam` is the text after
 *  `text/plain; ` exactly as a sender would write it. */
function message(opts: {
  charsetParam: string
  encoding: 'quoted-printable' | 'base64' | '8bit'
  body: Buffer
  type?: 'text/plain' | 'text/html'
}): Buffer {
  const { charsetParam, encoding, body, type = 'text/plain' } = opts
  const wire =
    encoding === 'quoted-printable'
      ? Buffer.from(quotedPrintable(body), 'latin1')
      : encoding === 'base64'
        ? Buffer.from(base64(body), 'latin1')
        : body
  return Buffer.concat([
    Buffer.from(
      [
        'From: sender@example.com',
        'To: support@example.com',
        'Subject: charset',
        'Message-ID: <charset@example.com>',
        'MIME-Version: 1.0',
        `Content-Type: ${type}; ${charsetParam}`,
        `Content-Transfer-Encoding: ${encoding}`,
        '',
        '',
      ].join('\r\n'),
      'latin1'
    ),
    wire,
  ])
}

/** label, the text, and that text's bytes in the charset (from `iconv`). */
const CHARSETS: Array<[label: string, text: string, bytes: string]> = [
  [
    'ISO-8859-1',
    'Könnten Sie das bitte prüfen? Größe, Übergröße, Straße',
    '4bf66e6e74656e2053696520646173206269747465207072fc66656e3f204772f6df652c20dc6265726772f6df652c2053747261df65',
  ],
  [
    'ISO-8859-15',
    'Preis: 12 € für das Œuvre',
    '50726569733a20313220a42066fc722064617320bc75767265',
  ],
  ['Windows-1252', '“Danke” – es kostet 5 €', '9344616e6b65942096206573206b6f7374657420352080'],
  [
    'ISO-2022-JP',
    'こんにちは、請求書の件です',
    '1b244224332473244b2441244f2122404135613d71244e376f244724391b2842',
  ],
  ['Shift_JIS', 'セッションが切れました', '835a836283568387839382aa90d882ea82dc82b582bd'],
  ['GB18030', '会话已过期，王芳', 'bbe1bbb0d2d1b9fdc6daa3accdf5b7bc'],
  ['GBK', '会话已过期，王芳', 'bbe1bbb0d2d1b9fdc6daa3accdf5b7bc'],
  ['Big5', '工作階段已過期', 'a475a740b6a5ac71a477b94cb4c1'],
  ['EUC-KR', '세션이 만료되었습니다', 'bcbcbcc7c0cc20b8b8b7e1b5c7befabdc0b4cfb4d9'],
  ['KOI8-R', 'Привет, счёт неверный', 'f0d2c9d7c5d42c20d3dea3d420cec5d7c5d2ced9ca'],
  ['UTF-16BE', 'Größe 会话 ok', '0047007200f600df006500204f1a8bdd0020006f006b'],
  ['UTF-16LE', 'Größe 会话 ok', '47007200f600df00650020001a4fdd8b20006f006b00'],
]

describe('a text part is decoded in its declared character set', () => {
  describe.each(CHARSETS)('%s', (label, text, bytes) => {
    it.each(['quoted-printable', 'base64'] as const)('as %s', (encoding) => {
      const raw = message({ charsetParam: `charset="${label}"`, encoding, body: hex(bytes) })
      expect(parseRawEmail(raw).text).toBe(text)
    })

    it('in the HTML part too', () => {
      const body = Buffer.concat([hex(bytes)])
      const raw = message({
        charsetParam: `charset=${label}`,
        encoding: 'base64',
        body,
        type: 'text/html',
      })
      expect(parseRawEmail(raw).html).toBe(text)
    })
  })

  // UTF-16 cannot travel unencoded (it is full of NUL and bare CR/LF bytes) and
  // ISO-2022-JP is 7-bit already; the rest are sent as 8bit by real mailers.
  const EIGHT_BIT = CHARSETS.filter(([label]) => !/^UTF-16|^ISO-2022/.test(label))
  it.each(EIGHT_BIT)('%s sent as 8bit, from the bytes of the message', (label, text, bytes) => {
    const raw = message({ charsetParam: `charset=${label}`, encoding: '8bit', body: hex(bytes) })
    expect(parseRawEmail(raw).text).toBe(text)
  })

  it('decodes each part of a multipart message in its own charset', () => {
    const raw = Buffer.concat([
      Buffer.from(
        [
          'From: sender@example.com',
          'Content-Type: multipart/alternative; boundary="b1"',
          '',
          '--b1',
          'Content-Type: text/plain; charset=koi8-r',
          'Content-Transfer-Encoding: 8bit',
          '',
          '',
        ].join('\r\n'),
        'latin1'
      ),
      hex('f0d2c9d7c5d42c20d3dea3d420cec5d7c5d2ced9ca'),
      Buffer.from(
        [
          '',
          '--b1',
          'Content-Type: text/html; charset=gb18030',
          'Content-Transfer-Encoding: base64',
          '',
          base64(hex('bbe1bbb0d2d1b9fdc6daa3accdf5b7bc')),
          '--b1--',
          '',
        ].join('\r\n'),
        'latin1'
      ),
    ])
    const parsed = parseRawEmail(raw)
    expect(parsed.text?.trim()).toBe('Привет, счёт неверный')
    expect(parsed.html).toBe('会话已过期，王芳')
  })
})

describe('how the charset is written', () => {
  const latin1 = hex('4772f6df65') // Größe
  it.each([
    ['lower case, bare', 'charset=iso-8859-1'],
    ['mixed case, quoted', 'charset="Iso-8859-1"'],
    ['single quotes', "charset='ISO-8859-1'"],
    ['spaces around the equals sign', 'charset = "ISO-8859-1"'],
    ['upper-case parameter name', 'CHARSET=ISO-8859-1'],
    ['after another parameter', 'format=flowed; charset=ISO-8859-1'],
    ['before another parameter', 'charset=ISO-8859-1; format=flowed'],
    ['padded inside the quotes', 'charset=" ISO-8859-1 "'],
    ['an alias', 'charset=latin1'],
    ['an alias the runtime does not list', 'charset=Latin-1'],
  ])('%s', (_name, charsetParam) => {
    const raw = message({ charsetParam, encoding: 'quoted-printable', body: latin1 })
    expect(parseRawEmail(raw).text).toBe('Größe')
  })

  it.each([
    ['cp932', '835a836283568387839382aa90d882ea82dc82b582bd', 'セッションが切れました'],
    ['cp936', 'bbe1bbb0d2d1b9fdc6daa3accdf5b7bc', '会话已过期，王芳'],
    ['cp949', 'bcbcbcc7c0cc20b8b8b7e1b5c7befabdc0b4cfb4d9', '세션이 만료되었습니다'],
    ['cp950', 'a475a740b6a5ac71a477b94cb4c1', '工作階段已過期'],
    ['gb2312', 'bbe1bbb0d2d1b9fdc6daa3accdf5b7bc', '会话已过期，王芳'],
    ['ks_c_5601-1987', 'bcbcbcc7c0cc20b8b8b7e1b5c7befabdc0b4cfb4d9', '세션이 만료되었습니다'],
  ])('the code page name %s', (label, bytes, text) => {
    const raw = message({ charsetParam: `charset=${label}`, encoding: 'base64', body: hex(bytes) })
    expect(parseRawEmail(raw).text).toBe(text)
  })
})

describe('UTF-16', () => {
  const be = '0047007200f600df006500204f1a8bdd0020006f006b'
  const le = '47007200f600df00650020001a4fdd8b20006f006b00'
  it.each([
    ['a big-endian byte order mark', 'feff' + be],
    ['a little-endian byte order mark', 'fffe' + le],
    ['no byte order mark, which means big-endian', be],
  ])('labelled UTF-16 with %s', (_name, bytes) => {
    const raw = message({ charsetParam: 'charset=UTF-16', encoding: 'base64', body: hex(bytes) })
    expect(parseRawEmail(raw).text).toBe('Größe 会话 ok')
  })
})

describe('when the declared charset cannot be trusted', () => {
  const utf8 = Buffer.from('Größe 会话', 'utf8')
  const latin1 = hex('4772f6df65')

  it('reads an unknown charset as UTF-8 when the bytes are valid UTF-8', () => {
    const raw = message({ charsetParam: 'charset=x-made-up', encoding: 'base64', body: utf8 })
    expect(parseRawEmail(raw).text).toBe('Größe 会话')
  })

  it('reads an unknown charset as Windows-1252 otherwise', () => {
    const raw = message({ charsetParam: 'charset=x-made-up', encoding: 'base64', body: latin1 })
    expect(parseRawEmail(raw).text).toBe('Größe')
  })

  it('reads a part with no charset the same way', () => {
    const noCharset = (body: Buffer) =>
      parseRawEmail(message({ charsetParam: 'format=flowed', encoding: '8bit', body })).text
    expect(noCharset(utf8)).toBe('Größe 会话')
    expect(noCharset(latin1)).toBe('Größe')
  })

  it('reads 8-bit text labelled us-ascii as what it actually is', () => {
    const raw = message({ charsetParam: 'charset=us-ascii', encoding: '8bit', body: utf8 })
    expect(parseRawEmail(raw).text).toBe('Größe 会话')
  })

  it('ignores an overlong charset value', () => {
    const raw = message({
      charsetParam: `charset=${'x'.repeat(5000)}`,
      encoding: 'base64',
      body: utf8,
    })
    expect(parseRawEmail(raw).text).toBe('Größe 会话')
  })

  it('keeps the rest of a body that has bytes invalid in its charset', () => {
    // 0xFF is never valid in UTF-8 or GB18030.
    const body = Buffer.concat([Buffer.from('before '), hex('ff'), Buffer.from(' after')])
    for (const label of ['utf-8', 'gb18030']) {
      const raw = message({ charsetParam: `charset=${label}`, encoding: 'base64', body })
      expect(parseRawEmail(raw).text).toBe('before � after')
    }
  })

  it('still reads a message handed over as a string', () => {
    const raw = [
      'From: Zoë <zoe@example.com>',
      'Subject: Größe',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Größe 会话',
    ].join('\r\n')
    const parsed = parseRawEmail(raw)
    expect(parsed.text).toBe('Größe 会话')
    expect(parsed.subject).toBe('Größe')
    expect(parsed.from).toBe('Zoë <zoe@example.com>')
  })

  it('decodes a large quoted-printable body', () => {
    const repeats = 200_000
    const raw = message({
      charsetParam: 'charset=iso-8859-1',
      encoding: 'quoted-printable',
      body: Buffer.alloc(repeats, 0xe9),
    })
    expect(parseRawEmail(raw).text).toBe('é'.repeat(repeats))
  })
})

describe('headers', () => {
  it.each([
    ['ISO-8859-1, Q', '=?ISO-8859-1?Q?J=F6rg_M=FC=DFig?=', 'Jörg Müßig'],
    ['ISO-8859-15, Q', '=?iso-8859-15?q?12_=A4?=', '12 €'],
    ['Windows-1252, Q', '=?Windows-1252?Q?=93Danke=94?=', '“Danke”'],
    ['ISO-2022-JP, B', '=?ISO-2022-JP?B?GyRCJDMkcyRLJEEkTxsoQg==?=', 'こんにちは'],
    ['Shift_JIS, B', '=?Shift_JIS?B?kL+LgY+R?=', '請求書'],
    ['GB18030, B', '=?GB18030?B?u+G7sNLRuf3G2g==?=', '会话已过期'],
    ['GBK, Q', '=?gbk?Q?=CD=F5=B7=BC?=', '王芳'],
    ['Big5, B', '=?Big5?B?pHWnQLalrHE=?=', '工作階段'],
    ['EUC-KR, B', '=?EUC-KR?B?vLy8x8DM?=', '세션이'],
    ['KOI8-R, B', '=?KOI8-R?B?6dfBziDwxdTSz9c=?=', 'Иван Петров'],
    ['UTF-16 without a byte order mark, B', '=?UTF-16?B?AEcAcgD2AN8AZQ==?=', 'Größe'],
    ['a language suffix', '=?ISO-8859-1*de?Q?Gr=F6=DFe?=', 'Größe'],
    ['a code page alias', '=?CP936?B?zfW3vA==?=', '王芳'],
  ])('decodes an encoded-word in %s', (_name, encoded, expected) => {
    expect(decodeEncodedWords(encoded)).toBe(expected)
  })

  it('joins a multi-byte character split across two encoded-words', () => {
    // "王芳" in UTF-8 is e7 8e 8b e8 8a b3, cut after the fourth byte.
    expect(decodeEncodedWords('=?UTF-8?B?546L6A==?= =?UTF-8?B?irM=?=')).toBe('王芳')
    // The same cut in GBK (cd f5 b7 bc), after the third byte, Q-encoded.
    expect(decodeEncodedWords('=?GBK?Q?=CD=F5=B7?=\r\n =?GBK?Q?=BC?=')).toBe('王芳')
  })

  it('decodes adjacent encoded-words in different charsets separately', () => {
    expect(decodeEncodedWords('=?ISO-8859-1?Q?Gr=F6=DFe?= =?UTF-8?B?546L6Iqz?= ok')).toBe(
      'Größe王芳 ok'
    )
  })

  it('decodes the subject and the sender name of a message', () => {
    const raw = [
      'From: =?KOI8-R?B?6dfBziDwxdTSz9c=?= <ivan@example.com>',
      'Subject: =?ISO-8859-1?Q?Rechnung_f=FCr?=',
      ' =?ISO-8859-1?Q?_Dezember?=',
      '',
      'body',
    ].join('\r\n')
    const parsed = parseRawEmail(Buffer.from(raw, 'latin1'))
    expect(parsed.from).toBe('Иван Петров <ivan@example.com>')
    expect(parsed.subject).toBe('Rechnung für Dezember')
  })

  it('reads raw 8-bit header text as UTF-8, or as Windows-1252 when it is not', () => {
    const withFrom = (name: Buffer) =>
      Buffer.concat([
        Buffer.from('From: '),
        name,
        Buffer.from(' <j@example.com>\r\nSubject: s\r\n\r\nbody'),
      ])
    expect(parseRawEmail(withFrom(Buffer.from('Jörg Müßig', 'utf8'))).from).toBe(
      'Jörg Müßig <j@example.com>'
    )
    expect(parseRawEmail(withFrom(hex('4af67267204dfcdf6967'))).from).toBe(
      'Jörg Müßig <j@example.com>'
    )
  })
})

describe('attachment names', () => {
  /** A message with one attachment whose part headers are given. */
  function withAttachment(partHeaders: string[]): Buffer {
    return Buffer.from(
      [
        'From: sender@example.com',
        'Content-Type: multipart/mixed; boundary="mix"',
        '',
        '--mix',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'see attached',
        '--mix',
        ...partHeaders,
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
        '--mix--',
        '',
      ].join('\r\n'),
      'latin1'
    )
  }
  const nameOf = (partHeaders: string[]): string | null | undefined =>
    parseRawEmail(withAttachment(partHeaders)).attachments?.[0]?.filename

  it.each([
    [
      'RFC 2231 in UTF-8',
      "Content-Disposition: attachment; filename*=UTF-8''%E8%AF%B7%E6%B1%82%20%E2%82%AC.pdf",
      '请求 €.pdf',
    ],
    [
      'RFC 2231 in ISO-8859-1 with a language',
      "Content-Disposition: attachment; filename*=iso-8859-1'de'Gr%F6%DFe%20%DCbersicht.pdf",
      'Größe Übersicht.pdf',
    ],
    [
      'RFC 2231 in GBK, upper-case parameter name',
      "Content-Disposition: attachment; FILENAME*=GBK''%B7%A2%C6%B1.pdf",
      '发票.pdf',
    ],
    [
      'RFC 2231 in Shift_JIS, quoted',
      'Content-Disposition: attachment; filename*="shift_jis\'\'%90%BF%8B%81%8F%91.pdf"',
      '請求書.pdf',
    ],
    [
      'RFC 2231 with an unknown charset',
      "Content-Disposition: attachment; filename*=x-made-up''Gr%F6%DFe.pdf",
      'Größe.pdf',
    ],
    [
      'an encoded-word in GBK',
      'Content-Disposition: attachment; filename="=?GBK?B?t6LGsS5wZGY=?="',
      '发票.pdf',
    ],
    [
      'an encoded-word in ISO-2022-JP',
      'Content-Disposition: attachment; filename="=?ISO-2022-JP?B?GyRCQEE1YT1xGyhCLnBkZg==?="',
      '請求書.pdf',
    ],
    [
      'a plain quoted name',
      'Content-Disposition: attachment; filename="plain name.pdf"',
      'plain name.pdf',
    ],
    ['a plain bare name', 'Content-Disposition: attachment; filename=plain.pdf', 'plain.pdf'],
    [
      'a quoted name holding a semicolon and an escaped quote',
      'Content-Disposition: attachment; filename="a;b \\"c\\".pdf"; size=9',
      'a;b "c".pdf',
    ],
  ])('%s', (_name, disposition, expected) => {
    expect(nameOf(['Content-Type: application/pdf', disposition])).toBe(expected)
  })

  it('prefers the RFC 2231 name over the plain fallback beside it', () => {
    expect(
      nameOf([
        'Content-Type: application/pdf',
        'Content-Disposition: attachment; filename="Groesse.pdf"; filename*=UTF-8\'\'Gr%C3%B6%C3%9Fe.pdf',
      ])
    ).toBe('Größe.pdf')
  })

  it('joins RFC 2231 continuations, including a character split between two', () => {
    // "发票" in GBK is b7 a2 c6 b1; the second character is cut in half.
    expect(
      nameOf([
        'Content-Type: application/pdf',
        'Content-Disposition: attachment;',
        " filename*0*=GBK''%B7%A2%C6;",
        ' filename*1*=%B1;',
        ' filename*2=".pdf"',
      ])
    ).toBe('发票.pdf')
    expect(
      nameOf([
        'Content-Type: application/pdf',
        'Content-Disposition: attachment; filename*1="name.pdf"; filename*0="a very long "',
      ])
    ).toBe('a very long name.pdf')
  })

  it('reads the name from Content-Type when there is no disposition name', () => {
    expect(nameOf(["Content-Type: application/pdf; name*=KOI8-R''%E9%D7%C1%CE.pdf"])).toBe(
      'Иван.pdf'
    )
  })

  it('reads a header with very many parameters without reading them all', () => {
    const many = Array.from({ length: 50_000 }, (_, i) => `p${i}=v`).join('; ')
    expect(
      nameOf(['Content-Type: application/pdf', `Content-Disposition: attachment; ${many}`])
    ).toBeNull()
    expect(
      nameOf([
        'Content-Type: application/pdf',
        `Content-Disposition: attachment; filename="first.pdf"; ${many}`,
      ])
    ).toBe('first.pdf')
  })
})

describe('two messages from real senders', () => {
  it('reads a German ISO-8859-1 quoted-printable message', () => {
    const raw = [
      'From: =?ISO-8859-1?Q?J=F6rg_M=FC=DFig?= <joerg@kunde.test>',
      'To: Acme Support <reply@mail.test>',
      'Subject: =?ISO-8859-1?Q?Rechnung_f=FCr_Dezember?=',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="=_de_alt_005"',
      '',
      '--=_de_alt_005',
      'Content-Type: text/plain; charset="ISO-8859-1"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Guten Tag,',
      '',
      'die Rechnung f=FCr Dezember enth=E4lt einen falschen Betrag: 1.234,56 EUR. =',
      'RTOK-de-1',
      '',
      'K=F6nnten Sie das bitte pr=FCfen? Gr=F6=DFe, =DCbergr=F6=DFe, Stra=DFe. RTO=',
      'K-de-2',
      '',
      'Mit freundlichen Gr=FC=DFen',
      'J=F6rg M=FC=DFig',
      '',
      '--=_de_alt_005',
      'Content-Type: text/html; charset="ISO-8859-1"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<html><body><p>K=F6nnten Sie das bitte pr=FCfen? Gr=F6=DFe, =DCbergr=F6=DFe, Stra=DFe=',
      '.</p><p>Mit freundlichen Gr=FC=DFen<br>J=F6rg M=FC=DFig</p></body=',
      '></html>',
      '--=_de_alt_005--',
      '',
    ].join('\r\n')
    const parsed = parseRawEmail(Buffer.from(raw, 'latin1'))
    expect(parsed.from).toBe('Jörg Müßig <joerg@kunde.test>')
    expect(parsed.subject).toBe('Rechnung für Dezember')
    expect(parsed.text).toContain('die Rechnung für Dezember enthält einen falschen Betrag')
    expect(parsed.text).toContain(
      'Könnten Sie das bitte prüfen? Größe, Übergröße, Straße. RTOK-de-2'
    )
    expect(parsed.text).toContain('Mit freundlichen Grüßen\nJörg Müßig')
    expect(parsed.html?.trim()).toBe(
      '<html><body><p>Könnten Sie das bitte prüfen? Größe, Übergröße, Straße.</p>' +
        '<p>Mit freundlichen Grüßen<br>Jörg Müßig</p></body></html>'
    )
    expect(`${parsed.text}${parsed.html}`).not.toContain('�')
  })

  it('reads a Chinese GB18030 base64 message', () => {
    const raw = [
      'From: =?UTF-8?B?546L6Iqz?= <wang@customer.test>',
      'To: Acme Support <reply@mail.test>',
      'Subject: =?UTF-8?B?5peg5rOV55m75b2V?=',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset="GB18030"',
      'Content-Transfer-Encoding: base64',
      '',
      'PGh0bWw+PGJvZHk+PGRpdj7E+rrDo6w8L2Rpdj48ZGl2Pjxicj48L2Rpdj48ZGl2Ps7Sw8e1xM3F',
      'ttPO3reotcfCvLncwO2688yoo6zM4cq+obC74buw0tG5/cbaobGho1JUT0stemgtMTwvZGl2Pjxk',
      'aXY+0tG+rbOiytTH5bP9u7q05rrNuPy7u+SvwMDG96GjUlRPSy16aC0yPC9kaXY+PGRpdj48YnI+',
      'PC9kaXY+PGRpdj7Qu9C7o6E8YnI+zfW3vDwvZGl2PjwvYm9keT48L2h0bWw+',
      '',
    ].join('\r\n')
    const parsed = parseRawEmail(Buffer.from(raw, 'latin1'))
    expect(parsed.from).toBe('王芳 <wang@customer.test>')
    expect(parsed.subject).toBe('无法登录')
    expect(parsed.html).toContain('会话已过期')
    expect(parsed.html).toContain('<div>谢谢！<br>王芳</div>')
    expect(parsed.html).not.toContain('�')
  })
})

describe('bounds on what a sender controls', () => {
  // A label that is quotes all the way through, with a letter at each end so
  // no quote is at an edge. Anything that strips quotes with a pattern before
  // checking the length rescans it from every quote.
  // The earlier code took tens of seconds on this; the bounds below are loose
  // enough for a stalled CI machine and still far from that.
  const hugeLabel = `x${'"'.repeat(200_000)}x`
  const koi8 = hex('f0d2c9d7c5d42c20d3dea3d420cec5d7c5d2ced9ca')

  /** Run once and return the result with the milliseconds it took. */
  function timed<T>(run: () => T): { result: T; ms: number } {
    const start = performance.now()
    const result = run()
    return { result, ms: performance.now() - start }
  }

  it('rejects an overlong charset label without scanning it', () => {
    const { result, ms } = timed(() => normalizeCharsetLabel(hugeLabel))
    expect(result).toBeNull()
    expect(ms).toBeLessThan(1000)
  })

  it('reads a message whose Content-Type charset is 200 KB long', () => {
    const raw = message({ charsetParam: `charset=${hugeLabel}`, encoding: 'base64', body: koi8 })
    const { result, ms } = timed(() => parseRawEmail(raw))
    // Not a label, so the body takes the fallback for an unknown charset.
    expect(result.text).toBe('ðÒÉ×ÅÔ, ÓÞ£Ô ÎÅ×ÅÒÎÙÊ')
    expect(ms).toBeLessThan(1000)
  })

  it('reads a message whose encoded-word charset is 200 KB long', () => {
    const word = `=?${hugeLabel}?Q?abc?=`
    const raw = Buffer.from(
      [`From: ${word} <a@example.com>`, `Subject: ${word}`, '', 'body'].join('\r\n'),
      'latin1'
    )
    const { result, ms } = timed(() => parseRawEmail(raw))
    expect(result.subject).toBe(word)
    expect(result.text).toBe('body')
    expect(ms).toBeLessThan(1000)
  })

  it('reads a message whose RFC 2231 charset is 200 KB long', () => {
    const raw = Buffer.from(
      [
        'Content-Type: application/pdf',
        `Content-Disposition: attachment; filename*=${hugeLabel}''Gr%F6%DFe.pdf`,
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
      ].join('\r\n'),
      'latin1'
    )
    const { result, ms } = timed(() => parseRawEmail(raw))
    expect(result.attachments?.[0]?.filename).toBe('Größe.pdf')
    expect(ms).toBeLessThan(1000)
  })

  it('honours a charset declaration up to the length cap and ignores a longer one', () => {
    // A language suffix pads a real label to an exact length.
    const padded = (length: number) => `koi8-r*${'x'.repeat(length - 'koi8-r*'.length)}`
    const text = (charset: string) =>
      parseRawEmail(message({ charsetParam: `charset=${charset}`, encoding: 'base64', body: koi8 }))
        .text
    expect(text(padded(MAX_CHARSET_LABEL_CHARS))).toBe('Привет, счёт неверный')
    expect(text(padded(MAX_CHARSET_LABEL_CHARS + 1))).toBe('ðÒÉ×ÅÔ, ÓÞ£Ô ÎÅ×ÅÒÎÙÊ')
  })

  it('reads the first 64 parameters of a header and no more', () => {
    const nameAfter = (junk: number): string | null | undefined => {
      const params = Array.from({ length: junk }, (_, i) => `p${i}=v`)
      const raw = [
        'Content-Type: application/pdf',
        `Content-Disposition: attachment; ${[...params, 'filename="late.pdf"'].join('; ')}`,
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
      ].join('\r\n')
      return parseRawEmail(Buffer.from(raw, 'latin1')).attachments?.[0]?.filename
    }
    expect(nameAfter(63)).toBe('late.pdf')
    expect(nameAfter(64)).toBeNull()
  })
})

describe('malformed mail that was readable before', () => {
  it('matches a multipart boundary written in raw UTF-8', () => {
    const raw = Buffer.from(
      [
        'From: sender@example.com',
        'Content-Type: multipart/mixed; boundary="grüße"',
        '',
        '--grüße',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'plain body',
        '--grüße--',
        '',
      ].join('\r\n'),
      'utf8'
    )
    expect(parseRawEmail(raw).text?.trim()).toBe('plain body')
  })

  it('matches a multipart boundary written in a legacy code page', () => {
    const raw = Buffer.from(
      [
        'From: sender@example.com',
        'Content-Type: multipart/mixed; boundary="grüße"',
        '',
        '--grüße',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'plain body',
        '--grüße--',
        '',
      ].join('\r\n'),
      'latin1'
    )
    expect(parseRawEmail(raw).text?.trim()).toBe('plain body')
  })

  it('reads each header line on its own: one legacy byte does not spoil the UTF-8 ones', () => {
    const raw = Buffer.concat([
      Buffer.from('From: Jörg Müßig <j@example.com>\r\n', 'utf8'),
      Buffer.from('X-Mailer: caf\xe9\r\n', 'latin1'),
      Buffer.from('Subject: Grüße aus Köln\r\nTo: Zoë <zoe@example.com>\r\n\r\nbody', 'utf8'),
    ])
    const parsed = parseRawEmail(raw)
    expect(parsed.from).toBe('Jörg Müßig <j@example.com>')
    expect(parsed.subject).toBe('Grüße aus Köln')
    expect(parsed.toAddresses).toEqual(['Zoë <zoe@example.com>'])
  })

  it('decodes the good encoded-words of a run that has a bad one', () => {
    expect(
      decodeEncodedWords('=?utf-8?Q?=FF?= =?UTF-8?B?44GT44KT44Gr?= =?UTF-8?B?44Gh44Gv?=')
    ).toBe('=?utf-8?Q?=FF?=こんにちは')
    // Word by word means a character split across two words of such a run is
    // not put back together: those two words stay as written.
    expect(
      decodeEncodedWords('=?UTF-8?B?546L6A==?= =?UTF-8?B?irM=?= =?UTF-8?Q?=FF?= =?UTF-8?Q?ok?=')
    ).toBe('=?UTF-8?B?546L6A==?==?UTF-8?B?irM=?==?UTF-8?Q?=FF?=ok')
  })

  it('reads UTF-8 text sent under a Latin-1 or Windows-1252 label as UTF-8', () => {
    const utf8 = Buffer.from('Größe 会话', 'utf8')
    for (const label of ['iso-8859-1', 'windows-1252', 'latin1']) {
      const raw = message({ charsetParam: `charset=${label}`, encoding: '8bit', body: utf8 })
      expect(parseRawEmail(raw).text).toBe('Größe 会话')
    }
  })

  it('does not read an RFC 2231 name a second time as an encoded-word', () => {
    const raw = Buffer.from(
      [
        'Content-Type: application/pdf',
        "Content-Disposition: attachment; filename*=utf-8''%3D%3Futf-8%3FQ%3Fa.exe%3F%3D.pdf",
        'Content-Transfer-Encoding: base64',
        '',
        'JVBERi0xLjQK',
      ].join('\r\n'),
      'latin1'
    )
    expect(parseRawEmail(raw).attachments?.[0]?.filename).toBe('=?utf-8?Q?a.exe?=.pdf')
  })

  it('reads raw 8-bit bytes in an RFC 2231 name in the charset it declares', () => {
    const raw = Buffer.concat([
      Buffer.from(
        "Content-Type: application/pdf\r\nContent-Disposition: attachment; filename*=gbk''",
        'latin1'
      ),
      hex('b7a2c6b1'),
      Buffer.from('.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK', 'latin1'),
    ])
    expect(parseRawEmail(raw).attachments?.[0]?.filename).toBe('发票.pdf')
  })
})
