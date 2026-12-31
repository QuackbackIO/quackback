import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockSafeFetch = vi.fn()
vi.mock('@/lib/server/content/ssrf-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: (...args: unknown[]) => mockSafeFetch(...args),
}))

import { canonicalPageUrl, extractLinks, readPage, seedQueryParams } from '../web-page-fetch'

describe('seedQueryParams', () => {
  it('names the parameters of the seed that select a page', () => {
    expect(seedQueryParams('https://h.example.com/kb?article=123')).toEqual(['article'])
    expect(seedQueryParams('https://w.example.com/index.php?title=Main_Page')).toEqual(['title'])
  })

  it('is empty for a seed without a query and ignores tracking parameters', () => {
    expect(seedQueryParams('https://h.example.com/docs')).toEqual([])
    expect(seedQueryParams('https://h.example.com/docs?utm_source=x&ref=nav')).toEqual([])
    expect(seedQueryParams('https://h.example.com/kb?article=1&utm_source=x')).toEqual(['article'])
  })
})

describe('canonicalPageUrl', () => {
  it('drops every query by default', () => {
    expect(canonicalPageUrl('https://x.example.com/docs?lang=en&a=1')).toBe(
      'https://x.example.com/docs'
    )
    expect(canonicalPageUrl('https://x.example.com/docs/?#top')).toBe('https://x.example.com/docs')
    expect(canonicalPageUrl('https://x.example.com/')).toBe('https://x.example.com/')
  })

  it('keeps only the parameters it is told select a page', () => {
    const keep = ['article']
    expect(canonicalPageUrl('https://h.example.com/kb?article=123', keep)).toBe(
      'https://h.example.com/kb?article=123'
    )
    expect(canonicalPageUrl('https://h.example.com/kb?article=1&utm_source=n', keep)).toBe(
      'https://h.example.com/kb?article=1'
    )
    expect(canonicalPageUrl('https://h.example.com/kb?article=1&action=edit', keep)).toBe(
      'https://h.example.com/kb?article=1'
    )
    expect(canonicalPageUrl('https://h.example.com/kb?article=1', keep)).not.toBe(
      canonicalPageUrl('https://h.example.com/kb?article=2', keep)
    )
  })

  it('never keeps a tracking parameter, even a listed one', () => {
    expect(canonicalPageUrl('https://x.example.com/kb?ref=nav&id=4&gclid=1', ['ref', 'id'])).toBe(
      'https://x.example.com/kb?id=4'
    )
  })

  it('sorts kept parameters and leaves their bytes as written', () => {
    const keep = ['a', 'b', 'title', 'p']
    expect(canonicalPageUrl('https://x.example.com/w?b=2&a=1', keep)).toBe(
      'https://x.example.com/w?a=1&b=2'
    )
    expect(canonicalPageUrl('https://x.example.com/w?title=Foo%20Bar', keep)).toBe(
      'https://x.example.com/w?title=Foo%20Bar'
    )
    expect(canonicalPageUrl('https://x.example.com/w?p=a%2Fb~c&&', keep)).toBe(
      'https://x.example.com/w?p=a%2Fb~c'
    )
    expect(canonicalPageUrl('https://x.example.com/w?print', ['print'])).toBe(
      'https://x.example.com/w?print'
    )
  })
})

describe('extractLinks', () => {
  it('keeps the seed parameter and drops the rest', () => {
    const links = extractLinks(
      `<a href="?article=1">a</a><a href="?article=2&utm_source=n">b</a><a href="?utm_source=n&article=2">c</a><a href="?article=3&action=edit">d</a>`,
      'https://help.example.com/kb',
      ['article']
    )
    expect([...links].sort()).toEqual([
      'https://help.example.com/kb?article=1',
      'https://help.example.com/kb?article=2',
      'https://help.example.com/kb?article=3',
    ])
  })

  it('drops all queries for a seed without one', () => {
    const links = extractLinks(
      `<a href="/docs?lang=en">a</a><a href="/docs?sort=asc">b</a><a href="/docs">c</a>`,
      'https://help.example.com/'
    )
    expect(links).toEqual(['https://help.example.com/docs'])
  })

  it('drops wiki edit and history variants of a title-routed seed', () => {
    const keep = seedQueryParams('https://w.example.com/index.php?title=Main_Page')
    const links = extractLinks(
      `<a href="/index.php?title=Refunds">r</a><a href="/index.php?title=Refunds&action=edit">e</a><a href="/index.php?title=Refunds&oldid=5">o</a><a href="/index.php?title=Refunds&diff=6&oldid=5">d</a>`,
      'https://w.example.com/index.php?title=Main_Page',
      keep
    )
    expect(links).toEqual(['https://w.example.com/index.php?title=Refunds'])
  })
})

describe('readPage same-page redirects', () => {
  beforeEach(() => mockSafeFetch.mockReset())

  const html = '<html><head><title>T</title></head><body><p>Hello docs</p></body></html>'
  const ok = () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } })

  it('follows a redirect that only adds a query when the seed has no query', async () => {
    mockSafeFetch
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: '/docs?lang=en' } })
      )
      .mockResolvedValueOnce(ok())
    const result = await readPage('https://x.example.com/docs')
    expect(result.ok).toBe(true)
    expect(mockSafeFetch).toHaveBeenCalledTimes(2)
  })

  it('does not follow a redirect to a different kept-parameter page', async () => {
    mockSafeFetch.mockResolvedValueOnce(
      new Response(null, { status: 301, headers: { location: '/kb?article=2' } })
    )
    const result = await readPage('https://x.example.com/kb?article=1', {
      keepParams: ['article'],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe('moved')
  })
})
