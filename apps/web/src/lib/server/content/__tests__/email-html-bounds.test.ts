// @vitest-environment node
/**
 * Inbound email HTML is converted in one pass over the sanitized markup, so
 * the time and memory a message takes follow its size and nothing else. These
 * are the bodies that used to take seconds to minutes, gigabytes, or throw.
 */
import { describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }))

vi.mock('@/lib/server/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: logged.warn,
    error: logged.error,
    fatal: () => {},
    child: () => makeLogger(),
  })
  return { logger: makeLogger(), createLogger: () => makeLogger() }
})

import { MAX_INBOUND_HTML_CHARS } from '../cap-email-html'
import { emailHtmlToContent, MAX_INBOUND_DOC_BYTES } from '../email-html-to-content'
import { MAX_ADDRESS_CHARS, MAX_LINK_CHARS } from '../email-html-to-doc'
import { tiptapContentFitsLimits } from '@/lib/server/sanitize-tiptap'

function timed<T>(run: () => T): { value: T; ms: number } {
  const started = performance.now()
  const value = run()
  return { value, ms: performance.now() - started }
}

/** The least time a step took over its tries, in milliseconds: of this process's CPU, and by the clock. */
interface Timing {
  cpu: number
  clock: number
}

/** Run `run` `tries` times and keep the least of each time in `least`. */
function time(run: () => unknown, tries: number, least: Timing): void {
  for (let i = 0; i < tries; i++) {
    const startedCpu = process.cpuUsage()
    const startedClock = performance.now()
    run()
    const clock = performance.now() - startedClock
    const used = process.cpuUsage(startedCpu)
    least.cpu = Math.min(least.cpu, (used.user + used.system) / 1000)
    least.clock = Math.min(least.clock, clock)
  }
}

/** The two sizes compared, four times apart, and a smaller one run first to warm up. */
const GROWTH_SIZES = { warmUp: 20_000, small: 60_000, large: 240_000 }
/** How many times longer the large size may take. In line with size is 4; quadratic is 16. */
const MAX_GROWTH = 10
/** Times under this many milliseconds are too short to compare, and count as this. */
const GROWTH_FLOOR_MS = 25

/**
 * How many times longer `run` takes at four times the size, by the measure
 * that grew the less. Other tests running beside this one stretch the clock,
 * and the engine's own threads, which collect memory while the step runs, add
 * to the CPU time. Work that grows faster than its input grows in both. Each
 * test file runs in a process of its own, so the CPU time is this test's.
 *
 * A step that looks too slow is timed again, more times: one slow try in
 * three is a collection or a busy machine more often than it is the step.
 */
function growth(run: (size: number) => unknown): number {
  const { warmUp, small, large } = GROWTH_SIZES
  run(warmUp)
  const smallTime: Timing = { cpu: Number.POSITIVE_INFINITY, clock: Number.POSITIVE_INFINITY }
  const largeTime: Timing = { cpu: Number.POSITIVE_INFINITY, clock: Number.POSITIVE_INFINITY }
  const ratio = (): number =>
    Math.min(
      largeTime.cpu / Math.max(smallTime.cpu, GROWTH_FLOOR_MS),
      largeTime.clock / Math.max(smallTime.clock, GROWTH_FLOOR_MS)
    )
  time(() => run(small), 3, smallTime)
  time(() => run(large), 3, largeTime)
  if (ratio() > MAX_GROWTH * 0.6) {
    time(() => run(small), 5, smallTime)
    time(() => run(large), 5, largeTime)
  }
  return ratio()
}

/** Use the processor for `ms` milliseconds of this process's time. */
function work(ms: number): void {
  const started = process.cpuUsage()
  let used = 0
  while (used < ms) {
    for (let i = 0; i < 20_000; i++) Math.sqrt(i)
    const now = process.cpuUsage(started)
    used = (now.user + now.system) / 1000
  }
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// Shapes that took from ten seconds to minutes, or gigabytes, before, at the
// longest a converted body can now be. The bound is loose so a loaded machine
// passes; the growth test below is the tight one, and `check:email-html-growth`
// runs the steps on Bun at four times this size.
const SLOW_BEFORE: Array<[string, string, string]> = [
  ['a web address followed by 128,000 dots', `<p>http://a.b/${'.'.repeat(128_000)} end</p>`, 'end'],
  ['a web address word repeated', `<p>${'http '.repeat(50_000)}end</p>`, 'end'],
  ['a long word before an @', `<p>${'a'.repeat(250_000)}@ end</p>`, 'end'],
  [
    'a link address made of comments',
    `<a href="http://e.com/${'<!---->'.repeat(140_000)}">a</a> end`,
    'end',
  ],
  [
    'an image address made of comments',
    `<img src="http://e.com/${'<!---->'.repeat(140_000)}"> end`,
    'end',
  ],
  ['42,000 non-breaking spaces', `<p>a${'&nbsp;'.repeat(42_000)}end</p>`, 'end'],
  ['60,000 line breaks', `<p>a${'<br>'.repeat(60_000)}end</p>`, 'end'],
  ['line breaks between empty tags', `<p>a${'<br><b></b>'.repeat(23_000)}end</p>`, 'end'],
  ['23,000 empty paragraphs', `<p>a</p>${'<p><br></p>'.repeat(23_000)}<p>end</p>`, 'end'],
  ['a numbered list of 25,000 items', `<ol>${'<li>a</li>'.repeat(25_000)}</ol>end`, 'end'],
  ['a body of unclosed tags', `${'<b>'.repeat(87_000)}end`, 'end'],
  ['a body of unclosed lists', `${'<ul><li>'.repeat(32_000)}end`, 'end'],
  ['a body of empty tags', `start${'<b></b>'.repeat(37_000)}end`, 'end'],
  ['unclosed emphasis marks', `<p>${'*a '.repeat(85_000)}end</p>`, 'end'],
  ['unclosed brackets', `<p>${'[a '.repeat(85_000)}end</p>`, 'end'],
  [
    'a pipe table of 2,400 rows under a 15,000 column header',
    `<p>${['|a'.repeat(15_000) + '|', '|-'.repeat(15_000) + '|', ...Array(2_400).fill('|x')].join('<br>')}<br>end</p>`,
    'end',
  ],
  [
    'a long preformatted block inside 248 lists',
    `${'<ul><li>'.repeat(248)}<pre>${'a\n'.repeat(1_900)}end</pre>`,
    'end',
  ],
  [
    'text that starts with a space, in 14,000 pieces',
    `<p>${'x'.repeat(125_000)}${' a<b></b>'.repeat(14_000)}end</p>`,
    'end',
  ],
  ['12,000 quote marks in preformatted text', `<pre>x\n${'&gt;'.repeat(12_000)}end</pre>`, 'end'],
  [
    'a long code block inside 248 lists',
    `${'<ul><li>'.repeat(248)}<pre><code>${'a\n'.repeat(1_900)}end</code></pre>`,
    'end',
  ],
  [
    '12,000 quote marks in a code block',
    `<pre><code>x\n${'&gt;'.repeat(12_000)}end</code></pre>`,
    'end',
  ],
  ['20,000 lines of code', `<pre><code>${'a\n'.repeat(20_000)}end</code></pre>`, 'end'],
  ['250,000 line ends in preformatted text', `<pre>a${'\n'.repeat(250_000)}end</pre>`, 'end'],
  [
    'an address of 60,000 opening and closing brackets',
    `<p>http://a.b/${'('.repeat(60_000)}${')'.repeat(60_000)} end</p>`,
    'end',
  ],
  [
    'an address followed by 128,000 brackets',
    `<p>http://a.b/(${')'.repeat(128_000)} end</p>`,
    'end',
  ],
  [
    '20,000 addresses that each end in brackets',
    `<p>${'http://a.b/(c)) '.repeat(20_000)}end</p>`,
    'end',
  ],
  [
    'a tilde fence in preformatted text before 20,000 lines',
    `<pre>${escapeHtml(`x\n\n<div>\n~~~\n\n${'a\n'.repeat(20_000)}`)}end</pre>`,
    'end',
  ],
]

describe('emailHtmlToContent on bodies built to be slow', () => {
  it.each(SLOW_BEFORE)(
    'converts %s quickly and keeps its last word',
    (_name, html, lastWord) => {
      const { value, ms } = timed(() => emailHtmlToContent(html))
      expect(value.text.endsWith(lastWord)).toBe(true)
      expect(ms).toBeLessThan(5_000)
    },
    120_000
  )

  // The sanitizer slows with nesting, so the deepest it accepts is the case to hold.
  it.each([
    ['paragraphs', '<p>w</p>'],
    ['line breaks', 'a<br>'],
    ['stray angle brackets', '<'],
    ['list items', '<li>a</li>'],
  ])(
    'converts the longest body of %s inside 499 levels of nesting',
    (_name, unit) => {
      for (const wrapper of ['<b>', '<div>', '<blockquote>']) {
        const open = wrapper.repeat(499)
        const count = Math.floor((MAX_INBOUND_HTML_CHARS - open.length - 16) / unit.length)
        const { value, ms } = timed(() => emailHtmlToContent(`${open}${unit.repeat(count)} end`))
        expect(value.text.endsWith('end')).toBe(true)
        expect(ms).toBeLessThan(10_000)
      }
    },
    120_000
  )

  describe('the measure of growth', () => {
    // Just over the floor at the small size, so the stub is the size of the steps measured.
    const unit = (GROWTH_FLOOR_MS + 5) / GROWTH_SIZES.small

    it('passes work that grows in line with size', () => {
      expect(growth((size) => work(size * unit))).toBeLessThan(MAX_GROWTH)
    })

    it('fails work that grows with the square of size', () => {
      expect(growth((size) => work((size * size * unit) / GROWTH_SIZES.small))).toBeGreaterThan(
        MAX_GROWTH
      )
    })

    it('fails a quadratic step that is under the floor at the small size', () => {
      // Just under the floor at the small size, and sixteen times that at the large one.
      const quadratic = (size: number): void =>
        work(((GROWTH_FLOOR_MS - 1) * size * size) / (GROWTH_SIZES.small * GROWTH_SIZES.small))
      expect(growth(quadratic)).toBeGreaterThan(MAX_GROWTH)
    })
  })

  it('takes time in line with size, whatever the content', () => {
    // A quadratic step would take sixteen times as long at four times the size.
    const bodies: Array<(size: number) => string> = [
      (size) => `<a href="http://e.com/${'<!---->'.repeat(size / 7)}">a</a>`,
      (size) => `<img src="http://e.com/${'<!---->'.repeat(size / 7)}">`,
      (size) =>
        `${'<span>'.repeat(501)}${'a<img src="a.png">b <a href="http://e.com/c">d</a>'.repeat(size / 47)}`,
      (size) => `<p>http://a.b/${'.'.repeat(size)}</p>`,
      (size) => `<p>${'http '.repeat(size / 5)}</p>`,
      (size) => `<p>a${'<br><b></b>'.repeat(size / 11)}b</p>`,
      (size) => `${'<ul><li>'.repeat(size / 8)}x`,
      (size) => `<pre>${'&gt;'.repeat(size / 4)}</pre>`,
      (size) => `<pre><code>${'&gt;'.repeat(size / 4)}</code></pre>`,
      (size) => `<pre>${'a\n'.repeat(size / 2)}</pre>`,
      (size) => `<p>http://a.b/${'('.repeat(size / 2)}${')'.repeat(size / 2)}</p>`,
      (size) => `<p>${'http://a.b/(c)) '.repeat(size / 16)}</p>`,
      (size) => `<p>${'x'.repeat(size / 2)}${' a<b></b>'.repeat(size / 18)}</p>`,
      (size) => `<p>x${'<i> a</i><b> a</b>'.repeat(size / 18)}</p>`,
      (size) => `<p>${'<img alt=" src=x ">'.repeat(size / 19)}</p>`,
    ]
    for (const body of bodies) {
      const grew = growth((size) => emailHtmlToContent(body(size)))
      expect(grew, body(40)).toBeLessThan(MAX_GROWTH)
    }
  }, 120_000)
})

describe('emailHtmlToContent on a body made long by what it does not read', () => {
  const megabytes = (count: number): number => count * 1024 * 1024

  it.each([
    [
      'a pasted screenshot before the words',
      `<div><img src="data:image/png;base64,${'A'.repeat(megabytes(3))}" alt="shot"></div>`,
    ],
    ['a long style sheet', `<html><head><style>${'.a{color:red}'.repeat(120_000)}</style></head>`],
    [
      'the comments Outlook writes for itself',
      `<!--[if gte mso 9]><xml>${'<o:x>y</o:x>'.repeat(130_000)}</xml><![endif]-->`,
    ],
  ])(
    'keeps the whole message after %s',
    (_name, unread) => {
      const { value, ms } = timed(() =>
        emailHtmlToContent(`<p>before</p>${unread}<p>the <b>whole</b> message</p>`)
      )
      expect(value.text).toBe('before\nthe whole message')
      expect(JSON.stringify(value.contentJson)).toContain('"bold"')
      expect(ms).toBeLessThan(5_000)
    },
    60_000
  )

  it('keeps a reply written below 600 KB of quoted text', () => {
    const quoted = '<div>quoted line of the earlier message, some words here</div>'.repeat(10_000)
    const { text } = emailHtmlToContent(
      `<blockquote type="cite">${quoted}</blockquote><div>my reply below</div>`
    )
    expect(text.endsWith('my reply below')).toBe(true)
  }, 60_000)
})

describe('emailHtmlToContent on a body longer than the conversion limit', () => {
  it('reads the start of it, however long it was made after it arrived', () => {
    const { text } = emailHtmlToContent(`<p>first</p>${'<p>word</p>'.repeat(100_000)}`)
    expect(text.startsWith('first\nword')).toBe(true)
    expect(text.length).toBeLessThan(MAX_INBOUND_HTML_CHARS)
  }, 60_000)

  // What tells the reader is a mark on the result, which the inbox words in
  // the reader's own language. Nothing is written into the message itself.
  const NOTICE_WORDS = /too long|left out|not kept/i

  it.each([
    ['paragraphs', '<p>word</p>'],
    ['lines of one paragraph', 'word<br>'],
    ['a few long paragraphs', `<p>${'word '.repeat(20_000)}</p>`],
    ['an unclosed quote', `<blockquote><p>${'word '.repeat(2_000)}</p>`],
    ['text nested too deeply to convert', `${'<b>'.repeat(600)}word `],
  ])(
    'marks a body of %s as cut, and adds no words of its own to it',
    (_name, unit) => {
      const html = unit.repeat(Math.ceil((MAX_INBOUND_HTML_CHARS + 10_000) / unit.length))
      const result = emailHtmlToContent(html)

      expect(result.cut).toBe(true)
      // The body ends where it was cut, which can be inside a word.
      expect(result.text.trimEnd()).toMatch(/w(o(rd?)?)?$/)
      expect(result.text).not.toMatch(NOTICE_WORDS)
      expect(JSON.stringify(result.contentJson)).not.toMatch(NOTICE_WORDS)
      expect(JSON.stringify(result.contentJson)).not.toContain('"italic"')
      expect(tiptapContentFitsLimits(result.contentJson as never)).toBe(true)
    },
    60_000
  )

  it('marks text stored with no document as cut too', () => {
    // Control characters take six bytes each as JSON, so this text is over
    // the document bound whatever it is stored as.
    const html = '\u0001'.repeat(MAX_INBOUND_HTML_CHARS + 10_000)
    const result = emailHtmlToContent(html)

    expect(result.contentJson).toBeNull()
    expect(result.cut).toBe(true)
    expect(result.text).not.toMatch(NOTICE_WORDS)
  }, 60_000)

  it('does not mark a body that was converted whole', () => {
    expect(emailHtmlToContent('<p>start</p>')).toEqual({
      text: 'start',
      contentJson: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'start' }] }],
      },
    })
    const whole = emailHtmlToContent('<p>word</p>'.repeat(90_000))
    expect(whole.text.endsWith('word')).toBe(true)
    expect(whole).not.toHaveProperty('cut')
  }, 60_000)
})

describe('emailHtmlToContent bounds what a message takes to store', () => {
  const storedBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))
  // 2,400 runs of text that alternate between plain and bold, so none joins the next.
  const runs = 'a<b>a</b>'.repeat(2_400)

  it.each([10_000, 50_000, 100_000, 200_000])(
    'stores the text of a link whose address is %i characters long, without the address',
    (length) => {
      const href = `https://e.example/${'x'.repeat(length)}`
      const { text, contentJson } = emailHtmlToContent(`<p><a href="${href}">${runs}</a></p>`)
      expect(text).toBe('a'.repeat(4_800))
      expect(storedBytes(contentJson)).toBeLessThan(400_000)
      expect(JSON.stringify(contentJson)).not.toContain('xxxx')
    }
  )

  it.each([300, 1_000, MAX_ADDRESS_CHARS])(
    'stores a bounded document, with its formatting, when an address of %i characters is on every run',
    (length) => {
      const href = `https://e.example/${'x'.repeat(length - 18)}`
      const { text, contentJson } = emailHtmlToContent(`<p><a href="${href}">${runs}</a> end</p>`)
      const stored = JSON.stringify(contentJson)

      expect(text).toBe(`${'a'.repeat(4_800)} end`)
      // The first runs keep the link, and every run keeps its bold.
      expect(stored.match(/"type":"link"/g)?.length).toBe(Math.floor(MAX_LINK_CHARS / length))
      expect(stored.match(/"type":"bold"/g)).toHaveLength(2_400)
      expect(storedBytes(contentJson)).toBeLessThan(MAX_INBOUND_DOC_BYTES / 2)
    }
  )

  it('keeps the formatting of the longest message in a script of three bytes a character', () => {
    const paragraphs = Math.floor(MAX_INBOUND_HTML_CHARS / 164)
    const { text, contentJson } = emailHtmlToContent(
      `<p><b>\u6f22</b>${'\u5b57'.repeat(149)}</p>`.repeat(paragraphs)
    )
    expect(text.replace(/\n/g, '').length).toBe(paragraphs * 150)
    expect(JSON.stringify(contentJson)).toContain('"type":"bold"')
    expect(storedBytes(contentJson)).toBeLessThanOrEqual(MAX_INBOUND_DOC_BYTES)
  }, 60_000)

  it('stores the text alone, and logs no error, when the text itself is over the bound', () => {
    logged.warn.mockClear()
    logged.error.mockClear()
    // A control character takes six bytes in a stored document.
    const { text, contentJson } = emailHtmlToContent(`<p>${'\u0001'.repeat(1_000_000)}</p>`)

    expect(contentJson).toBeNull()
    expect(text).toBe('\u0001'.repeat(1_000_000))
    expect(storedBytes(text)).toBeGreaterThan(MAX_INBOUND_DOC_BYTES)
    expect(logged.error).not.toHaveBeenCalled()
    expect(logged.warn).toHaveBeenCalledTimes(2)
    // Sizes and reasons only: nothing a log line holds is the sender's.
    expect(JSON.stringify(logged.warn.mock.calls)).not.toContain('\u0001')
  }, 60_000)

  it('keeps the links of a message with many links of ordinary length', () => {
    const links = Array.from(
      { length: 1_000 },
      (_, i) => `<a href="https://e.example/path/${i}?${'q'.repeat(100)}">link ${i}</a> `
    )
    const { contentJson } = emailHtmlToContent(`<p>${links.join('')}</p>`)
    expect(JSON.stringify(contentJson).match(/"type":"link"/g)).toHaveLength(1_000)
  })

  it.each([
    [
      'addresses written out in text',
      (n: number) => `https://e.example/${n}/${'x'.repeat(2_000)} `,
    ],
    [
      'images with long addresses and descriptions',
      (n: number) =>
        `<img src="https://e.example/${n}/${'x'.repeat(2_000)}" alt="${'d'.repeat(4_000)}"> w `,
    ],
    ['control characters', () => '\u0001'.repeat(2_000)],
    ['characters of three bytes', () => '\u8a9e'.repeat(2_000)],
    ['quote marks', () => '&quot;'.repeat(300)],
  ])(
    'stores a body full of %s within the limit, whichever way it is stored',
    (_name, unit) => {
      let body = ''
      for (let n = 0; body.length + unit(n).length < MAX_INBOUND_HTML_CHARS - 4_000; n++) {
        body += unit(n)
      }
      for (const depth of [0, 501]) {
        const { text, contentJson } = emailHtmlToContent(`${'<div>'.repeat(depth)}<p>${body}</p>`)
        // Text too long to store as a document is stored as text alone, all of it.
        expect(text.length).toBeGreaterThan(0)
        if (contentJson === null) expect(storedBytes(text)).toBeGreaterThan(MAX_INBOUND_DOC_BYTES)
        else expect(storedBytes(contentJson)).toBeLessThanOrEqual(MAX_INBOUND_DOC_BYTES)
      }
    },
    60_000
  )
})

describe('emailHtmlToContent stores only what the database takes', () => {
  // Postgres refuses a NUL in text and in JSON, and a surrogate with no partner in JSON.
  const refused = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
  // Each with its text as converted and, where that differs, its text when stored without formatting.
  const CASES: Array<[string, string, string, string?]> = [
    ['a NUL in text', '<p>a\u0000b</p>', 'ab'],
    ['a NUL in preformatted text', '<pre>a\u0000b</pre>', 'ab'],
    ['a NUL in a code block', '<pre><code>a\u0000b</code></pre>', 'ab'],
    [
      'a NUL in a link address',
      '<p><a href="https://a.b/\u0000x">link</a></p>',
      'link',
      'link (https://a.b/x)',
    ],
    ['a NUL in a tag name', '<p>a<b\u0000>b</b></p>', 'ab'],
    ['a NUL written as a reference', '<p>a&#0;b&#x0;</p>', 'a\ufffdb\ufffd'],
    ['half a character', '<p>a\ud83db</p>', 'a\ufffdb'],
    ['the second half of a character alone', '<p>a\ude00b</p>', 'a\ufffdb'],
    ['half a character written as a reference', '<p>a&#xD83D;b</p>', 'a\ufffdb'],
    [
      'half a character in an image description',
      '<p>a<img src="https://e.com/i.png" alt="x\ud83d">b</p>',
      'a\n[image]\nb',
      'a [image: x\ufffd] b',
    ],
    ['a whole character outside the first plane', '<p>a\u{1F600}b</p>', 'a\u{1F600}b'],
  ]

  it.each(CASES)('converts %s to a document that can be stored', (_name, html, expected) => {
    const { text, contentJson } = emailHtmlToContent(html)
    expect(text).toBe(expected)
    expect(contentJson).not.toBeNull()
    expect(JSON.stringify(contentJson)).not.toMatch(/\\u0000|\\ud[89a-f]/i)
    expect(text).not.toMatch(refused)
  })

  it.each(CASES)(
    'stores %s as text when the message nests too deeply to convert',
    (_name, html, expected, asText = expected) => {
      const { text, contentJson } = emailHtmlToContent(`${'<div>'.repeat(501)}${html}`)
      expect(text).toBe(asText)
      expect(contentJson).not.toBeNull()
      expect(JSON.stringify(contentJson)).not.toMatch(/\\u0000|\\ud[89a-f]/i)
      expect(text).not.toMatch(refused)
    }
  )

  it('keeps the formatting of a message that holds a NUL', () => {
    const { contentJson } = emailHtmlToContent(
      '<p>a <b>bo\u0000ld</b> word</p><ul><li>it\u0000em</li></ul>'
    )
    expect(contentJson?.content).toEqual([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'a ' },
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' word' },
        ],
      },
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }],
          },
        ],
      },
    ])
  })

  it('does not leave half a character where the body is cut at the limit', () => {
    const html = `<p>${'x'.repeat(MAX_INBOUND_HTML_CHARS - 4)}\u{1F600}\u{1F600}</p>`
    const { text } = emailHtmlToContent(html)
    expect(text.length).toBeGreaterThan(MAX_INBOUND_HTML_CHARS - 10)
    expect(text).not.toMatch(refused)
  })
})

describe('emailHtmlToContent keeps the formatting a stored message can hold', () => {
  it('keeps the numbered paragraphs Outlook writes for a list as a numbered list', () => {
    const { contentJson, text } = emailHtmlToContent(
      `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:l1 level1 lfo2'><![if !supportLists]>` +
        `<span style='mso-list:Ignore'>1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; ` +
        `</span></span><![endif]>First<o:p></o:p></p>` +
        `<p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>2.` +
        `<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span><![endif]>Second<o:p></o:p></p>`
    )
    const item = (value: string) => ({
      type: 'listItem',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }],
    })
    expect(contentJson?.content).toEqual([
      { type: 'orderedList', content: [item('First'), item('Second')] },
    ])
    expect(text).toBe('First\nSecond')
  })

  it('keeps underline and strike marks through to the stored document', () => {
    const { contentJson } = emailHtmlToContent('<p><u>under</u> <s>struck</s> <del>gone</del></p>')
    expect(contentJson?.content?.[0].content).toEqual([
      { type: 'text', text: 'under', marks: [{ type: 'underline' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'struck', marks: [{ type: 'strike' }] },
      { type: 'text', text: ' ' },
      { type: 'text', text: 'gone', marks: [{ type: 'strike' }] },
    ])
  })
})

describe('emailHtmlToContent keeps text and only text', () => {
  it.each([
    ['preformatted block', '<pre>', '</pre>'],
    ['code block', '<pre><code>', '</code></pre>'],
  ])('keeps every line of a long %s', (_name, open, close) => {
    const lines = Array.from({ length: 6_000 }, (_, i) => `line ${i}`)
    const { text } = emailHtmlToContent(`${open}${lines.join('\n')}${close}`)
    expect(text.split('\n')).toEqual(lines)
  })

  it('keeps a link around code through to the stored document', () => {
    const { contentJson } = emailHtmlToContent(
      '<p><a href="https://e.com/commit/abc"><code>abc1234</code></a></p>'
    )
    expect(contentJson?.content?.[0].content).toEqual([
      {
        type: 'text',
        text: 'abc1234',
        marks: [
          { type: 'code' },
          expect.objectContaining({
            type: 'link',
            attrs: expect.objectContaining({ href: 'https://e.com/commit/abc' }),
          }),
        ],
      },
    ])
  })

  it('links an address with a scheme in capitals to the address in lower case', () => {
    const { contentJson } = emailHtmlToContent('<p>HTTPS://E.COM/Up</p>')
    expect(contentJson?.content?.[0].content).toEqual([
      {
        type: 'text',
        text: 'HTTPS://E.COM/Up',
        marks: [
          expect.objectContaining({
            type: 'link',
            attrs: expect.objectContaining({ href: 'https://e.com/Up' }),
          }),
        ],
      },
    ])
  })

  it('keeps every paragraph of a message with more paragraphs than a stored document holds', () => {
    const { text } = emailHtmlToContent(
      Array.from({ length: 9_000 }, (_, i) => `<p>paragraph ${i}</p>`).join('')
    )
    expect(text.split('\n').filter(Boolean)).toEqual(
      Array.from({ length: 9_000 }, (_, i) => `paragraph ${i}`)
    )
  })

  it('keeps the text inside quotes and lists nested deeper than a stored document holds', () => {
    const { text } = emailHtmlToContent(
      `${'<blockquote>'.repeat(40)}<p>innermost quote</p>${'</blockquote>'.repeat(40)}` +
        `${'<ul><li>'.repeat(40)}innermost item${'</li></ul>'.repeat(40)}<p>after</p>`
    )
    expect(text).toContain('innermost quote')
    expect(text).toContain('innermost item')
    expect(text).toContain('after')
  })

  it.each([600, 5_000])(
    'never stores style or script bodies, at %i tags deep',
    (depth) => {
      const html =
        `<html><head><style>.secret-css { color: red }</style><title>secret title</title></head><body>` +
        `${'<div>'.repeat(depth)}<script>secretScript()</script><style>.more-css {}</style>` +
        `<p>real <b>words</b></p>${'</div>'.repeat(depth)}</body></html>`
      const { text, contentJson } = emailHtmlToContent(html)
      expect(text).toBe('real words')
      expect(JSON.stringify(contentJson)).not.toMatch(/secret|more-css/)
    },
    60_000
  )

  it('shows nothing from inside a template or an xml element, as a mail client shows nothing', () => {
    const { text, contentJson } = emailHtmlToContent(
      '<p>before</p><template><p>secret template</p></template>' +
        '<xml><o:OfficeDocumentSettings>secret settings</o:OfficeDocumentSettings></xml>' +
        '<TEMPLATE id="t">secret capitals</TEMPLATE><p>after <b>both</b></p>'
    )
    expect(text).toBe('before\nafter both')
    expect(JSON.stringify(contentJson)).not.toContain('secret')
  })

  it('leaves characters that markdown reads as formatting as they were typed', () => {
    const typed =
      '*not bold* _nor this_ [not](a link) `x` # no heading | a | b | 1. one ~~~ > quote'
    const { text, contentJson } = emailHtmlToContent(`<p>${escapeHtml(typed)}</p>`)
    expect(text).toBe(typed)
    expect(JSON.stringify(contentJson)).not.toContain('"marks"')
  })
})

describe('emailHtmlToContent on broken markup nested too deeply to convert', () => {
  // Stored as text, such a message keeps every word the conversion would have kept.
  it.each([
    ['a stray quote in a tag', '<img alt="5" tall">one<p title=it\'s>two</p>'],
    ['a quoted value that swallows a tag', '<p title="x>lost</p><p class="y">one'],
    ['a quote in a closing tag', "one</b class='>two<p>three</p>"],
    ['a value with no attribute name', '<p ="x>one</p>two'],
    ['odd comment ends', '<!-- a --!><p>one</p><!--><p>two</p><!---><p>three</p>'],
    ['closing tags with no name', '</ p>one<//>two</>three'],
    ['a CDATA section', '<![CDATA[one <b>two</b> ]]>three'],
    ['a head that is never closed', '<head><title>t</title><style>p{}</style><body><p>one</p>'],
    ['an option list', '<select><option>a<option>b</select><p>one</p>'],
    ['a form', '<form><p>label</p><input value="v"></form><p>one</p>'],
    ['a button', '<p>one <button>press</button> two</p>'],
    ['raw text elements', '<textarea>t</textarea>one<iframe>i</iframe>two<xmp><p>x</p></xmp>three'],
    ['a declaration and an instruction', '<!DOCTYPE html><?xml version="1.0"?><p>one</p>'],
    ['character references', '<p>one &amp; two &lt;three&gt; &#70;our &rsquo;five&rsquo;</p>'],
  ])('keeps the words the conversion keeps: %s', (_name, body) => {
    const words = (text: string): string[] => text.match(/[a-zA-Z&<>\u2019]+/g) ?? []
    const converted = emailHtmlToContent(`${'<div>'.repeat(300)}${body}`).text
    const asText = emailHtmlToContent(`${'<div>'.repeat(501)}${body}`).text

    expect(words(converted).length).toBeGreaterThan(0)
    expect(words(asText)).toEqual(expect.arrayContaining(words(converted)))
    expect(asText).not.toContain('p{}')
  })
})

describe('emailHtmlToContent on a message stored without its formatting', () => {
  type Stored = { type: string; text?: string; attrs?: unknown; content?: Stored[] }

  // What a reader loses with the formatting unless it is written out as text.
  const BODY =
    '<h2>Title</h2><p>First <b>bold</b> word.</p><div>line one</div><div>line two</div>' +
    '<table><tr><td>cellA</td><td>cellB</td></tr><tr><td>cellC</td><td>cellD</td></tr></table>' +
    '<ul><li>item1</li><li>item2</li></ul>' +
    '<p>before<img src="https://cdn.example.com/a.png" alt="diagram">after</p>' +
    '<pre>def f():\n    return 1\n\tx  y</pre>' +
    '<p>See <a href="https://example.com/x">the link</a> end.</p>'

  const KEPT = [
    'Title',
    'First bold word.',
    'line one\nline two',
    'cellA cellB\ncellC cellD',
    'item1\nitem2',
    'before [image: diagram] after',
    'def f():\n    return 1\n\tx  y',
    'See the link (https://example.com/x) end.',
  ]

  // Past the nodes of a document, the lines of a table follow the lines before it.
  const PAST_NODES =
    'Title\n\nFirst bold word.\n\nline one\nline two\ncellA cellB\ncellC cellD\n\nitem1\nitem2\n\n' +
    'before [image: diagram] after\n\ndef f():\n    return 1\n\tx  y\n\n' +
    'See the link (https://example.com/x) end.'

  const blocksOf = (node: Stored | null): Stored[] => node?.content ?? []

  it.each([
    ['nested too deeply, before the body', `${'<span>'.repeat(501)}${BODY}`],
    ['nested too deeply, after the body', `${BODY}${'<font>'.repeat(501)}`],
  ])('keeps preformatted text, images, links and word boundaries when it is %s', (_name, html) => {
    const { text, contentJson } = emailHtmlToContent(html)
    expect(text).toBe(KEPT.join('\n'))
    const blocks = blocksOf(contentJson as Stored)
    expect(blocks.filter((block) => block.type === 'codeBlock')).toEqual([
      {
        type: 'codeBlock',
        attrs: { language: 'email-pre' },
        content: [{ type: 'text', text: 'def f():\n    return 1\n\tx  y' }],
      },
    ])
    expect(blocks.map((block) => block.type)).toEqual([
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'codeBlock',
      'paragraph',
    ])
  })

  it('keeps them past the nodes a stored document holds', () => {
    const { text, contentJson } = emailHtmlToContent(`${'<p>w</p>'.repeat(2_500)}${BODY}`)
    expect(tiptapContentFitsLimits(contentJson!)).toBe(true)
    expect(text.endsWith(`\n\n${PAST_NODES}`)).toBe(true)
    const blocks = blocksOf(contentJson as Stored)
    expect(blocks[blocks.length - 1].content?.[0].text?.endsWith(`\n\n${PAST_NODES}`)).toBe(true)
  })

  it('keeps them when the document is too large to store and its text is stored as paragraphs', () => {
    // Control characters take six bytes each in JSON, and a link address is stored
    // again on every run of its text: together over the bound, and under it as text,
    // where the address is written once.
    const href = `https://e.example/${'x'.repeat(8_000)}`
    const link = `<p><a href="${href}">${'<b>a</b>b'.repeat(40)}</a></p>`
    const html = `<p>${'\u0001'.repeat(625_000)}</p>${link}${BODY}`
    logged.warn.mockClear()
    const { text, contentJson } = emailHtmlToContent(html)
    expect(logged.warn).toHaveBeenCalledWith(
      { reason: 'too large' },
      'inbound email document cannot be stored; storing it as text'
    )
    expect(contentJson).not.toBeNull()
    expect(text.endsWith(KEPT.join('\n'))).toBe(true)
    expect(text).toContain(`${'ab'.repeat(40)} (${href})`)
    expect(JSON.stringify(contentJson)).toContain('"language":"email-pre"')
  })

  it('keeps them when the text alone is stored', () => {
    // Control characters take six bytes each in JSON, so this text fits no document.
    const html = `<p>${'\u0001'.repeat(700_000)}</p>${BODY}`
    const { text, contentJson } = emailHtmlToContent(html)
    expect(contentJson).toBeNull()
    expect(text.endsWith(`\n\n${PAST_NODES}`)).toBe(true)
  })

  it('writes no image that is not shown and no address that is not a web or mail address', () => {
    const html =
      `${'<span>'.repeat(501)}<p>a<img src="https://e.com/p.gif" width="1" height="1">b</p>` +
      '<p><a href="javascript:alert(1)">c</a> <a href="https://e.com/d">https://e.com/d</a></p>'
    expect(emailHtmlToContent(html).text).toBe('ab\nc https://e.com/d')
  })

  it('reads a megabyte of images, links and preformatted lines nested too deeply in time that follows its length', () => {
    const deep = '<span>'.repeat(501)
    const unit =
      'a<img src="https://e.com/a.png" alt="b">c <a href="https://e.com/d">e</a><pre>  f\n</pre>'
    const html = `${deep}${unit.repeat(Math.floor(1_000_000 / unit.length))}end`
    const started = performance.now()
    const { text } = emailHtmlToContent(html)
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(text.endsWith('end')).toBe(true)
  }, 60_000)
})

describe('emailHtmlToContent when a step fails', () => {
  it('keeps the text, without style or script bodies, and does not throw', async () => {
    vi.resetModules()
    vi.doMock('../sanitize-email-html', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../sanitize-email-html')>()),
      sanitizeEmailHtml: () => {
        throw new RangeError('Maximum call stack size exceeded.')
      },
    }))
    const { emailHtmlToContent: convert } = await import('../email-html-to-content')
    const html =
      '<style>.secret { }</style><p>first &amp; line<br>second <b>line</b></p>' +
      '<script>secret()</script><textarea>secret</textarea><div>third &lt;line&gt;</div>'

    const { text, contentJson } = convert(html)

    expect(text).toBe('first & line\nsecond line\nthird <line>')
    expect(JSON.stringify(contentJson)).not.toContain('secret')
    vi.doUnmock('../sanitize-email-html')
    vi.resetModules()
  })

  it('stores the text alone when not even plain paragraphs of it can be stored', async () => {
    vi.resetModules()
    vi.doMock('../json-bytes', () => ({
      measureJson: () => ({ bytes: Number.MAX_SAFE_INTEGER, storable: true }),
    }))
    const { emailHtmlToContent: convert } = await import('../email-html-to-content')

    const result = convert('<style>.secret { }</style><p>first <b>line</b></p><div>second</div>')

    expect(result).toEqual({ text: 'first line\n\nsecond', contentJson: null })
    vi.doUnmock('../json-bytes')
    vi.resetModules()
  })

  it('logs an error when the text cannot be stored for a reason other than its size', async () => {
    vi.resetModules()
    vi.doMock('../email-html-to-doc', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../email-html-to-doc')>()),
      emailHtmlToDoc: () => {
        throw new TypeError('unexpected')
      },
      plainBlocksAsDoc: () => {
        throw new TypeError('unexpected')
      },
    }))
    const { emailHtmlToContent: convert } = await import('../email-html-to-content')
    logged.error.mockClear()

    expect(convert('<p>first <b>line</b></p>')).toEqual({ text: 'first line', contentJson: null })
    expect(logged.error).toHaveBeenCalledTimes(1)
    vi.doUnmock('../email-html-to-doc')
    vi.resetModules()
  })
})
