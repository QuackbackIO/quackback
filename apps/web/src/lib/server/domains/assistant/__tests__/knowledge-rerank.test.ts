import { describe, expect, it } from 'vitest'
import { rerankKnowledge } from '../knowledge-rerank'
import type { RetrievedItem } from '../retrieval-sources'

function candidate(
  type: RetrievedItem['sourceType'],
  id: string,
  excerpt: string,
  score = 0.5,
  title = 'Billing'
): RetrievedItem {
  return {
    id,
    title,
    excerpt,
    score,
    sourceType: type,
    citation: { type, id, title, url: '/source/' + id },
  }
}
describe('knowledge reranking', () => {
  it('promotes a second relevant guide over a high scoring unrelated feedback post', () => {
    const primary = candidate('article', 'a', 'Annual refund eligibility and deadlines.', 0.08)
    const secondary = candidate('article', 'b', 'Annual refund terms for EU customers.', 0.06)
    const post = candidate('post', 'p', 'Please add dark mode.', 0.98)
    expect(rerankKnowledge('annual refund', [[primary, secondary], [post]], 2, true)).toEqual([
      primary,
      secondary,
    ])
  })
  it('lets specific feedback beat unrelated official content', () => {
    const feedback = candidate('post', 'p', 'Dark mode is on the roadmap.')
    expect(
      rerankKnowledge(
        'dark mode',
        [[candidate('article', 'a', 'Billing help')], [feedback]],
        1,
        true
      )
    ).toEqual([feedback])
  })
  it('collapses repeated passages and preserves the authoritative citation', () => {
    const text = 'Annual subscriptions are refundable within fourteen business days.'
    const article = candidate('article', 'a', text, 0.1)
    const copy = candidate('webpage', 'b', text.toUpperCase().replace(' ', '  '), 0.99)
    expect(rerankKnowledge('annual subscriptions', [[copy], [article]], 5, true)).toEqual([article])
  })
  it.each([
    ['Refunds take 30 days.', 'Refunds take 14 days.'],
    ['Refunds are available worldwide.', 'Refunds are not available worldwide.'],
  ])('withholds incompatible policies before trimming and leaves both for teammates', (a, b) => {
    const sources = [[candidate('article', 'a', a)], [candidate('snippet', 'b', b)]]
    expect(rerankKnowledge('refunds', sources, 1, true)).toEqual([])
    expect(rerankKnowledge('refunds', sources, 5, false)).toHaveLength(2)
  })
  it('preserves different plan terms and prevents a post from vetoing policy', () => {
    const docs = [
      candidate('article', 'a', 'Basic refunds take 30 days.'),
      candidate('article', 'b', 'Pro refunds take 7 days.'),
    ]
    const feedback = candidate('post', 'p', 'Basic refunds take 45 days.')
    expect(rerankKnowledge('refunds', [docs, [feedback]], 2, true)).toEqual(docs)
  })
  it('drops incidental feedback and unscored matches for customers while retaining semantic hits', () => {
    const weak = candidate('post', 'a', 'Billing changes', 0.03)
    const semantic = candidate('article', 'b', 'Getting your money back', 0.28)
    const zero = candidate('ticket', 'c', 'Billing refunds overseas', 0)
    expect(
      rerankKnowledge('billing refunds overseas', [[weak], [zero], [semantic]], 5, true)
    ).toEqual([semantic])
    expect(rerankKnowledge('billing refunds overseas', [[weak], [zero]], 5, true)).toEqual([])
  })
  it('uses unspaced words for ranking', () => {
    const relevant = candidate('article', 'b', '請求書の再発行はこちらです', 0.1)
    expect(
      rerankKnowledge('請求書', [[candidate('article', 'a', '設定'), relevant]], 1, true)
    ).toEqual([relevant])
  })
})
