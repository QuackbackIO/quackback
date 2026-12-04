import { describe, it, expect } from 'vitest'
import { canonicalPageUrl, extractLinks } from '../web-page-fetch'

describe('canonicalPageUrl', () => {
  it('keeps the query of a page the site routes by query string', () => {
    expect(canonicalPageUrl('https://help.example.com/kb?article=123')).toBe(
      'https://help.example.com/kb?article=123'
    )
    expect(canonicalPageUrl('https://wiki.example.com/index.php?title=Refunds')).toBe(
      'https://wiki.example.com/index.php?title=Refunds'
    )
    expect(canonicalPageUrl('https://help.example.com/kb?article=1')).not.toBe(
      canonicalPageUrl('https://help.example.com/kb?article=2')
    )
  })

  it('drops tracking and navigation noise parameters', () => {
    expect(
      canonicalPageUrl(
        'https://x.example.com/docs?utm_source=a&utm_medium=b&gclid=1&fbclid=2&ref=nav'
      )
    ).toBe('https://x.example.com/docs')
    expect(canonicalPageUrl('https://x.example.com/kb?article=5&utm_campaign=z&_ga=9')).toBe(
      'https://x.example.com/kb?article=5'
    )
  })

  it('orders the remaining parameters so order is not identity', () => {
    expect(canonicalPageUrl('https://x.example.com/kb?b=2&a=1')).toBe(
      'https://x.example.com/kb?a=1&b=2'
    )
    expect(canonicalPageUrl('https://x.example.com/kb?a=1&b=2')).toBe(
      'https://x.example.com/kb?a=1&b=2'
    )
  })

  it('keeps the remaining query bytes exactly as the site wrote them', () => {
    expect(canonicalPageUrl('https://x.example.com/w?title=Foo%20Bar')).toBe(
      'https://x.example.com/w?title=Foo%20Bar'
    )
    expect(canonicalPageUrl('https://x.example.com/w?print')).toBe('https://x.example.com/w?print')
    expect(canonicalPageUrl('https://x.example.com/w?a=1&utm_source=x')).toBe(
      'https://x.example.com/w?a=1'
    )
    expect(canonicalPageUrl('https://x.example.com/w?p=a%2Fb~c&&')).toBe(
      'https://x.example.com/w?p=a%2Fb~c'
    )
  })

  it('drops the fragment, an empty query and a trailing slash', () => {
    expect(canonicalPageUrl('https://x.example.com/docs/?#top')).toBe('https://x.example.com/docs')
    expect(canonicalPageUrl('https://x.example.com/docs/#top')).toBe('https://x.example.com/docs')
    expect(canonicalPageUrl('https://x.example.com/')).toBe('https://x.example.com/')
    expect(canonicalPageUrl('https://x.example.com/docs?ref=nav')).toBe(
      'https://x.example.com/docs'
    )
  })
})

describe('extractLinks', () => {
  it('keeps query-routed links distinct and dedupes noise', () => {
    const links = extractLinks(
      `<a href="?article=1">a</a><a href="?article=2&utm_source=n">b</a><a href="?utm_source=n&article=2">c</a>`,
      'https://help.example.com/kb'
    )
    expect([...links].sort()).toEqual([
      'https://help.example.com/kb?article=1',
      'https://help.example.com/kb?article=2',
    ])
  })
})
