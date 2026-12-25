#!/usr/bin/env bun
/**
 * Check markdown parsing and serialization across input sizes on Bun.
 * bun run --cwd apps/web check:markdown-growth [--verbose] [--shapes <name>]
 */
import {
  WRITE_DEADLINE_MS,
  deadlineMs,
  markdownToTiptapJson,
  markdownToTiptapJsonBy,
  projectContentJsonToMarkdown,
} from '../src/lib/server/markdown-tiptap'
import { markdownAsPlainDoc } from '../src/lib/server/markdown-budget'
import { RUNTIME_CLOCK, type DeadlineClock } from '../src/lib/server/markdown-tokenizers'
import { MAX_MARKDOWN_LENGTH, MAX_PARSED_MARKDOWN_LENGTH } from '../src/lib/shared/markdown-length'

/** Default sizes include the parser boundary. */
const SIZES = (process.env.MARKDOWN_GROWTH_SIZES ?? '').split(',').filter(Boolean).map(Number)
/** Additional sizes for inline text. */
const TEXT_SIZES: number[] = []
/** Additional sizes for writer limits. */
const WRITER_SIZES: number[] = []
if (SIZES.length === 0) {
  for (let size = MAX_MARKDOWN_LENGTH / 4; size <= MAX_PARSED_MARKDOWN_LENGTH * 2; size *= 2) {
    SIZES.push(size)
  }
  TEXT_SIZES.push(40_000, 65_536)
  WRITER_SIZES.push(5_000, 10_000, 50_000, 65_536)
}
/** Enforce the deadline for writer cases up to this length. */
const DEADLINE_FAILS_TO = 65_536
const MAX_RATIO = 9
const FLOOR_MS = 250
const BOUND_MS = Number(process.env.MARKDOWN_GROWTH_BOUND_MS ?? 2_000)
const boundAt = (size: number): number => (size > MAX_MARKDOWN_LENGTH ? 2 * BOUND_MS : BOUND_MS)
const SHAPE_TIMEOUT_MS = Number(process.env.MARKDOWN_GROWTH_TIMEOUT_MS ?? 120_000)

type Shape = (size: number) => string

/** Repeat a unit to exactly the requested length. */
const tiled =
  (unit: string): Shape =>
  (size) =>
    unit.repeat(Math.floor(size / unit.length)) + unit.slice(0, size % unit.length)
/** Reserve room for a prefix. */
const under =
  (first: string, unit: string): Shape =>
  (size) =>
    first + tiled(unit)(size - first.length)
/** Keep whole units between the prefix and suffix. */
const between =
  (first: string, unit: string, last: string): Shape =>
  (size) => {
    const room = size - first.length - last.length
    return (
      first + 'a'.repeat(room % unit.length) + unit.repeat(Math.floor(room / unit.length)) + last
    )
  }
/** `shape`, with text on its last line to make up the size. */
const filled =
  (shape: Shape): Shape =>
  (size) => {
    const markdown = shape(size)
    return markdown + 'a'.repeat(size - markdown.length)
  }
/** Repeat fixed-length paragraphs. */
const paragraphs = (unit: string, length: number): Shape => tiled(`${tiled(unit)(length - 2)}\n\n`)

/** Generate deterministic base64url text. */
function base64url(length: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  let state = 1
  let out = ''
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    out += alphabet[state >>> 26]
  }
  return out
}
const LONG_KEY = 120_000

const NESTED_ITEM = `${'- '.repeat(90)}a\n`
const INDENT = ' '.repeat(182)

const tagsOverBlankLines =
  (first: string, tag: string, last: string): Shape =>
  (size) => {
    const tags = tag.repeat(Math.floor(size / 70 / tag.length))
    return first + tags + '\n'.repeat(size - first.length - tags.length - last.length) + last
  }

const SHAPES: Record<string, Shape> = {
  'text lines': tiled('b\n'),
  'word lines': tiled('Some words on a line of text.\n'),
  'quote body': under('> a\n', 'b\n'),
  'quoted lines': tiled('> a\n'),
  'separate quotes': tiled('> a\n\n'),
  'setext heading': between('', 'a\n', '===\n'),
  'bullet body': under('- a\n', 'b\n'),
  'ordered body': under('1. a\n', 'b\n'),
  'task body': under('- [ ] a\n', 'b\n'),
  'html body': under('<div>\n', 'b\n'),
  'fence body': under('```\n', 'b\n'),
  'indented lines': tiled('    a\n'),
  'table rows': under('a|b\n-|-\n', 'c|d\n'),
  'pipe rows': tiled('|a|b|\n'),
  'list heading': between('- a\n', 'b\n', '===\n'),
  'quote heading': between('> a\n', 'b\n', '---\n'),
  'list quote': under('- a\n', '  > b\n'),
  'list table': under('- a|b\n  -|-\n', '  c|d\n'),
  'list columns': under('- a\n', '  a\n  -|-\n  b\n'),
  'list blocks': between('- a\n', '  b\n', '  > q\n  ===\n'),
  'list headings': between('- a\n', '  b\n', '  # h\n  ===\n'),
  'list prose': between('- a\n', '  Some words on a line of text.\n', '  > q\n  ===\n'),
  'list text': between('- a\n', `  ${'b'.repeat(4_197)}\n`, '  > q\n  ===\n'),
  'html blocks': tagsOverBlankLines('', '<p>\n', 'tail text'),
  'closing blocks': tagsOverBlankLines('', '</div>\n', 'tail text'),
  'inline elements': tagsOverBlankLines('', '<a>\n', 'tail text'),
  'closing elements': tagsOverBlankLines('', '</a>\n', 'tail text'),
  'mixed html': tagsOverBlankLines('', 'a\n<p>\n', 'b'),
  'list html': tagsOverBlankLines('- a\n', '  <p>\n', '  c'),
  'column code': tiled('a\n-|-\n`|`\n'),
  'column text': tiled('a\n-|-\nb\n'),
  'compact tables': tiled('a|b\n-|-\n'),
  'separated tables': tiled('a|b\n-|-\n***\n'),
  'table code': tiled(`| a | b | c |\n|---|---|---|\n${'| one | `x|y` | three |\n'.repeat(40)}\n`),
  'table content': (n) => {
    const rows = '\nx'.repeat(Math.floor(n / 4))
    return `|a|b\n|-|-\n|${'y'.repeat(n - 11 - rows.length)}${rows}`
  },
  'blank lines': tiled('\n'),
  paragraphs: tiled('a\n\n'),
  'list spacing': (n) =>
    `${NESTED_ITEM}${'\n'.repeat(n - NESTED_ITEM.length - INDENT.length - 1)}${INDENT}b`,
  'compact spacing': tiled(`${NESTED_ITEM}${'\n'.repeat(3)}${INDENT}b\n`),
  'loose spacing': tiled(`${NESTED_ITEM}${'\n'.repeat(60)}${INDENT}b\n`),
  'list indentation': tiled(`${NESTED_ITEM}${`${INDENT}\n`.repeat(8)}${INDENT}b\n`),
  'task spacing': tiled(`- [ ] a\n${'\n'.repeat(40)}  x\n\n`),
  'item spacing': tiled(`- a\n${'\n'.repeat(60)}  b\n\n`),
  'list items': tiled('- a\n'),
  'loose items': tiled('- a\n\n'),
  'nested items': filled((n) =>
    Array.from({ length: Math.floor(Math.sqrt(n)) - 3 }, (_, i) => `${' '.repeat(i * 2)}- a`).join(
      '\n'
    )
  ),
  'nested quotes': tiled(`${'> '.repeat(90)}a\n\n`),
  'quote levels': tiled(`${'> '.repeat(90)}a\n`),
  'nested quote body': under(`${'> '.repeat(90)}a\n`, 'b\n'),
  'nested list body': under(NESTED_ITEM, 'b\n'),
  'quote text': under(`${'> '.repeat(8)}a\n`, 'b\n'),
  'nested spacing': (n) => `${'- '.repeat(16)}a\n${'\n'.repeat(n - 69)}${' '.repeat(34)}b`,
  'quote replies': tiled('> a\nb\n'),
  'questions and answers': tiled('> How do I do the thing?\nYou do it like this.\n'),
  'paired quotes': tiled('> a\n> b\nc\nd\n'),
  'list replies': under('- a\n', '  > a\n  b\n'),
  'quoted items': tiled('- > a\n  b\n'),
  'nested replies': tiled('> > a\nb\n'),
  'quote transitions': tiled('> > a\n> b\n'),
  'compact quotes': tiled('>>a\n>b\n'),
  'quote depth': tiled('>>>a\n>>b\n>c\n'),
  'quote groups': tiled(`${'>>a\n>b\n'.repeat(200)}\n`),
  'quoted bullets': tiled('> - a\nb\n'),
  'quoted letters': tiled('> a. a\nb\n'),
  'separate quoted letters': tiled('> a. a\nb\n\n'),
  'quoted letter list': between('', '> a. a\n', 'b'),
  'empty bullets': tiled('> -\nb\n'),
  'mixed blocks': tiled('- a\n> b\n'),
  'mixed lists': tiled('1. a\n- b\n'),
  headings: tiled('# a\n'),
  rules: tiled('---\n'),
  'fenced code': tiled('```\na\n```\n'),
  'html lines': tiled('<div>\n\n'),
  references: tiled('[a]: b\n'),
  'release notes': tiled(
    [
      '# Release notes\n\n',
      'Some *emphasis*, some **strong** text, a snake_case_name and ~~struck~~ words.\n\n',
      'a [link](https://e.co), `code`, a \\* and *more* words.\n\n',
      '- one\n- two\n  - three\n\n1. first\n2. second\n\n',
      '> A quote\n> on two lines\n\n',
      '```ts\nconst a = 1\n```\n\n',
      '| a | b |\n|---|---|\n| `x|y` | *z* |\n\n',
    ].join('')
  ),
  'nested checklist': tiled(
    '- [ ] Launch\n  - [ ] Website\n    - [x] Copy\n\n      Signed off by marketing on Monday.\n'
  ),
  'review checklist': tiled(
    [
      '- [ ] Review the onboarding copy for the new plan\n\n',
      '  Check the wording against the pricing page first.\n\n',
      '  Then ask the design team for a second look.\n\n',
    ].join('')
  ),
  'task notes': tiled('- [ ] Fix login bug\n\n  Needs a repro first.\n\n'),
  'key and prose': (n) => {
    const head = `# Keys\n\n${base64url(Math.min(LONG_KEY, Math.floor((n * 3) / 5)))}\n\n`
    return (
      head +
      tiled('Some *emphasis*, a snake_case_name and a [link](https://e.co).\n\n')(n - head.length)
    )
  },
}

/** These cases must parse as markdown within the writer limit. */
const MUST_PARSE: ReadonlySet<string> = new Set([
  'release notes',
  'nested checklist',
  'review checklist',
  'task notes',
  'key and prose',
])

/** Also check these cases at TEXT_SIZES. */
const TEXT_SHAPES: Record<string, Shape> = {
  'emphasis text': tiled('*a '),
  'underscore text': tiled('_a '),
  'strikethrough text': tiled('~~a '),
  'link text': tiled('[a]('),
  brackets: tiled('['),
  'underline text': tiled('<u>a '),
  'underline code': tiled('<u>`a` '),
  'inline tags': tiled('<b>'),
  'code marks': tiled('`a '),
  'angle brackets': tiled('<a '),
  'address word': (n) => `${tiled('a.b-c+d')(n - 1)}@`,
  'address symbols': (n) => `${'_'.repeat(n - 1)}@`,
  'url punctuation': (n) => `http://a.b/${'.'.repeat(n - 11)}`,
  'inline addresses': tiled('https://e.example/a www.e.example a@e.example '),
  backslashes: tiled('\\'),
  'html breaks': tiled('A line of an address<br>'),
  'single line': (n) => 'a'.repeat(n),
  'single paragraph': tiled('word '),
  'link titles': tiled('[a](b ('),
  'empty links': tiled('[]( ('),
  'image titles': tiled('![]( ('),
  'prose links': tiled('See [the docs](https://e.co/a (and more words here '),
  'heading links': under('# ', '[a](b ('),
  'table links': between('|a|\n|-|\n|', '[a](b (', '|'),
  'quote links': under('> ', '[a](b ('),
  'paragraph links': paragraphs('[]( (', 8_000),
  'compact links': paragraphs('[]( (', 2_000),
  'title escapes': tiled('[a](b (\\ '),
  'escaped punctuation': tiled('[a](b (c\\) '),
  'link markers': between('', '[a](', ' ('),
  'emphasized links': tiled('[x](y) *[a](b)* '),
  'linked images': tiled('[![i](u)](v) '),
}
/** A line with nothing on it but `space`, and a blank line after it. */
const spaceLines = (space: string): Shape => between('a\n\n', `${space}\n\n`, 'a')

/** Also check these cases at WRITER_SIZES. */
const WRITER_SHAPES: Record<string, Shape> = {
  'nonbreaking space': spaceLines('\u00a0'),
  'grouped spaces': spaceLines('\u00a0\u00a0\u00a0'),
  'vertical tab': spaceLines('\u000b'),
  'form feed': spaceLines('\u000c'),
  'wide space': spaceLines('\u3000'),
  'byte order mark': spaceLines('\ufeff'),
  'line separator': spaceLines('\u2028'),
  'paragraph separator': spaceLines('\u2029'),
  'narrow space': spaceLines('\u202f'),
  'compact whitespace': between('a\n', '\u00a0\n', 'a'),
  'mixed whitespace': tiled(`${'\u00a0\n\n'.repeat(500)}word\n\n`),
  'bullet whitespace': between('- a\n\n', '  \u00a0\n\n', '  a'),
  'ordered whitespace': between('1. a\n\n', '   \u00a0\n\n', '   a'),
  'task whitespace': between('- [ ] a\n\n', '  \u00a0\n\n', '  a'),
  'quote whitespace': between('> a\n>\n', '> \u00a0\n>\n', '> a'),
  'nested whitespace': between('- > a\n  >\n', '  > \u00a0\n  >\n', '  > a'),
  'checklist whitespace': between('a\n\n', '\u00a0\n\n', '- [ ] a'),
  'processing instructions': under('a ', '<?'),
  'heading instructions': under('# ', '<?'),
  'table instructions': between('|a|\n|-|\n|', '<?', '|'),
  'quote instructions': under('> a ', '<?'),
  'list instructions': under('- a ', '<?'),
  'instruction lines': under('a\n', '<?\n'),
  'html comments': under('a ', '<!--'),
  'heading comments': under('# ', '<!--'),
  'prose comments': tiled('See <!-- note '),
  'html declarations': under('a ', '<!A '),
  'heading declarations': under('# ', '<!A '),
  'character data': under('a ', '<![CDATA['),
  'task paragraphs': under('- [ ] a\n', '\n\n  b\n'),
  'task lines': under('- [ ] a\n', '\n  b\n'),
  'task sections': tiled('- [ ] a\n\n  b\n\n  c\n'),
  'loose tasks': tiled('- [ ] a\n\n\n  b\n'),
  'nested tasks': under(
    Array.from({ length: 30 }, (_, depth) => `${' '.repeat(depth * 2)}- [ ] a\n`).join(''),
    `\n\n${' '.repeat(62)}b\n`
  ),
  'list tasks': under('- a\n  - [ ] a\n', '\n\n    b\n'),
  'quoted tasks': under('> - [ ] a\n', '>\n>   b\n'),
  'list paragraphs': under('- a\n', '\n\n  b\n'),
  'identifier text': tiled('a_'),
  'table identifiers': between('|a|\n|-|\n|', 'a_', '|'),
  'heading identifiers': under('# ', 'a_'),
  'identifier names': tiled('snake_case_name_'),
  'identifier lines': tiled(`${'a_'.repeat(500)}\n`),
}

/** A clock that notes when the deadline it is telling the time for is found passed. */
function watchedClock(ms: number): { clock: DeadlineClock; stopped: () => boolean } {
  const cpu = RUNTIME_CLOCK.cpu
  if (!cpu) throw new Error('this runtime has no processor clock')
  let started: number | null = null
  let stopped = false
  return {
    clock: {
      now: RUNTIME_CLOCK.now,
      // Read once at the start, and then only when the time is up.
      cpu: () => {
        const at = cpu()
        if (started === null) started = at
        else if (at - started > ms) stopped = true
        return at
      },
    },
    stopped: () => stopped,
  }
}

/** How many times a step is tried, at most. */
const TRIES = 3

/** Record the best result and whether every attempt reached the deadline. */
function timeStep(
  run: (clock: DeadlineClock) => unknown,
  deadline: number,
  bound: number
): { ms: number; stopped: boolean } {
  const cpu = RUNTIME_CLOCK.cpu
  if (!cpu) throw new Error('this runtime has no processor clock')
  let best = Number.POSITIVE_INFINITY
  let stopped = true
  let spent = 0
  for (let tries = 0; tries < TRIES; tries++) {
    // A clock for each try: it notes the time the first time it is read.
    const watched = watchedClock(deadline)
    const started = cpu()
    run(watched.clock)
    const used = cpu() - started
    best = Math.min(best, used)
    stopped &&= watched.stopped()
    spent += used
    const settled = best > 100 && best <= bound / 2 && !stopped
    if (settled || spent > 4 * bound) break
  }
  return { ms: best, stopped }
}

interface Timing {
  size: number
  parse: number
  write: number
  /** The steps that were stopped at their deadline. */
  stopped: Array<'parse' | 'write'>
  /** The markdown was kept as plain text: stopped at a limit or at its deadline. */
  plain: boolean
}

/** Time one shape at every size. Run in a process of its own. */
function timeShape(name: string): Timing[] {
  const shape = SHAPES[name] ?? TEXT_SHAPES[name] ?? WRITER_SHAPES[name]
  if (!shape) throw new Error(`no such shape: ${name}`)
  const more = TEXT_SHAPES[name] ? TEXT_SIZES : WRITER_SHAPES[name] ? WRITER_SIZES : []
  const sizes = [...new Set([...more, ...SIZES])].sort((a, b) => a - b)
  return sizes.map((size) => {
    const markdown = shape(size)
    if (markdown.length !== size) throw new Error(`${name} is ${markdown.length} long at ${size}`)
    const stopped: Timing['stopped'] = []
    const bound = boundAt(size)
    const parse = timeStep(
      (clock) => markdownToTiptapJsonBy(markdown, clock),
      deadlineMs(size),
      bound
    )
    if (parse.stopped) stopped.push('parse')
    // Retry required cases to distinguish a deadline from a consistent fallback.
    const asPlain = JSON.stringify(markdownAsPlainDoc(markdown))
    const tries = MUST_PARSE.has(name) && size <= MAX_MARKDOWN_LENGTH ? TRIES : 1
    let doc = markdownToTiptapJson(markdown)
    let plain = JSON.stringify(doc) === asPlain
    for (let tried = 1; plain && tried < tries; tried++) {
      doc = markdownToTiptapJson(markdown)
      plain = JSON.stringify(doc) === asPlain
    }
    const write = timeStep(
      (clock) => projectContentJsonToMarkdown(doc, '', '', clock),
      WRITE_DEADLINE_MS,
      bound
    )
    if (write.stopped) stopped.push('write')
    return { size: markdown.length, parse: parse.ms, write: write.ms, stopped, plain }
  })
}

const only = process.argv.indexOf('--shape')
if (only !== -1) {
  process.stdout.write(`\n${JSON.stringify(timeShape(process.argv[only + 1] ?? ''))}\n`)
  process.exit(0)
}

const verbose = process.argv.includes('--verbose')
let failures = 0
let slowest = 0
let slowestAt = ''
/** The steps stopped at their deadline at a length where that does not fail the check. */
const stoppedAtDeadline: string[] = []
const fail = (message: string) => {
  failures++
  process.stderr.write(`${message}\n`)
}
/** Time `name` in a process of its own. */
async function inItsOwnProcess(name: string): Promise<Timing[] | string> {
  const child = Bun.spawn([process.execPath, import.meta.path, '--shape', name], {
    timeout: SHAPE_TIMEOUT_MS,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  // The last line: a step stopped at its deadline is logged on the lines before it.
  if (exitCode === 0) return JSON.parse(out.trimEnd().split('\n').at(-1) ?? '') as Timing[]
  return child.signalCode
    ? `still running after ${SHAPE_TIMEOUT_MS} ms`
    : `exit ${exitCode} ${err.trim().slice(0, 500)}`
}

function judge(name: string, timings: Timing[] | string): void {
  if (typeof timings === 'string') {
    fail(`not bounded: ${name}: ${timings}`)
    return
  }
  if (verbose) {
    process.stdout.write(
      `${name}: ${timings
        .map(
          (t) =>
            `${t.size}: ${t.parse.toFixed(0)}${t.stopped.includes('parse') ? '!' : t.plain ? 'p' : ''}` +
            `+${t.write.toFixed(0)}${t.stopped.includes('write') ? '!' : ''}`
        )
        .join(', ')}\n`
    )
  }
  for (const timing of timings) {
    if (MUST_PARSE.has(name) && timing.plain && timing.size <= MAX_MARKDOWN_LENGTH) {
      fail(`kept as plain text: ${name} at ${timing.size} characters`)
    }
  }
  for (const step of ['parse', 'write'] as const) {
    timings.forEach((timing) => {
      const ms = timing[step]
      if (timing.stopped.includes(step)) {
        const at = `${step} of ${name} at ${timing.size} characters`
        if (WRITER_SHAPES[name] && timing.size <= DEADLINE_FAILS_TO) {
          fail(`stopped at its deadline: ${at}`)
        } else stoppedAtDeadline.push(at)
      }
      if (ms > slowest) {
        slowest = ms
        slowestAt = `${step} of ${name} at ${timing.size} characters`
      }
      const bound = boundAt(timing.size)
      if (ms > bound) {
        fail(`over ${bound} ms: ${step} of ${name}: ${ms.toFixed(0)} ms at ${timing.size}`)
      }
      // Against the size four times smaller, where the shape was built at it.
      const smaller = timings.find((other) => other.size * 4 === timing.size)
      if (smaller && ms > Math.max(smaller[step], FLOOR_MS) * MAX_RATIO) {
        fail(
          `not linear: ${step} of ${name}: ${smaller[step].toFixed(0)} ms at ${smaller.size}, ` +
            `${ms.toFixed(0)} ms at ${timing.size}`
        )
      }
    })
  }
}

const group = process.argv.indexOf('--shapes')
const named = group === -1 ? null : (process.argv[group + 1] ?? '')
const names = [
  ...Object.keys(SHAPES),
  ...Object.keys(TEXT_SHAPES),
  ...Object.keys(WRITER_SHAPES),
].filter((name) => named === null || name.includes(named))
const waiting = [...names]
await Promise.all(
  Array.from({ length: Math.min(2, navigator.hardwareConcurrency) }, async () => {
    for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
      judge(name, await inItsOwnProcess(name))
    }
  })
)

for (const at of stoppedAtDeadline) process.stdout.write(`stopped at its deadline: ${at}\n`)
if (failures > 0) {
  process.stderr.write(`markdown growth check: ${failures} failure(s)\n`)
  process.exit(1)
}
process.stdout.write(
  `markdown growth check: ok (${names.length} shapes, ${SIZES.length} sizes up to ` +
    `${SIZES.at(-1)} characters, slowest ${slowest.toFixed(0)} ms: ${slowestAt}, ` +
    `${stoppedAtDeadline.length} stopped at a deadline)\n`
)
