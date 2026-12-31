import { describe, expect, it } from 'vitest'
import {
  escapeInlineStyle,
  locationReplaceScript,
  serializeJsonForHtml,
} from '../safe-inline-content'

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

/** Run the script text against a stand-in window and return where it went. */
function targetOf(script: string): unknown {
  let seen: unknown
  const run = new Function('window', script)
  run({ location: { replace: (to: unknown) => (seen = to) } })
  return seen
}

describe('locationReplaceScript', () => {
  it('sends the browser to the target it was given', () => {
    const to = 'https://acme.example/admin?next=%2Finbox#top'
    expect(targetOf(locationReplaceScript(to))).toBe(to)
  })

  it('keeps a closing script tag inside the string', () => {
    const to = 'https://acme.example/</script><script>alert(1)</script>'
    const script = locationReplaceScript(to)

    expect(script).not.toContain('<')
    expect(script).not.toContain('>')
    expect(script.toLowerCase()).not.toContain('</script')
    expect(targetOf(script)).toBe(to)
  })

  it('escapes the line separators that end a line inside a script', () => {
    const to = 'https://acme.example/a\u2028b\u2029c'
    const script = locationReplaceScript(to)

    expect(script).not.toMatch(/[\u2028\u2029]/)
    expect(targetOf(script)).toBe(to)
  })

  it('keeps quotes and backslashes inside the string', () => {
    const to = `https://acme.example/?q="a"&r='b'&s=\`c\`\\");alert(1);//`
    const script = locationReplaceScript(to)

    expect(script).not.toContain('&')
    expect(targetOf(script)).toBe(to)
  })
})
