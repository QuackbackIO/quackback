/**
 * A feedback post's language, named on this server without a model call.
 * Only the post language jobs use it (`post-language.jobs.ts`), so only a
 * process that runs those jobs ever loads the detector; a request never does.
 *
 * The detector (eld, its smallest database) is loaded on first use. It reads
 * prose only: code blocks, inline code and lines that look like logs, stack
 * traces or data are dropped first, since a bug report in German with an
 * English stack trace is still German.
 *
 * The body and the title are judged apart, and a language is named only when
 * they agree. The title is the author's own words, and often the only ones: a
 * German title over a pasted English console error is a German post, even
 * though the body reads as English. So the body's prose must read clearly as
 * one language (enough of it, a reliable result, the best language clearly
 * ahead, no line long enough to judge alone reading as another language, no
 * passage in a second writing system), and the title must then be shown to
 * read as the same language. A title in another script never does, since the
 * detector names a script's languages apart. An English title must also be
 * made of English words, because pasted material is nearly always English.
 * A post with no title letters at all is named only from a long body of
 * plain prose with nothing pasted into it. Anything less is left to the
 * model, which reads the whole post: a wrong answer would hide a translation
 * for good, while a miss only costs one model call.
 *
 * Some answers are never trusted, because the detector cannot tell apart what
 * the product treats as different languages: Chinese (Simplified and
 * Traditional are translated between, and the detector names only "zh"),
 * Portuguese (Brazilian and European likewise, and it names only "pt"), and
 * Malay (it has no Indonesian, so Indonesian text comes back as Malay), and
 * Croatian and Serbian (it has no Bosnian and reads Serbian only in Cyrillic,
 * so Bosnian and Serbian written in Latin script come back as Croatian, and
 * Bosnian or Montenegrin in Cyrillic would come back as Serbian).
 * Languages the product does not offer are not named either.
 */
import { SUPPORTED_LOCALES, loadMessages } from '@/lib/shared/i18n'
import { primaryLanguageSubtag } from '@/lib/shared/content-language'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-language' })

/** Fewer letters of prose than this is too little to go on. */
export const MIN_DETECTION_LETTERS = 20
/** How far the best language must score above the next one. */
export const MIN_SCORE_RATIO = 1.1
/** How far the title's best language must score above its next one. */
export const MIN_TITLE_SCORE_RATIO = 1.05
/** A post with no title is named only from at least this many letters of prose. */
const MIN_UNTITLED_LETTERS = 80
/** A second writing system with this many letters, */
const MIN_OTHER_SCRIPT_LETTERS = 10
/** and this share of the first one's, makes a body mixed. */
const MAX_OTHER_SCRIPT_SHARE = 0.2
/** Only the start of a long post's prose is read; it says as much as the rest. */
const MAX_DETECTION_CHARS = 2_000

/** The detector's codes that the product writes differently. */
const PRODUCT_CODE: Readonly<Record<string, string>> = { no: 'nb', tl: 'fil' }
const NEVER_TRUSTED = new Set(['zh', 'pt', 'ms', 'hr', 'sr'])
const PRODUCT_LANGUAGES = new Set(
  SUPPORTED_LOCALES.map((locale) => primaryLanguageSubtag(locale) ?? locale)
)

type Detector = (typeof import('eld/extrasmall'))['eld']
type Loaded = { eld: Detector; englishWords: ReadonlySet<string> }
let detector: Promise<Loaded> | null = null

/** A word, with any apostrophes inside it ("don't"). */
const WORD = /\p{L}+(?:['’]\p{L}+)*/gu
const wordsIn = (text: string): string[] =>
  (text.match(WORD) ?? []).map((word) => word.replace('’', "'"))

/** Every word of the product's own English text, lower case. */
function wordsOf(messages: Record<string, string>): Set<string> {
  const words = new Set<string>()
  for (const message of Object.values(messages)) {
    for (const word of wordsIn(message)) words.add(word.toLowerCase())
  }
  return words
}

/**
 * English words of one to three letters. Short words are checked against
 * this list, not the product's text, whose short words include codes and
 * abbreviations ("en", "sk") that are words in other languages. "I" counts
 * only as a capital, since a lower case "i" is a word in many languages.
 */
const SHORT_ENGLISH_WORDS = new Set(
  (
    'a am an as at be by do go he if in is it me my no of oh ok on or so to up us we ' +
    'add ago all and any app are ask bad big bit box bug but buy can cut day did due end ' +
    'far few fix for get got had has her him his how its job key let log lot low map max ' +
    'may min mix new nor not now odd off old one our out own pay per pin put raw red row ' +
    'run saw say see set she six tab tag ten the too top try two use via was way web who ' +
    'why win yes yet you'
  ).split(' ')
)

/** The words of the product's English text, which an English title is checked against. */
export async function loadEnglishWords(): Promise<ReadonlySet<string>> {
  return wordsOf(await loadMessages('en'))
}

/**
 * Whether a word of a title counts as English: a short one from the fixed
 * list, a longer one that the product's own English text uses.
 */
export function isEnglishWord(word: string, englishWords: ReadonlySet<string>): boolean {
  if (word === 'I') return true
  const lower = word.toLowerCase()
  return word.length < 4 ? SHORT_ENGLISH_WORDS.has(lower) : englishWords.has(lower)
}

/**
 * The detector, loaded once per process. A load that fails is not kept, so
 * the next job tries again instead of every later one failing until restart.
 */
function loadDetector(): Promise<Loaded> {
  detector ??= Promise.all([import('eld/extrasmall'), loadEnglishWords()]).then(
    ([{ eld }, englishWords]) => {
      // Web addresses and email addresses say nothing about the language.
      eld.enableTextCleanup(true)
      log.info('language detector loaded')
      return { eld, englishWords }
    },
    (error: unknown) => {
      detector = null
      throw error
    }
  )
  return detector
}

/** A line that opens or closes a fenced code block. */
const FENCE = /^\s*(`{3,}|~{3,})/
/** A markdown link or image, kept as its text. */
const MARKDOWN_LINK = /!?\[([^\]\n]*)\]\([^)\n]*\)/g
/**
 * Lines that are output, not prose: stack frames, error and exception lines,
 * log lines with a level or a timestamp, request lines, and lines of data or
 * markup.
 */
const LOG_LINES = [
  /^\s*at\s/,
  /^\s*File "[^"]*", line \d/,
  /^\s*Traceback\b/,
  /\w(Error|Exception)\b/,
  /\b(Error|Exception):/,
  /\bnpm (ERR|WARN)!/,
  /^\s*\[?(ERROR|ERR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL|PANIC|DETAIL|HINT|CONTEXT|STATEMENT)\b/,
  /\d{4}-\d\d-\d\d[T ]\d\d:\d\d/,
  /\b\d\d:\d\d:\d\d\b/,
  /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S*\//,
  /^\s*[{}[\]<]/,
  /^\s*"[^"]*"\s*:/,
]
/** Characters that are common in code and data and rare in prose. */
const CODE_CHARS = /[{}[\];=<>$|\\_]/g
/** Above this share of code characters, a line is code. */
const MAX_CODE_CHAR_SHARE = 0.03
/**
 * Runs of ASCII that are not prose in any language: anything with a slash
 * (paths, web addresses), a digit, an underscore, a dot or colon inside it
 * (`process.env`, `node:net`), camelCase, or two capitals in a row (error
 * codes, acronyms). Only ASCII is matched, so text written without spaces
 * (Japanese, Chinese, Thai) loses the code inside it and keeps the rest.
 */
const NON_PROSE_WORD =
  /[!-~]*[/\\][!-~]*|[!-~]*\d[!-~]*|[!-~]*_[!-~]*|[!-~]*[A-Za-z][.:][A-Za-z][!-~]*|[!-~]*[a-z][A-Z][!-~]*|[!-~]*[A-Z]{2}[!-~]*/g

/** A line of quoted text, often a pasted reply or message. */
const QUOTE_LINE = /^\s*>/

/** The prose of some text, and whether anything pasted (code, logs, quotes) was dropped from it. */
function readProse(raw: string): { prose: string; pasted: boolean } {
  const kept: string[] = []
  let inFence = false
  let pasted = false
  for (const line of raw.split('\n')) {
    if (FENCE.test(line)) {
      inFence = !inFence
      pasted = true
      continue
    }
    if (inFence) continue
    if (QUOTE_LINE.test(line) || /`[^`\n]*`/.test(line)) pasted = true
    const text = line.replace(/`[^`\n]*`/g, ' ').replace(MARKDOWN_LINK, '$1')
    const codeChars = text.match(CODE_CHARS)?.length ?? 0
    if (
      LOG_LINES.some((pattern) => pattern.test(text)) ||
      codeChars / Math.max(text.length, 1) > MAX_CODE_CHAR_SHARE
    ) {
      pasted = true
      continue
    }
    kept.push(text.replace(NON_PROSE_WORD, ' '))
  }
  return { prose: kept.join('\n'), pasted }
}

/**
 * The words of a post that say what language it is written in: its title and
 * the prose of its body, without code, logs or data.
 */
export function proseOf(post: { title: string; content: string }): string {
  return readProse(`${post.title}\n${post.content}`).prose
}

function letterCount(text: string): number {
  return text.match(/\p{L}/gu)?.length ?? 0
}

const SCRIPTS: ReadonlyArray<readonly [string, RegExp]> = [
  ['Latin', /\p{Script=Latin}/u],
  ['Cyrillic', /\p{Script=Cyrillic}/u],
  ['Greek', /\p{Script=Greek}/u],
  ['Arabic', /\p{Script=Arabic}/u],
  ['Hebrew', /\p{Script=Hebrew}/u],
  ['Hangul', /\p{Script=Hangul}/u],
  // Japanese mixes these three in one sentence.
  ['CJK', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
]

/**
 * Whether the text is written in two systems, each with enough letters to
 * carry a passage of its own: an Arabic sentence quoted in an English post.
 * A few letters of another one, such as a product name, do not count.
 * Letters shared by every system (the Japanese long vowel mark) count for none.
 */
function mixesScripts(text: string): boolean {
  const counts = new Map<string, number>()
  for (const letter of text.match(/[^\P{L}\p{Script=Common}\p{Script=Inherited}]/gu) ?? []) {
    const script = SCRIPTS.find(([, pattern]) => pattern.test(letter))?.[0] ?? 'Other'
    counts.set(script, (counts.get(script) ?? 0) + 1)
  }
  const [first = 0, second = 0] = [...counts.values()].sort((a, b) => b - a)
  return second >= MIN_OTHER_SCRIPT_LETTERS && second / first > MAX_OTHER_SCRIPT_SHARE
}

type Detection = ReturnType<Detector['detect']>

/** How far the best language scores above the next one; Infinity with no rival. */
function scoreRatio(result: Detection): number {
  const [best = 0, next = 0] = Object.values(result.getScores()).sort((a, b) => b - a)
  return next > 0 ? best / next : Number.POSITIVE_INFINITY
}

/**
 * Whether the title reads as the body's language. It is the author's own
 * words, and often the only ones: a short German title over a pasted English
 * console error is a German post. So the title must be shown to agree, and
 * anything less (another language, an unsure answer, another script, a title
 * that is all code) leaves the post to the model.
 */
function titleAgrees({ eld, englishWords }: Loaded, rawTitle: string, language: string): boolean {
  const title = readProse(rawTitle).prose
  const result = eld.detect(title)
  if (result.language !== language || !result.isReliable()) return false
  if (scoreRatio(result) < MIN_TITLE_SCORE_RATIO) return false
  // A few short words are easily scored as English: "Export nefunguje",
  // "Problem z exportem" or "Export na Status" can be. Pasted material is
  // nearly always English, so an English title must also be made of English
  // words: short ones from a fixed list, longer ones that the product's own
  // English text uses.
  if (language !== 'en') return true
  return wordsIn(title).every((word) => isEnglishWord(word, englishWords))
}

/**
 * The language a post is written in, as a bare product language code ("en",
 * "de", "nb"), or null when the detector is not sure enough.
 *
 * The body's prose and the title are judged apart, and a language is named
 * only when they agree. A post with no title letters at all is named only
 * from a long body of plain prose, with nothing pasted into it.
 */
export async function detectPostLanguage(post: {
  title: string
  content: string
}): Promise<string | null> {
  const body = readProse(post.content)
  const text = body.prose.slice(0, MAX_DETECTION_CHARS)
  if (letterCount(text) < MIN_DETECTION_LETTERS || mixesScripts(text)) return null
  const titleLetters = letterCount(post.title)
  if (titleLetters === 0 && (body.pasted || letterCount(text) < MIN_UNTITLED_LETTERS)) return null
  const detector = await loadDetector()
  const { eld } = detector
  const result = eld.detect(text)
  if (!result.language || !result.isReliable()) return null
  if (scoreRatio(result) < MIN_SCORE_RATIO) return null
  if (NEVER_TRUSTED.has(result.language)) return null
  // A line long enough to judge on its own that reads as another language
  // (an English error message quoted in a German report) makes the post
  // mixed: the model decides.
  for (const line of text.split('\n')) {
    if (letterCount(line) < MIN_DETECTION_LETTERS) continue
    const own = eld.detect(line)
    if (own.language && own.language !== result.language) return null
  }
  if (titleLetters > 0 && !titleAgrees(detector, post.title, result.language)) return null
  const code = PRODUCT_CODE[result.language] ?? result.language
  return PRODUCT_LANGUAGES.has(code) ? code : null
}
