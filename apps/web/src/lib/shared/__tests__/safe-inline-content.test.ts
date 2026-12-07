import { describe, expect, it } from 'vitest'
import { escapeInlineStyle, serializeJsonForHtml } from '../safe-inline-content'

describe('safe inline content', () => {
  it('makes style-element breakout text inert', () => {
    expect(escapeInlineStyle('</style><script>alert(1)</script>')).not.toContain('<')
  })

  it('makes JSON-LD script breakout text inert without changing parsed data', () => {
    const value = { title: '</script><img src=x onerror=alert(1)>', ampersand: 'a&b' }
    const serialized = serializeJsonForHtml(value)

    expect(serialized).not.toContain('<')
    expect(serialized).not.toContain('>')
    expect(serialized).not.toContain('&')
    expect(JSON.parse(serialized)).toEqual(value)
  })

  it('escapes the line separators that end a line inside a script', () => {
    const value = { note: 'a\u2028b\u2029c' }
    const serialized = serializeJsonForHtml(value)

    expect(serialized).not.toMatch(/[\u2028\u2029]/)
    expect(JSON.parse(serialized)).toEqual(value)
  })
})
