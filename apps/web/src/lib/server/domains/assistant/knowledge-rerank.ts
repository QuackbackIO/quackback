import { keywordSearchTerms } from '@/lib/shared/keyword-terms'
import type { RetrievedItem } from './retrieval-sources'

// A prior, not a veto. A precise feedback match can outrank a tangential
// article. Only apply the prior when the query matches the returned text.
const authority: Record<RetrievedItem['sourceType'], number> = {
  article: 1,
  snippet: 1,
  document: 0.9,
  changelog: 0.8,
  webpage: 0.7,
  ticket: 0.5,
  summary: 0.4,
  post: 0,
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

function coverage(text: string, terms: ReturnType<typeof keywordSearchTerms>) {
  if (!terms.length) return 0
  const words = new Set(text.match(/[\p{L}\p{M}\p{N}]+/gu))
  return (
    terms.filter((t) => (t.kind === 'substring' ? text.includes(t.text) : words.has(t.text)))
      .length / terms.length
  )
}

// Compare only near-identical, query-relevant statements from curated
// sources. Never let a visitor post veto official guidance. Keep plan names,
// conditions, currency and units in the key. Different numbers or explicit
// negation in otherwise identical sentences require clarification.
function conflictingClaims(items: RetrievedItem[], terms: ReturnType<typeof keywordSearchTerms>) {
  const claims = new Map<string, { id: string; sentence: string }>()
  for (const item of items) {
    if (!['article', 'snippet', 'document'].includes(item.sourceType)) continue
    for (const line of item.excerpt.split(/\n|(?<=[.!?])\s+/u)) {
      const sentence = normalize(line).replace(/[.!?]+$/, '')
      if (sentence.length < 16 || coverage(sentence, terms) < 0.5) continue
      const key = sentence
        .replace(
          /\b\d+(?:[.,]\d+)?(?=\s*(?:%|(?:days?|hours?|weeks?|months?|years?|minutes?|users?|seats?|gb|mb)\b))/g,
          '#'
        )
        .replace(/\bnot /g, '')
        .replace(/\bcannot\b/g, 'can')
      const prior = claims.get(key)
      if (prior && prior.id !== item.id && prior.sentence !== sentence) return true
      claims.set(key, { id: item.id, sentence })
    }
  }
  return false
}

/** Rerank only already-authorized candidates. Scores from different
 * retrievers have different scales, so use their ranks for the semantic
 * signal. With no shared words retain the original rank interleaving. */
export function rerankKnowledge(
  query: string,
  perSource: RetrievedItem[][],
  topK: number,
  customerFacing: boolean
): RetrievedItem[] {
  if (topK <= 0) return []
  const terms = keywordSearchTerms(normalize(query))
  const candidates = perSource.flatMap((items) =>
    [...items]
      .sort((a, b) => b.score - a.score)
      .map((item, rank) => {
        const title = normalize(item.title)
        const body = normalize(item.excerpt)
        const match = coverage(title + ' ' + body, terms)
        const titleMatch = coverage(title, terms)
        const relevance =
          1 / (1 + rank) + match * (1 + 0.55 * authority[item.sourceType]) + 0.25 * titleMatch
        return { item, rank, match, relevance, body }
      })
  )
  const scored = candidates
    .filter((c) => c.item.score > 0)
    .sort((a, b) => b.relevance - a.relevance || a.rank - b.rank || b.item.score - a.item.score)
  const seen = new Set<string>()
  const results: RetrievedItem[] = []
  for (const { item, body, match } of scored) {
    // A single incidental keyword in feedback is insufficient evidence for
    // a customer answer. Keep strong semantic matches even with no shared words.
    if (
      customerFacing &&
      item.sourceType === 'post' &&
      terms.length >= 3 &&
      match < 0.5 &&
      item.score < 0.2
    )
      continue
    // Preserve punctuation and numbers. Even one changed amount can matter.
    const key = body.length >= 48 ? JSON.stringify([!!item.citation.internal, body]) : item.id
    if (seen.has(key)) continue
    seen.add(key)
    results.push(item)
  }
  // Reuse the existing empty-search clarification / handoff path. Teammates
  // can inspect both sources. Check before trimming, including when topK=1.
  if (customerFacing && conflictingClaims(results, terms)) return []
  if (!customerFacing)
    results.push(...candidates.filter((c) => c.item.score <= 0).map((c) => c.item))
  return results.slice(0, topK)
}
