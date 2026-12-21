import { describe, it, expect } from 'vitest'
import {
  chunkKnowledgeText,
  KNOWLEDGE_CHUNK_TARGET_CHARS,
  KNOWLEDGE_CHUNK_MAX_CHARS,
  KNOWLEDGE_CHUNK_OVERLAP_CHARS,
} from '../knowledge-chunker'

/** A paragraph of `n` sentences, each distinct so overlap can be located. */
function paragraph(tag: string, n: number): string {
  return Array.from(
    { length: n },
    (_, i) => `Sentence ${tag}-${i} explains one more detail of the product setup.`
  ).join(' ')
}

describe('chunkKnowledgeText', () => {
  it('returns nothing for empty or whitespace text', () => {
    expect(chunkKnowledgeText('')).toEqual([])
    expect(chunkKnowledgeText('  \n\n \t ')).toEqual([])
  })

  it('keeps a short text as one chunk', () => {
    const chunks = chunkKnowledgeText('Refunds are available within 30 days.')
    expect(chunks).toEqual([
      { ordinal: 0, heading: null, content: 'Refunds are available within 30 days.' },
    ])
  })

  it('splits a long text into ordered passages near the target size', () => {
    const text = Array.from({ length: 20 }, (_, i) => paragraph(`p${i}`, 6)).join('\n\n')
    const chunks = chunkKnowledgeText(text)
    expect(chunks.length).toBeGreaterThan(3)
    chunks.forEach((c, i) => expect(c.ordinal).toBe(i))
    for (const c of chunks) {
      expect(c.content.length).toBeLessThanOrEqual(KNOWLEDGE_CHUNK_MAX_CHARS)
    }
    // Every chunk but the last is reasonably full, not a sliver.
    for (const c of chunks.slice(0, -1)) {
      expect(c.content.length).toBeGreaterThan(KNOWLEDGE_CHUNK_TARGET_CHARS / 2)
    }
  })

  it('covers every sentence of the source', () => {
    const text = Array.from({ length: 12 }, (_, i) => paragraph(`c${i}`, 5)).join('\n\n')
    const joined = chunkKnowledgeText(text)
      .map((c) => c.content)
      .join('\n')
    for (let p = 0; p < 12; p++) {
      for (let s = 0; s < 5; s++) expect(joined).toContain(`Sentence c${p}-${s} `)
    }
  })

  it('overlaps consecutive passages by roughly the overlap budget', () => {
    const text = Array.from({ length: 10 }, (_, i) => paragraph(`o${i}`, 8)).join('\n\n')
    const chunks = chunkKnowledgeText(text)
    expect(chunks.length).toBeGreaterThan(1)
    for (let i = 1; i < chunks.length; i++) {
      const prevTail = chunks[i - 1].content.slice(-KNOWLEDGE_CHUNK_OVERLAP_CHARS)
      // The next passage starts with text the previous one ended with.
      const head = chunks[i].content.slice(0, 40)
      expect(prevTail).toContain(head)
    }
  })

  it('carries the nearest markdown heading onto each passage', () => {
    const text = [
      '# Installation',
      paragraph('install', 30),
      '## Billing',
      paragraph('billing', 4),
    ].join('\n\n')
    const chunks = chunkKnowledgeText(text)
    const billing = chunks.find((c) => c.content.includes('Sentence billing-0'))
    const install = chunks.find((c) => c.content.includes('Sentence install-25'))
    expect(install?.heading).toBe('Installation')
    expect(billing?.heading).toBe('Billing')
    // The heading line itself is context, not passage text.
    expect(chunks.every((c) => !c.content.startsWith('#'))).toBe(true)
  })

  it('treats a short title-like line followed by prose as a heading', () => {
    const text = ['Getting started', paragraph('gs', 3), 'Refund policy', paragraph('rp', 3)].join(
      '\n'
    )
    const chunks = chunkKnowledgeText(text)
    expect(chunks[0].heading).toBe('Getting started')
    const refund = chunks.find((c) => c.content.includes('Sentence rp-0'))
    expect(refund?.heading).toBe('Refund policy')
  })

  it('keeps every line of the source, short list lines included', () => {
    const lines = [
      'Supported browsers:',
      'Chrome 100 or later',
      'Firefox 98 or later',
      'Safari 15 or later',
      'Install the package from the downloads page.',
      '',
      'Setup steps',
      'Open Settings',
      'Choose Integrations',
      'Paste the key',
      '',
      'Troubleshooting',
      paragraph('t', 3),
    ]
    const joined = chunkKnowledgeText(lines.join('\n'))
      .map((c) => c.content)
      .join('\n')
    for (const line of lines.filter(Boolean)) expect(joined).toContain(line)
  })

  it('keeps a title-like heading line in the passage text', () => {
    const chunks = chunkKnowledgeText(['Refund policy', paragraph('rp', 2)].join('\n'))
    expect(chunks[0].heading).toBe('Refund policy')
    expect(chunks[0].content.startsWith('Refund policy')).toBe(true)
  })

  it('does not treat a sentence ending in a period as a heading', () => {
    const chunks = chunkKnowledgeText(`Read this first.\n${paragraph('x', 2)}`)
    expect(chunks[0].heading).toBeNull()
    expect(chunks[0].content.startsWith('Read this first.')).toBe(true)
  })

  it('hard-splits a single line with no paragraph breaks (crawled page text)', () => {
    const text = Array.from({ length: 400 }, (_, i) => `Word${i} lorem ipsum dolor.`).join(' ')
    expect(text.length).toBeGreaterThan(10_000)
    expect(text.includes('\n')).toBe(false)
    const chunks = chunkKnowledgeText(text)
    expect(chunks.length).toBeGreaterThan(5)
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(KNOWLEDGE_CHUNK_MAX_CHARS)
    expect(chunks.at(-1)!.content).toContain('Word399')
  })

  it('splits text with no spaces at all and still terminates', () => {
    const text = 'x'.repeat(10_000)
    const chunks = chunkKnowledgeText(text)
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(KNOWLEDGE_CHUNK_MAX_CHARS)
    const total = chunks.reduce((n, c) => n + c.content.length, 0)
    expect(total).toBeGreaterThanOrEqual(10_000)
    expect(chunks.length).toBeLessThan(20)
  })

  it('chunks a two-million-character manual in bounded time and size', () => {
    const text = Array.from({ length: 4000 }, (_, i) => paragraph(`m${i}`, 8)).join('\n\n')
    expect(text.length).toBeGreaterThan(2_000_000)
    const started = Date.now()
    const chunks = chunkKnowledgeText(text)
    expect(Date.now() - started).toBeLessThan(5_000)
    // About target-minus-overlap new characters per passage.
    const expected = text.length / (KNOWLEDGE_CHUNK_TARGET_CHARS - KNOWLEDGE_CHUNK_OVERLAP_CHARS)
    expect(chunks.length).toBeGreaterThan(expected * 0.7)
    expect(chunks.length).toBeLessThan(expected * 1.6)
    expect(chunks.at(-1)!.content).toContain('Sentence m3999-7')
  })

  it.each([
    ['## Title ##', 'Title'],
    ['### Title###', 'Title'],
    ['#   Spaced   title  ', 'Spaced title'],
    ['#\tTabbed', 'Tabbed'],
    ['###### Six marks', 'Six marks'],
    ['# C# and F#', 'C# and F'],
    ['# Title # #', 'Title #'],
    ['# ###', '#'],
  ])('reads the title of the markdown heading %j', (line, title) => {
    const chunks = chunkKnowledgeText(`${line}\n\nThe body explains the details.`)
    expect(chunks).toEqual([
      { ordinal: 0, heading: title, content: 'The body explains the details.' },
    ])
  })

  it.each(['####### Seven marks', '#NoSpace', '#', '##'])(
    'keeps %j as passage text, not a markdown heading',
    (line) => {
      const chunks = chunkKnowledgeText(`${line}\n\nThe body explains the details.`)
      expect(chunks).toHaveLength(1)
      expect(chunks[0].content).toBe(`${line}\n\nThe body explains the details.`)
    }
  )

  it('reads a heading line of any length in time proportional to its length', () => {
    const line = `# ${'#'.repeat(200_000)}a`
    const started = performance.now()
    const chunks = chunkKnowledgeText(`${line}\n\nThe body explains the details.`)
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(chunks[0].heading).toBe(`${'#'.repeat(200_000)}a`.slice(0, 80))
    expect(chunks[0].content).toBe('The body explains the details.')
  })
})
