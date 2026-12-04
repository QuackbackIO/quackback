/**
 * A search question's terms: the words a keyword search looks for, and how
 * each is matched. Pure, so any search (the assistant's knowledge search,
 * help center search) can share it.
 *
 * Most languages separate words with spaces or punctuation, and a word is
 * matched by Postgres full text (`kind: 'word'`). Chinese, Japanese and Thai
 * (and Lao, Khmer and Burmese) run words together, so a stretch of text in
 * those scripts is split into words with `Intl.Segmenter`, and each such
 * word is matched as a substring of the text (`kind: 'substring'`): the
 * `'simple'` full-text parser reads a whole run of these scripts as one
 * token, so a word inside it is never a full-text match.
 */

/** The most terms of a question searched. */
export const KEYWORD_MAX_TERMS = 12

/** How a term is matched: Postgres full text, or a substring of the text. */
export type KeywordTermKind = 'word' | 'substring'

export interface KeywordTerm {
  /** Lowercased, NFC, only letters, combining marks and digits. */
  text: string
  kind: KeywordTermKind
}

/** Scripts written without spaces between words. */
const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/** Only Hiragana: a short run of it is a particle or an inflection. */
const ONLY_HIRAGANA = /^\p{Script=Hiragana}+$/u

/**
 * Words too common to tell rows apart, in a few widely used languages. The
 * `'simple'` configuration has no stopwords of its own. A question made only
 * of these words still searches on them. A word that is also a common
 * English word ("comment", "die", "pour", "van", "mit") is left out.
 */
const STOPWORDS = new Set(
  [
    // English
    'about after all also and any are because been but can cannot could did does doing don for from get had has have her here his how into its just like more most not now off one only other our out over please should some such than that the their them then there these they this those too very was way were what when where which while who why will with would you your',
    // German
    'aber auch auf aus bei das dass dem der ein eine einen einer für ich ist kann nicht oder sich sie sind und von wie wir zum zur',
    // French
    'avec ces dans des est les leur mais nous pas peut que qui sur une vous',
    // Spanish and Portuguese
    'como esta este las los mas muy não para pero por qué sus uma una uno',
    // Italian and Dutch
    'che della gli het non een voor zijn',
  ]
    .join(' ')
    .split(' ')
)

/**
 * Function words of the unspaced scripts, as `Intl.Segmenter` splits them
 * out. Never searched, even when a question has nothing else: as substrings
 * they would match nearly every row. One-character words are already dropped
 * by `meaningful`, and short all-Hiragana words by `ONLY_HIRAGANA`.
 */
const UNSPACED_STOPWORDS = new Set(
  [
    // Chinese
    '什么 怎么 怎样 如何 为什么 哪里 哪个 多少 我的 你的 我们 你们 他们 这个 那个 这些 那些 可以 能否 因为 所以 但是 如果 还是 或者 以及 已经 没有 一个 请问',
    // Japanese
    'ください ません でしょう について どうして どうやって',
    // Thai
    'ของ การ และ ที่ ใน ได้ เป็น มี ให้ ไม่ อย่างไร ยังไง ไหม คือ จะ กับ แล้ว นี้ ว่า หรือ ความ ต้อง',
  ]
    .join(' ')
    .split(' ')
)

/** A word worth searching on: three or more characters, or two outside ASCII (CJK, Korean). */
function meaningful(word: string): boolean {
  const length = [...word].length
  const ascii = [...word].every((ch) => ch.charCodeAt(0) < 128)
  return length >= 3 || (!ascii && length >= 2)
}

/** An unspaced-script word worth searching on as a substring. */
function meaningfulSubstring(word: string): boolean {
  if (!meaningful(word) || UNSPACED_STOPWORDS.has(word)) return false
  return !(ONLY_HIRAGANA.test(word) && [...word].length <= 2)
}

/**
 * The question's words, in question order, each with its kind: split on
 * anything that is not a letter, combining mark or digit (so Hindi words
 * stay whole), and a piece in an unspaced script split further by
 * `Intl.Segmenter`.
 */
function questionWords(query: string): KeywordTerm[] {
  const pieces = query
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((w) => w.length > 0)
  if (!pieces.some((piece) => UNSPACED_SCRIPT.test(piece))) {
    return pieces.map((text) => ({ text, kind: 'word' }))
  }
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
  return pieces.flatMap((piece): KeywordTerm[] => {
    if (!UNSPACED_SCRIPT.test(piece)) return [{ text: piece, kind: 'word' }]
    return [...segmenter.segment(piece)]
      .filter((s) => s.isWordLike)
      .map((s) => ({
        text: s.segment,
        kind: UNSPACED_SCRIPT.test(s.segment) ? 'substring' : 'word',
      }))
  })
}

/** The `KEYWORD_MAX_TERMS` longest terms, the first among equals, kept in question order. */
function longest(terms: KeywordTerm[]): KeywordTerm[] {
  const chosen = new Set(
    terms
      .map((term, index) => ({ index, length: [...term.text].length }))
      .sort((a, b) => b.length - a.length || a.index - b.index)
      .slice(0, KEYWORD_MAX_TERMS)
      .map((t) => t.index)
  )
  return terms.filter((_, index) => chosen.has(index))
}

/**
 * The terms to search on: deduplicated, with short and common words dropped.
 * When only common words are left, the question's full-text words are
 * searched after all; its unspaced-script function words never are. At most
 * `KEYWORD_MAX_TERMS`: the first ones, or for a question with unspaced
 * script (whose words are many and short) the longest ones.
 */
export function keywordSearchTerms(query: string): KeywordTerm[] {
  const seen = new Set<string>()
  const words = questionWords(query).filter((term) => {
    if (seen.has(term.text)) return false
    seen.add(term.text)
    return true
  })
  const kept = words.filter((term) =>
    term.kind === 'substring'
      ? meaningfulSubstring(term.text)
      : meaningful(term.text) && !STOPWORDS.has(term.text)
  )
  if (kept.length === 0) {
    return words.filter((term) => term.kind === 'word').slice(0, KEYWORD_MAX_TERMS)
  }
  return kept.some((term) => term.kind === 'substring')
    ? longest(kept)
    : kept.slice(0, KEYWORD_MAX_TERMS)
}
