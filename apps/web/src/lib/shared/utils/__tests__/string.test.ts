/**
 * Tests for string utility functions.
 */

import { describe, it, expect } from 'vitest'
import {
  getInitials,
  normalizeStrength,
  strengthTier,
  formatBadgeCount,
  stripHtml,
  truncate,
  formatStatus,
  getStatusEmoji,
  contentPreview,
  safeEmail,
  stripMarkdownPreview,
} from '../string'
import { slugify } from '../slugify'

describe('getInitials', () => {
  it('returns initials from two-word name', () => {
    expect(getInitials('John Doe')).toBe('JD')
  })

  it('returns single initial from one-word name', () => {
    expect(getInitials('Alice')).toBe('A')
  })

  it('limits to 2 characters for long names', () => {
    expect(getInitials('John Michael Doe')).toBe('JM')
  })

  it('keeps an emoji whole instead of splitting its surrogate pair', () => {
    expect(getInitials('🦆 Duck')).toBe('🦆D')
    expect(getInitials('🦆')).toBe('🦆')
  })

  it('uppercases lowercase input', () => {
    expect(getInitials('jane doe')).toBe('JD')
  })

  it('returns ? for null', () => {
    expect(getInitials(null)).toBe('?')
  })

  it('returns ? for undefined', () => {
    expect(getInitials(undefined)).toBe('?')
  })

  it('returns ? for empty string', () => {
    expect(getInitials('')).toBe('?')
  })
})

describe('normalizeStrength', () => {
  it('returns 0 for zero input', () => {
    expect(normalizeStrength(0)).toBe(0)
  })

  it('returns 0 for negative input', () => {
    expect(normalizeStrength(-5)).toBe(0)
  })

  it('returns 0 for NaN', () => {
    expect(normalizeStrength(NaN)).toBe(0)
  })

  it('returns 0 for Infinity', () => {
    expect(normalizeStrength(Infinity)).toBe(0)
  })

  it('returns 0 for negative Infinity', () => {
    expect(normalizeStrength(-Infinity)).toBe(0)
  })

  it('normalizes small values to low scores', () => {
    const result = normalizeStrength(1)
    expect(result).toBeGreaterThan(0)
    expect(result).toBeLessThan(5)
  })

  it('normalizes raw ~10 to approximately 8', () => {
    const result = normalizeStrength(10)
    expect(result).toBeGreaterThanOrEqual(7)
    expect(result).toBeLessThanOrEqual(9)
  })

  it('caps at 10', () => {
    expect(normalizeStrength(1000)).toBe(10)
  })

  it('returns one decimal place', () => {
    const result = normalizeStrength(3)
    const decimals = String(result).split('.')[1]
    expect(!decimals || decimals.length <= 1).toBe(true)
  })
})

describe('strengthTier', () => {
  it('returns low for 0', () => {
    expect(strengthTier(0)).toBe('low')
  })

  it('returns low for 2', () => {
    expect(strengthTier(2)).toBe('low')
  })

  it('returns medium for 2.1', () => {
    expect(strengthTier(2.1)).toBe('medium')
  })

  it('returns medium for 5', () => {
    expect(strengthTier(5)).toBe('medium')
  })

  it('returns high for 5.1', () => {
    expect(strengthTier(5.1)).toBe('high')
  })

  it('returns high for 8', () => {
    expect(strengthTier(8)).toBe('high')
  })

  it('returns critical for 8.1', () => {
    expect(strengthTier(8.1)).toBe('critical')
  })

  it('returns critical for 10', () => {
    expect(strengthTier(10)).toBe('critical')
  })
})

describe('formatBadgeCount', () => {
  it('returns number as string for small values', () => {
    expect(formatBadgeCount(5)).toBe('5')
  })

  it('returns number as string for 99', () => {
    expect(formatBadgeCount(99)).toBe('99')
  })

  it('returns 99+ for 100', () => {
    expect(formatBadgeCount(100)).toBe('99+')
  })

  it('returns 99+ for large values', () => {
    expect(formatBadgeCount(999)).toBe('99+')
  })

  it('returns 0 as string', () => {
    expect(formatBadgeCount(0)).toBe('0')
  })
})

describe('stripHtml', () => {
  it('removes HTML tags', () => {
    expect(stripHtml('<p>Hello <strong>world</strong></p>')).toBe('Hello world')
  })

  it('returns plain text unchanged', () => {
    expect(stripHtml('No tags here')).toBe('No tags here')
  })

  it('decodes &nbsp;', () => {
    expect(stripHtml('hello&nbsp;world')).toBe('hello world')
  })

  it('decodes &amp;', () => {
    expect(stripHtml('A&amp;B')).toBe('A&B')
  })

  it('decodes &lt; and &gt;', () => {
    expect(stripHtml('&lt;div&gt;')).toBe('<div>')
  })

  it('decodes &quot;', () => {
    expect(stripHtml('say &quot;hi&quot;')).toBe('say "hi"')
  })

  it('decodes &#39;', () => {
    expect(stripHtml('it&#39;s')).toBe("it's")
  })

  it('normalizes whitespace', () => {
    expect(stripHtml('hello   \n  world')).toBe('hello world')
  })

  it('trims leading and trailing whitespace', () => {
    expect(stripHtml('  <p>hello</p>  ')).toBe('hello')
  })

  it('handles empty string', () => {
    expect(stripHtml('')).toBe('')
  })

  it('handles complex HTML', () => {
    expect(stripHtml('<div class="foo"><p>Hello</p><br/><p>World</p></div>')).toBe('HelloWorld')
  })

  it('does not double-decode entities', () => {
    // "&amp;lt;" is an escaped ampersand followed by literal "lt;" — it must
    // decode to "&lt;" (text), never cascade to "<".
    expect(stripHtml('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;')
  })

  it('drops an unterminated trailing tag', () => {
    expect(stripHtml('hello <script src=x')).toBe('hello')
  })

  it('preserves a lone < in plain text', () => {
    expect(stripHtml('1 < 2')).toBe('1 < 2')
    expect(stripHtml('I <3 ducks')).toBe('I <3 ducks')
  })

  it('strips tags that reassemble from nested fragments', () => {
    expect(stripHtml('<<a>script>alert(1)<<a>/script>')).toBe('alert(1)')
  })
})

describe('slugify', () => {
  it('slugifies basic Latin text', () => {
    expect(slugify('Feature Requests')).toBe('feature-requests')
  })

  it('handles Cyrillic text', () => {
    expect(slugify('Кириллица')).toBe('kirillica')
  })

  it('handles mixed Latin and Cyrillic', () => {
    const result = slugify('Board Кириллица')
    expect(result).toContain('board')
    expect(result.length).toBeGreaterThan('board-'.length)
  })

  it('handles special characters', () => {
    expect(slugify('Feature & Requests!')).toBe('feature-and-requests')
  })

  it('trims leading and trailing hyphens', () => {
    expect(slugify('  hello world  ')).toBe('hello-world')
  })

  it('returns empty string for empty input', () => {
    expect(slugify('')).toBe('')
  })

  it('handles German umlauts', () => {
    expect(slugify('Über uns')).toBe('uber-uns')
  })

  it('collapses multiple hyphens', () => {
    expect(slugify('a---b')).toBe('a-b')
  })

  it('transliterates Chinese to pinyin', () => {
    expect(slugify('反馈')).toBe('fan-kui')
  })

  it('transliterates mixed Chinese and Latin', () => {
    expect(slugify('北京 Feature')).toBe('bei-jing-feature')
  })

  it('transliterates Japanese and Korean', () => {
    expect(slugify('日本語')).toBe('ri-ben-yu')
    expect(slugify('한국어')).toBe('hangugeo')
  })

  it('returns empty string for input that romanizes to nothing', () => {
    // Emoji- or punctuation-only names have no ASCII form; callers add a
    // fallback. The slugifier itself stays honest and returns ''.
    expect(slugify('🎉🎉')).toBe('')
    expect(slugify('...')).toBe('')
  })

  it('cuts a slug to maxLength without leaving a trailing hyphen', () => {
    const long = 'word '.repeat(40)
    expect(slugify(long)).toHaveLength(199)
    const capped = slugify(long, { maxLength: 100 })
    expect(capped.length).toBeLessThanOrEqual(100)
    expect(capped).toMatch(/^[a-z-]+[a-z]$/)
    expect(slugify('abcdefghij', { maxLength: 5 })).toBe('abcde')
    expect(slugify('abcd efgh', { maxLength: 5 })).toBe('abcd')
    expect(slugify('Feature Requests', { maxLength: 100 })).toBe('feature-requests')
  })
})

describe('truncate', () => {
  it('returns text unchanged if within limit', () => {
    expect(truncate('short', 10)).toBe('short')
  })

  it('returns text unchanged at exact limit', () => {
    expect(truncate('exact', 5)).toBe('exact')
  })

  it('truncates with ellipsis when over limit', () => {
    expect(truncate('this is a long string', 10)).toBe('this is...')
  })

  it('handles empty string', () => {
    expect(truncate('', 5)).toBe('')
  })
})

describe('formatStatus', () => {
  it('formats underscore-separated status', () => {
    expect(formatStatus('in_progress')).toBe('In Progress')
  })

  it('formats single word', () => {
    expect(formatStatus('open')).toBe('Open')
  })

  it('formats already capitalized input', () => {
    expect(formatStatus('UNDER_REVIEW')).toBe('Under Review')
  })

  it('handles space-separated input', () => {
    expect(formatStatus('in progress')).toBe('In Progress')
  })
})

describe('getStatusEmoji', () => {
  it('returns correct emoji for known statuses', () => {
    expect(getStatusEmoji('open')).toBe('\ud83d\udce5')
    expect(getStatusEmoji('complete')).toBe('\u2705')
    expect(getStatusEmoji('closed')).toBe('\ud83d\udd12')
  })

  it('handles case-insensitive input', () => {
    expect(getStatusEmoji('IN_PROGRESS')).toBe('\ud83d\udea7')
  })

  it('handles space-separated input', () => {
    expect(getStatusEmoji('under review')).toBe('\ud83d\udc40')
  })

  it('returns fallback emoji for unknown status', () => {
    expect(getStatusEmoji('unknown')).toBe('\ud83d\udccc')
  })
})

describe('contentPreview', () => {
  it('strips markdown link syntax', () => {
    expect(contentPreview('[google.com](http://google.com)')).toBe('google.com')
  })

  it('strips HTML tags', () => {
    expect(contentPreview('<p>some feedback</p>')).toBe('some feedback')
  })

  it('strips both HTML and markdown', () => {
    expect(contentPreview('<p>Visit [google.com](http://google.com)</p>')).toBe('Visit google.com')
  })

  it('strips markdown bold and italic', () => {
    expect(contentPreview('**bold** and *italic*')).toBe('bold and italic')
  })

  it('returns plain text unchanged', () => {
    expect(contentPreview('just some text')).toBe('just some text')
  })

  it('returns empty string for empty input', () => {
    expect(contentPreview('')).toBe('')
  })

  it('collapses whitespace', () => {
    expect(contentPreview('<p>hello</p>\n\n<p>world</p>')).toBe('hello world')
  })

  it('truncates to maxLength with ellipsis', () => {
    expect(contentPreview('a'.repeat(200), 150)).toBe('a'.repeat(150) + '...')
  })

  it('returns full text when under maxLength', () => {
    expect(contentPreview('short', 150)).toBe('short')
  })
})

describe('safeEmail', () => {
  it('obfuscates the local part but keeps the domain', () => {
    expect(safeEmail('alice@example.com')).toBe('a***@example.com')
  })

  it('works with single-character local parts', () => {
    expect(safeEmail('b@short.co')).toBe('b***@short.co')
  })

  it('handles null', () => {
    expect(safeEmail(null)).toBe('(no email)')
  })

  it('handles undefined', () => {
    expect(safeEmail(undefined)).toBe('(no email)')
  })

  it('handles strings without @', () => {
    expect(safeEmail('notanemail')).toBe('n***')
  })

  it('preserves the full domain including subdomains', () => {
    expect(safeEmail('user@mail.example.co.uk')).toBe('u***@mail.example.co.uk')
  })

  it('handles empty string', () => {
    expect(safeEmail('')).toBe('(no email)')
  })
})

describe('stripMarkdownPreview', () => {
  it('drops an image entirely instead of leaving "!alt"', () => {
    expect(stripMarkdownPreview('Before ![screenshot](https://x.test/a.png) after')).toBe(
      'Before  after'
    )
  })

  it('keeps link text and drops the url', () => {
    expect(stripMarkdownPreview('See [the docs](https://x.test/docs).')).toBe('See the docs.')
  })
})

describe('stripMarkdownPreview on ordinary markdown', () => {
  it.each([
    ['# Title\n\nSome **bold** and *italic* and `code`.', 'Title Some bold and italic and code.'],
    [
      'Steps:\n\n- one\n- two\n  - nested\n* star\n+ plus\n\n1. first\n2. second\n   3. indented',
      'Steps: one two nested star plus first second indented',
    ],
    [
      'See [the docs](https://x.test/docs) and [more](/relative "Title").',
      'See the docs and more.',
    ],
    ['![alt with spaces](https://x.test/a.png "A title") trailing', 'trailing'],
    [
      'Line one\n\n\nLine two\n\n   - spaced bullet\n\n\n\n1. numbered after gaps',
      'Line one Line two spaced bullet numbered after gaps',
    ],
    ['Image then link: ![a](u1)[b](u2)', 'Image then link: b'],
    ['## Heading ##\n> quote\n---\n-\nfoo', 'Heading ## > quote --- foo'],
    [
      '[not a link] (https://x.test) and ![] () and [x]()',
      '[not a link] (https://x.test) and ![] () and [x]()',
    ],
    ['Mixed ![a]b](https://x.test/c.png) alt bracket', 'Mixed  alt bracket'],
    ['  - leading spaces\n\t- leading tab\n \t 2. mixed', 'leading spaces leading tab mixed'],
    ['Multi\nline [label\nacross](https://x.test) link', 'Multi line label across link'],
    ['Multi\nline ![label\nacross](https://x.test) image', 'Multi line !label across image'],
    ['- ', ''],
    ['1. ', ''],
    ['![](x)', ''],
  ])('%j', (markdown, plain) => {
    expect(stripMarkdownPreview(markdown, Infinity)).toBe(plain)
  })
})

describe('stripMarkdownPreview scan time on long input', () => {
  // A preview is rendered for every card on a board, so the time to scan a
  // text has to stay proportional to its length whatever it is made of.
  const BUDGET_MS = 5_000
  const repeatTo = (unit: string, length: number) => unit.repeat(Math.floor(length / unit.length))

  it.each([
    // The length of the longest post.
    ['unclosed image targets', '![](', 10_000],
    ['unclosed image labels', '![', 60_000],
    ['unclosed link labels', '[[', 60_000],
    ['blank lines', '\n', 60_000],
    ['indented blank lines', '\n\t', 60_000],
  ])('scans %s within the budget', (_name, unit, length) => {
    const text = `a${repeatTo(unit, length)}a`
    const started = performance.now()
    stripMarkdownPreview(text, Infinity)
    expect(performance.now() - started).toBeLessThan(BUDGET_MS)
  })

  it('leaves text with no closed link or list marker as it was, less the line breaks', () => {
    expect(stripMarkdownPreview(`a${'\n'.repeat(1_000)}a`, Infinity)).toBe('a a')
    expect(stripMarkdownPreview('[['.repeat(1_000), Infinity)).toBe('[['.repeat(1_000))
  })
})
