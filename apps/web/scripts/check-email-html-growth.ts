#!/usr/bin/env bun
/**
 * Inbound email growth check: the time each step of the conversion takes must
 * follow the length of the message, on the runtime the server runs on. So
 * must the time it takes to show what was stored.
 *
 * The unit tests hold the same property, on Node and at sizes inside the
 * conversion limit. The server runs on Bun, and the two engines build and
 * read strings differently, so this runs under Bun, in the same way as the
 * other `check:*` scripts. Each body is built at two sizes, four times apart,
 * and every step is timed on both, in CPU time and by the clock. A busy
 * machine stretches the clock, and the engine's own threads, which collect
 * memory while the step runs, add to the CPU time at the large size alone.
 * Work that grows faster than its input grows in both, so a step fails the
 * check when it takes far more than four times as long at four times the
 * size by both measures. The steps are called directly, so the sizes are not
 * held to the conversion limit.
 *
 * The sanitizer is one of the steps, and so is the whole conversion as the
 * server calls it: a body can be slow in a library the conversion calls, or
 * only where one step hands over to the next. The step that builds the
 * document is timed on the sanitized HTML it is given in production, and on
 * the raw body as well, which is the harder case for it.
 *
 *   bun run --cwd apps/web check:email-html-growth
 *   bun run --cwd apps/web check:email-html-growth 'link address'   (only the bodies so named)
 */
// The conversion logs each message it stores as text, which is not what this
// prints. The logger takes its level when it is loaded, so the level is set
// first and the modules are loaded after it.
process.env.LOG_LEVEL ??= 'silent'

export {}

const { removeQuotedHistory } = await import('../src/lib/server/content/email-quoted-history')
const { emailHtmlAsBlocks, emailHtmlAsText, storableText, withoutUnreadHtml } =
  await import('../src/lib/server/content/email-html-scan')
const { emailHtmlToContent } = await import('../src/lib/server/content/email-html-to-content')
const { emailHtmlToDoc, plainBlocksAsDoc, textAsPlainDoc } =
  await import('../src/lib/server/content/email-html-to-doc')
const { measureJson } = await import('../src/lib/server/content/json-bytes')
const { EmailHtmlTooDeepError, MAX_INBOUND_HTML_DEPTH, sanitizeEmailHtml } =
  await import('../src/lib/server/content/sanitize-email-html')
const { generateContentHTML } = await import('../src/lib/shared/content-html')

const SMALL = 250_000
const LARGE = 1_000_000
/** How many times longer the large size may take. Linear is 4; quadratic is 16. */
const MAX_RATIO = 9
/** Times under this are too short to compare. */
const FLOOR_MS = 20

/** A line that opens quoted history, so that what follows it is read as a quote and a reply. */
const ATTRIBUTION = '<div>On Mon, 1 Jan 2026 at 10:00, Sam wrote:</div>'
const QUOTE = '<blockquote>q</blockquote>'

/** More tags open at once than the sanitizer reads, so that what follows is stored as text. */
const TOO_DEEP = '<span>'.repeat(MAX_INBOUND_HTML_DEPTH + 1)
/** Paragraphs enough to use up the nodes of a document, so that what follows goes into its closing block. */
const NO_NODES_LEFT = '<p>w</p>'.repeat(2_500)

/** `count` attributes of a tag, each with a name of its own. */
function manyAttributes(count: number): string {
  return Array.from({ length: count }, (_, i) => ` a${i}=1`).join('')
}

/** A body that is one tag whose attribute holds `fill`, for each attribute a sanitizer may read as an address or parse. */
const FILLED_ATTRIBUTES: Array<[string, string]> = [
  ['a', 'href'],
  ['img', 'src'],
  ['img', 'srcset'],
  ['img', 'alt'],
  ['p', 'style'],
  ['td', 'background'],
  ['blockquote', 'cite'],
  ['form', 'action'],
  ['video', 'poster'],
  ['div', 'data-x'],
]

function filledAttributeBodies(
  name: string,
  fill: (size: number) => string
): Record<string, (size: number) => string> {
  return Object.fromEntries(
    FILLED_ATTRIBUTES.map(([tag, attribute]) => [
      `${name} in ${attribute} of ${tag}`,
      (n: number) => `<${tag} ${attribute}="${fill(n)}">x</${tag}> end`,
    ])
  )
}

const BODIES: Record<string, (size: number) => string> = {
  ...filledAttributeBodies('comments', (n) => `http://e.com/${'<!---->'.repeat(n / 7)}`),
  ...filledAttributeBodies('one long value', (n) => `http://e.com/${'a'.repeat(n)}`),
  'comments written as references in a link address': (n) =>
    `<a href="http://e.com/${'&lt;!----&gt;'.repeat(n / 12)}">a</a>`,
  'comments that never close in a link address': (n) =>
    `<a href="http://e.com/${'<!--'.repeat(n / 4)}">a</a>`,
  'spaces and line ends in a link address': (n) =>
    `<a href="http://e.com/${' \n'.repeat(n / 2)}">a</a>`,
  'links whose addresses hold comments': (n) =>
    `<a href="http://e.com/${'<!---->'.repeat(1_100)}">a</a>`.repeat(n / 7_730),
  'images whose addresses hold comments': (n) =>
    `<img src="http://e.com/${'<!---->'.repeat(1_100)}">`.repeat(n / 7_725),
  // Each address is of a length that is kept, and a comment only once its spaces are taken out.
  'links whose addresses hold comments with spaces in them': (n) =>
    `<a href="http://e.com/${'<! -- -->'.repeat(900)}">a</a>`.repeat(n / 8_130),
  'images whose addresses hold comments with spaces in them': (n) =>
    `<img src="http://e.com/${'<\n!\t---->'.repeat(900)}">`.repeat(n / 8_125),
  'a link and an image address made of comments': (n) =>
    `<a href="${'<!---->'.repeat(n / 14)}">a</a><img src="${'<!---->'.repeat(n / 14)}">`,
  'a list of image addresses': (n) =>
    `<img src="a.png" srcset="${'http://e.com/a.png 1x, '.repeat(n / 23)}">`,
  'style declarations': (n) => `<p style="${'color:red;'.repeat(n / 10)}">x</p>`,
  'tags with a style': (n) => '<span style="color:red;font-size:12px">a</span>'.repeat(n / 46),
  'one link of many attributes': (n) => `<a${manyAttributes(n / 9)} href="http://e.com/">x</a>`,
  'one paragraph of many attributes': (n) => `<p${manyAttributes(n / 9)}>x</p>`,
  'one attribute many times': (n) => `<a${' href=http://e.com/a'.repeat(n / 20)}>x</a>`,
  'links with long addresses': (n) =>
    `<a href="http://e.com/${'a'.repeat(8_000)}">x</a> `.repeat(n / 8_030),
  'images with descriptions': (n) =>
    `<img src="http://e.com/a.png" alt="${'a'.repeat(500)}">`.repeat(n / 538),
  'images drawn too small to see': (n) =>
    '<img src="http://e.com/p.gif" width="1" height="1">'.repeat(n / 51),
  'text, then images drawn too small to see': (n) =>
    `<p>${'a'.repeat(n / 2)}</p>${'<img src=a width=1 height=1>'.repeat(n / 2 / 28)}`,
  'images between words, stored as text': (n) =>
    `${TOO_DEEP}${'a<img src="http://e.com/a.png" alt="b">c '.repeat(n / 41)}`,
  'links, stored as text': (n) =>
    `${TOO_DEEP}${'<a href="http://e.com/a">a</a> <a href="http://e.com/b">http://e.com/b</a> '.repeat(n / 76)}`,
  'links left open, stored as text': (n) =>
    `${TOO_DEEP}${'<a href="http://e.com/a">a'.repeat(n / 26)}`,
  'one link of many pieces, stored as text': (n) =>
    `${TOO_DEEP}<a href="http://e.com/a">${'a<b>b</b>'.repeat(n / 9)}</a>`,
  'preformatted blocks, stored as text': (n) =>
    `${TOO_DEEP}${'<pre>  a\n\tb</pre>c'.repeat(n / 20)}`,
  'preformatted text of links and images, stored as text': (n) =>
    `${TOO_DEEP}<pre>${'<a href="http://e.com/a">a</a><img src="http://e.com/a.png"><p>b</p>\n'.repeat(n / 70)}</pre>`,
  'table cells, stored as text': (n) =>
    `${TOO_DEEP}<table>${'<tr><td>a</td><td>b</td></tr>'.repeat(n / 29)}</table>`,
  'blocks that open and never close, stored as text': (n) =>
    `${TOO_DEEP}${'<div><p>a'.repeat(n / 9)}`,
  'images past the nodes of a document': (n) =>
    `${NO_NODES_LEFT}${'a<img src="http://e.com/a.png" alt="b">c<br>'.repeat(n / 43)}`,
  'images in links past the nodes of a document': (n) =>
    `${NO_NODES_LEFT}${'<a href="http://e.com/a"><img src="http://e.com/a.png"></a>'.repeat(n / 59)}`,
  'images in preformatted text': (n) =>
    `<pre>${'a<img src="http://e.com/a.png" alt="b">c\n'.repeat(n / 41)}</pre>`,
  'control characters, stored as text alone': (n) => `<p>${'\u0001'.repeat(n)}</p><pre>  a</pre>`,
  'text in pieces that start with a space': (n) =>
    `<p>${'x'.repeat(n / 2)}${' a<b></b>'.repeat(n / 18)}</p>`,
  'text in pieces that end with a space': (n) => `<p>x${'<b></b>a '.repeat(n / 9)}</p>`,
  'pieces with alternating marks': (n) => `<p>x${'<i> a</i><b> a</b>'.repeat(n / 18)}</p>`,
  'spaces between empty tags': (n) => `<p>a${' <b></b>'.repeat(n / 8)}b</p>`,
  'no-break spaces between empty tags': (n) => `<p>a${'&nbsp;<b></b>'.repeat(n / 13)}b</p>`,
  'line breaks between empty tags': (n) => `<p>a${'<br><b></b>'.repeat(n / 11)}b</p>`,
  'line breaks': (n) => `<p>a${'<br>'.repeat(n / 4)}b</p>`,
  paragraphs: (n) => '<p>w</p>'.repeat(n / 8),
  'list items': (n) => `<ul>${'<li>a</li>'.repeat(n / 10)}</ul>`,
  'unclosed lists': (n) => '<ul><li>'.repeat(n / 8),
  'unclosed quotes': (n) => '<blockquote>'.repeat(n / 12),
  'numbered paragraphs': (n) => '<p>1.&nbsp; a</p>'.repeat(n / 17),
  'one long link address on many runs': (n) =>
    `<p><a href="https://e.example/${'x'.repeat(n / 2)}">${'a<b>a</b>'.repeat(n / 18)}</a></p>`,
  'many links': (n) => '<a href="https://e.example/a">a</a> '.repeat(n / 36),
  'unclosed links': (n) => '<a href="https://e.example/a">a'.repeat(n / 31),
  'links of many runs': (n) =>
    `<a href="https://e.example/a">${'a<b>a</b>'.repeat(40)}</a><br>`.repeat(n / 400),
  'addresses in text': (n) => 'https://e.example/a www.e.example a@e.example '.repeat(n / 46),
  'a word before an @': (n) => `<p>${'a'.repeat(n)}@ end</p>`,
  'dots after an address': (n) => `<p>http://a.b/${'.'.repeat(n)}</p>`,
  'attributes inside a value': (n) => `<p>${'<img alt=" src=x ">'.repeat(n / 19)}</p>`,
  'one tag of many attributes': (n) => `<img${' alt=" src=x "'.repeat(n / 14)} src="y">`,
  'a tag of equals signs': (n) => `<a ${'='.repeat(n)}>x</a>`,
  'stray angle brackets': (n) => '<'.repeat(n),
  'stray ampersands': (n) => '&'.repeat(n),
  'character references': (n) => `<p>${'&gt;&#62;&nbsp;'.repeat(n / 15)}</p>`,
  'preformatted lines': (n) => `<pre>${'a\n'.repeat(n / 2)}</pre>`,
  'preformatted line ends': (n) => `<pre>a${'\n'.repeat(n)}b</pre>`,
  'preformatted blocks': (n) => '<pre>a\nb</pre>'.repeat(n / 14),
  'links in preformatted text': (n) =>
    `<pre>${'<a href="https://e.com/a">a</a>\n'.repeat(n / 33)}</pre>`,
  'links left open in preformatted text': (n) =>
    `<pre>${'<a href="https://e.com/a">a\n'.repeat(n / 29)}</pre>`,
  'addresses in preformatted text': (n) =>
    `<pre>${'https://e.com/a b@e.com\n'.repeat(n / 24)}</pre>`,
  'starts of addresses in preformatted text': (n) =>
    `<pre>${'http://http://https:// a@ @@.@ '.repeat(n / 31)}</pre>`,
  'one long address in preformatted text': (n) => `<pre>https://e.com/${'a('.repeat(n / 2)}</pre>`,
  'paragraphs in preformatted text': (n) => `<pre>${'<p>a</p>'.repeat(n / 8)}</pre>`,
  'preformatted text inside preformatted text': (n) => `${'<pre>a\n'.repeat(n / 7)}`,
  'lines of code': (n) => `<pre><code>${'a\n'.repeat(n / 2)}</code></pre>`,
  'code blocks': (n) => '<pre><code>a</code></pre>'.repeat(n / 25),
  'one long link address on many runs of code': (n) =>
    `<p><a href="https://e.example/${'x'.repeat(n / 2)}">${'a<code>a</code>'.repeat(n / 30)}</a></p>`,
  'links around code': (n) => '<a href="https://e.example/a"><code>a</code></a> '.repeat(n / 49),
  'brackets inside an address': (n) => `<p>http://a.b/${'('.repeat(n / 2)}${')'.repeat(n / 2)}</p>`,
  'brackets after an address': (n) => `<p>http://a.b/(${')'.repeat(n)}</p>`,
  'addresses that end in brackets': (n) => `<p>${'http://a.b/(c)) '.repeat(n / 16)}</p>`,
  'addresses in capitals': (n) => 'HTTPS://E.EXAMPLE/A '.repeat(n / 20),
  'unfinished comments': (n) => '<!-- a --'.repeat(n / 9),
  'unclosed raw text elements': (n) => '<style>a'.repeat(n / 8),
  'embedded images': (n) => `<img src="data:image/png;base64,${'A'.repeat(300)}">`.repeat(n / 329),
  'one embedded image': (n) => `<p>a</p><img src="data:image/png;base64,${'A'.repeat(n)}"><p>b</p>`,
  'comments and style sheets': (n) => '<!-- c --><style>p{}</style><p>w</p>'.repeat(n / 36),
  'text in and out of quotes': (n) => '<p>a</p><blockquote><p>b</p></blockquote>'.repeat(n / 41),
  'answers between quoted lines': (n) =>
    `${ATTRIBUTION}${'<blockquote>q</blockquote><div>a</div>'.repeat(n / 38)}`,
  'a reply above quotes that never close': (n) =>
    `<div>a</div>${ATTRIBUTION}${'<blockquote>q'.repeat(n / 13)}`,
  'quotes that close and never opened': (n) => `${ATTRIBUTION}${'q</blockquote>'.repeat(n / 14)}`,
  'quotes nested and closed': (n) =>
    `<div>a</div>${ATTRIBUTION}${'<blockquote>q'.repeat(n / 27)}${'</blockquote>'.repeat(n / 27)}<div>b</div>`,
  'attribution lines': (n) => '<div>On Mon, Sam wrote:</div><p>a</p>'.repeat(n / 37),
  'attribution lines that never finish': (n) =>
    `<p>On ${'<b>a</b> '.repeat(40)}</p>`.repeat(n / 370),
  'attribution lines below a quote': (n) =>
    `${ATTRIBUTION}${QUOTE}${'<div>On Mon, Sam wrote:</div><blockquote>q</blockquote>'.repeat(n / 55)}`,
  'attribution lines in quotes between answers': (n) =>
    `${ATTRIBUTION}${'<blockquote>On Mon, Sam wrote:<br>q</blockquote><div>a</div>'.repeat(n / 60)}`,
  'space below a quote': (n) => `${ATTRIBUTION}${QUOTE}${' '.repeat(n)}<div>a</div>`,
  'spaces written as references below a quote': (n) =>
    `${ATTRIBUTION}${QUOTE}${'&nbsp;&#8203;&#x200b;'.repeat(n / 21)}`,
  'comments below a quote': (n) => `${ATTRIBUTION}${QUOTE}${'<!-- c -->a'.repeat(n / 11)}`,
  'style sheets below a quote': (n) =>
    `${ATTRIBUTION}${QUOTE}${'<style>p{}</style>a'.repeat(n / 19)}`,
  'unfinished tags below a quote': (n) => `${ATTRIBUTION}${QUOTE}${'<div '.repeat(n / 5)}`,
  'signature blocks below a quote': (n) =>
    `${ATTRIBUTION}${QUOTE}${'<div class="gmail_signature">s</div>-- <br>'.repeat(n / 43)}`,
  'separator words in sentences': (n) => '<p>-----Original Message----- x</p>'.repeat(n / 35),
  'separator words with no dashes': (n) => `Original Message${' '.repeat(40)}`.repeat(n / 56),
  'separator words after dashes': (n) =>
    `<p>${'-'.repeat(n / 2)}Original Message${' '.repeat(n / 2)}x</p>`,
  'separator lines below a quote': (n) =>
    `${ATTRIBUTION}${QUOTE}${'<blockquote>-----Original Message-----</blockquote><p>a</p>'.repeat(n / 58)}`,
  'quote containers': (n) =>
    '<div class="gmail_quote"><blockquote>q</blockquote></div>a'.repeat(n / 58),
  'quote classes that never close': (n) => '<div class="gmail_quote '.repeat(n / 24),
  'divider styles': (n) => '<div style="border-top:solid">From: a</div>'.repeat(n / 43),
  'NUL characters': (n) => `<p>${'a\u0000'.repeat(n / 2)}</p>`,
  'halves of characters': (n) => `<p>${'a\ud83d'.repeat(n / 2)}</p>`,
}

/** The sanitized HTML of a body, or null for one nested too deeply, which production stores as text. */
function sanitized(html: string): string | null {
  try {
    return sanitizeEmailHtml(html, MAX_INBOUND_HTML_DEPTH)
  } catch (error) {
    if (error instanceof EmailHtmlTooDeepError) return null
    throw error
  }
}

/** A step, made ready for one body: what it returns is what is timed. */
type Step = (html: string) => () => unknown

const onBody =
  (run: (html: string) => unknown): Step =>
  (html) =>
  () =>
    run(html)

/**
 * A step on the sanitized HTML, which is made before the step is timed. It
 * has nothing to do for a body nested too deeply.
 */
const onSanitized =
  (run: (safeHtml: string) => unknown): Step =>
  (html) => {
    const safeHtml = sanitized(html)
    return () => (safeHtml === null ? undefined : run(safeHtml))
  }

const STEPS: Record<string, Step> = {
  storableText: onBody(storableText),
  withoutUnreadHtml: onBody(withoutUnreadHtml),
  removeQuotedHistory: onBody(removeQuotedHistory),
  sanitizeEmailHtml: onBody(sanitized),
  'emailHtmlToDoc(sanitized)': onSanitized(emailHtmlToDoc),
  'measureJson(emailHtmlToDoc(sanitized))': onSanitized((safeHtml) =>
    measureJson(emailHtmlToDoc(safeHtml), Number.MAX_SAFE_INTEGER)
  ),
  'generateContentHTML(emailHtmlToDoc(sanitized))': onSanitized((safeHtml) =>
    generateContentHTML(emailHtmlToDoc(safeHtml))
  ),
  'emailHtmlAsText(sanitized)': onSanitized(emailHtmlAsText),
  // The whole conversion, as the server calls it.
  emailHtmlToContent: onBody(emailHtmlToContent),
  // The steps again on the raw body, which holds more than the sanitizer lets through.
  emailHtmlToDoc: onBody(emailHtmlToDoc),
  emailHtmlAsText: onBody(emailHtmlAsText),
  'plainBlocksAsDoc(emailHtmlAsBlocks)': onBody((html) =>
    plainBlocksAsDoc(emailHtmlAsBlocks(html))
  ),
  'textAsPlainDoc(emailHtmlAsText)': onBody((html) => textAsPlainDoc(emailHtmlAsText(html))),
  'measureJson(emailHtmlToDoc)': onBody((html) =>
    measureJson(emailHtmlToDoc(html), Number.MAX_SAFE_INTEGER)
  ),
  // What is stored is shown too: the addresses in preformatted text are linked then.
  'generateContentHTML(emailHtmlToDoc)': onBody((html) =>
    generateContentHTML(emailHtmlToDoc(html))
  ),
}

/** How many times a step is run at each size, and how many more when it looks too slow. */
const TRIES = 3
const MORE_TRIES = 6
/** A step that grew by more than this share of what is allowed is timed again before it is judged. */
const LOOK_AGAIN = 0.75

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

const untimed = (): Timing => ({ cpu: Number.POSITIVE_INFINITY, clock: Number.POSITIVE_INFINITY })

/**
 * How many times longer the large size took, by the measure that grew the
 * less, with times too short to compare counted as the floor.
 */
function growth(small: Timing, large: Timing): number {
  return Math.min(
    large.cpu / Math.max(small.cpu, FLOOR_MS),
    large.clock / Math.max(small.clock, FLOOR_MS)
  )
}

// Only the bodies whose name holds the argument, when one is given.
const only = process.argv[2]
const bodies = Object.entries(BODIES).filter(([name]) => !only || name.includes(only))
if (bodies.length === 0) {
  process.stderr.write(`email html growth check: no body is named "${only}"\n`)
  process.exit(1)
}

let failures = 0
let slowest = { ms: 0, at: '' }
// The steps that grew the most, steepest first.
const steepest: Array<{ ratio: number; at: string }> = []
for (const [bodyName, body] of bodies) {
  const small = body(SMALL)
  const large = body(LARGE)
  for (const [stepName, step] of Object.entries(STEPS)) {
    const runSmall = step(small)
    const runLarge = step(large)
    const smallTime = untimed()
    const largeTime = untimed()
    time(runSmall, TRIES, smallTime)
    time(runLarge, TRIES, largeTime)
    if (growth(smallTime, largeTime) > MAX_RATIO * LOOK_AGAIN) {
      // One slow try in three is a collection or a busy machine more often than
      // it is the step. The least time over more tries is the step's own.
      time(runSmall, MORE_TRIES, smallTime)
      time(runLarge, MORE_TRIES, largeTime)
    }
    const at = `${stepName} on ${bodyName}`
    if (largeTime.clock > slowest.ms) slowest = { ms: largeTime.clock, at }
    const ratio = growth(smallTime, largeTime)
    steepest.push({ ratio, at })
    steepest.sort((a, b) => b.ratio - a.ratio).splice(3)
    if (ratio > MAX_RATIO) {
      failures++
      process.stderr.write(
        `not linear: ${at}: ${smallTime.clock.toFixed(0)} ms at ${SMALL}, ` +
          `${largeTime.clock.toFixed(0)} ms at ${LARGE} ` +
          `(CPU time ${smallTime.cpu.toFixed(0)} ms and ${largeTime.cpu.toFixed(0)} ms)\n`
      )
    }
  }
}

if (failures > 0) {
  process.stderr.write(`email html growth check: ${failures} step(s) grew faster than the input\n`)
  process.exit(1)
}
process.stdout.write(
  `email html growth check: ok (${bodies.length} bodies, ${Object.keys(STEPS).length} steps)\n` +
    `  slowest: ${slowest.ms.toFixed(0)} ms at ${LARGE} characters (${slowest.at})\n` +
    steepest
      .map(({ ratio, at }) => `  grew ${ratio.toFixed(1)} times, of ${MAX_RATIO} allowed: ${at}\n`)
      .join('')
)
