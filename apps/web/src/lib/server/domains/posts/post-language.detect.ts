/**
 * A feedback post's language, named on this server without a model call.
 * Only the post language jobs use it (`post-language.jobs.ts`), so only a
 * process that runs those jobs ever loads the detector; a request never does.
 *
 * The detector (eld, its smallest database) is loaded on first use. It reads
 * the post's prose only: code blocks, inline code and lines that look like
 * logs, stack traces or data are dropped first, since a bug report in German
 * with an English stack trace is still German. It names a language only when
 * the answer is clear: enough prose is left, the detector calls its result
 * reliable, the best language scores clearly above the next one, and no
 * line long enough to judge alone reads as another language.
 * Anything less is left to the model, which reads the whole post.
 *
 * Some answers are never trusted, because the detector cannot tell apart what
 * the product treats as different languages: Chinese (Simplified and
 * Traditional are translated between, and the detector names only "zh"),
 * Portuguese (Brazilian and European likewise, and it names only "pt"), and
 * Malay (it has no Indonesian, so Indonesian text comes back as Malay).
 * Languages the product does not offer are not named either.
 */
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { primaryLanguageSubtag } from '@/lib/shared/content-language'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'post-language' })

/** Fewer letters of prose than this is too little to go on. */
export const MIN_DETECTION_LETTERS = 20
/** How far the best language must score above the next one. */
export const MIN_SCORE_RATIO = 1.1
/** Only the start of a long post's prose is read; it says as much as the rest. */
const MAX_DETECTION_CHARS = 2_000

/** The detector's codes that the product writes differently. */
const PRODUCT_CODE: Readonly<Record<string, string>> = { no: 'nb', tl: 'fil' }
const NEVER_TRUSTED = new Set(['zh', 'pt', 'ms'])
const PRODUCT_LANGUAGES = new Set(
  SUPPORTED_LOCALES.map((locale) => primaryLanguageSubtag(locale) ?? locale)
)

type Detector = (typeof import('eld/extrasmall'))['eld']
let detector: Promise<Detector> | null = null

function loadDetector(): Promise<Detector> {
  detector ??= import('eld/extrasmall').then(({ eld }) => {
    // Web addresses and email addresses say nothing about the language.
    eld.enableTextCleanup(true)
    log.info('language detector loaded')
    return eld
  })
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

/**
 * The words of a post that say what language it is written in: its title and
 * the prose of its body, without code, logs or data.
 */
export function proseOf(post: { title: string; content: string }): string {
  const kept: string[] = []
  let inFence = false
  for (const line of `${post.title}\n${post.content}`.split('\n')) {
    if (FENCE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const text = line.replace(/`[^`\n]*`/g, ' ').replace(MARKDOWN_LINK, '$1')
    if (LOG_LINES.some((pattern) => pattern.test(text))) continue
    const codeChars = text.match(CODE_CHARS)?.length ?? 0
    if (codeChars / Math.max(text.length, 1) > MAX_CODE_CHAR_SHARE) continue
    kept.push(text.replace(NON_PROSE_WORD, ' '))
  }
  return kept.join('\n')
}

function letterCount(text: string): number {
  return text.match(/\p{L}/gu)?.length ?? 0
}

/**
 * The language a post is written in, as a bare product language code ("en",
 * "de", "nb"), or null when the detector is not sure enough.
 */
export async function detectPostLanguage(post: {
  title: string
  content: string
}): Promise<string | null> {
  const text = proseOf(post).slice(0, MAX_DETECTION_CHARS)
  if (letterCount(text) < MIN_DETECTION_LETTERS) return null
  const eld = await loadDetector()
  const result = eld.detect(text)
  if (!result.language || !result.isReliable()) return null
  const [best = 0, next = 0] = Object.values(result.getScores()).sort((a, b) => b - a)
  if (next > 0 && best / next < MIN_SCORE_RATIO) return null
  if (NEVER_TRUSTED.has(result.language)) return null
  // A line long enough to judge on its own that reads as another language
  // (an English error message quoted in a German report) makes the post
  // mixed: the model decides.
  for (const line of text.split('\n')) {
    if (letterCount(line) < MIN_DETECTION_LETTERS) continue
    const own = eld.detect(line)
    if (own.language && own.isReliable() && own.language !== result.language) return null
  }
  const code = PRODUCT_CODE[result.language] ?? result.language
  return PRODUCT_LANGUAGES.has(code) ? code : null
}
