// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { measureJson } from '../json-bytes'

const actual = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

describe('measureJson', () => {
  it.each([
    ['a string', 'plain'],
    ['quotes and backslashes', 'a "b" \\ c'],
    ['control characters', 'a\tb\nc\rd\be\ff\u0001g\u001fh\u007f'],
    ['two and three byte characters', 'é ü ß   ߿ ࠀ € 語 ￿'],
    ['characters outside the first plane', 'a\u{1F600}b\u{10FFFF}'],
    ['numbers', [0, -1, 1.5, 1e21, 123456789, Number.NaN, Number.POSITIVE_INFINITY]],
    ['booleans and null', [true, false, null]],
    ['empty containers', [[], {}, [[]], { a: {} }, '']],
    ['members with no value', { a: undefined, b: 1, c: undefined, d: 'x', e: () => 1 }],
    ['an array with holes', [undefined, 1, undefined]],
    ['member names that need escapes', { 'a"b': 1, é: 2, '\n': 3 }],
    [
      'a document',
      {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'see ' },
              {
                type: 'text',
                text: 'this',
                marks: [
                  { type: 'bold' },
                  { type: 'link', attrs: { href: 'https://e.com/?a=1&b="2"' } },
                ],
              },
              { type: 'hardBreak' },
              { type: 'image', attrs: { src: 'https://e.com/i.png', alt: '', width: 300 } },
            ],
          },
          { type: 'orderedList', attrs: { start: 3 }, content: [] },
        ],
      },
    ],
  ])('counts the bytes JSON.stringify writes for %s', (_name, value) => {
    const measured = measureJson(value, Number.MAX_SAFE_INTEGER)
    expect(measured.bytes).toBe(actual(value))
    expect(measured.storable).toBe(true)
  })

  it('counts a surrogate with no partner as JSON writes it, and says it cannot be stored', () => {
    for (const text of ['a\ud83d', '\ude00b', 'a\ud83d😀', '\ude00\ud83d']) {
      const measured = measureJson({ text }, Number.MAX_SAFE_INTEGER)
      expect(measured.bytes).toBe(actual({ text }))
      expect(measured.storable).toBe(false)
    }
  })

  it('says a NUL cannot be stored, in a value or in a name', () => {
    expect(measureJson({ text: 'a\u0000b' }, 1_000)).toEqual({
      bytes: actual({ text: 'a\u0000b' }),
      storable: false,
    })
    expect(measureJson({ 'a\u0000': 1 }, 1_000).storable).toBe(false)
  })

  it('stops reading once past the limit', () => {
    const shared = 'x'.repeat(1_000_000)
    const value = Array.from({ length: 10_000 }, () => ({ type: 'text', text: shared }))

    const started = performance.now()
    const measured = measureJson(value, 2_000_000)

    expect(measured.bytes).toBeGreaterThan(2_000_000)
    expect(measured.bytes).toBeLessThan(3_100_000)
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('is exact up to the limit', () => {
    const value = { text: 'é'.repeat(500) }
    expect(measureJson(value, actual(value)).bytes).toBe(actual(value))
    expect(measureJson(value, actual(value) - 1).bytes).toBeGreaterThan(actual(value) - 1)
  })
})
