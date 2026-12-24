import { describe, expect, it } from 'vitest'
import { ValidationError } from '@/lib/shared/errors'
import { generateId } from '@quackback/ids'
import { parseCursor, parseListCursor, parseLimit, parseOffset, readJsonBody } from '../request'

const post = (body: BodyInit | null) => new Request('http://t/', { method: 'POST', body })

describe('readJsonBody', () => {
  it('parses a JSON body', async () => {
    expect(await readJsonBody(post('{"a":1}'))).toEqual({ a: 1 })
  })

  it('is undefined when there is no body', async () => {
    expect(await readJsonBody(post(null))).toBeUndefined()
    expect(await readJsonBody(post('  '))).toBeUndefined()
  })

  it('refuses a body that is not JSON as a ValidationError', async () => {
    for (const body of ['{"a":', 'not json', new Uint8Array([0xff, 0xfe, 0x00])]) {
      const attempt = readJsonBody(post(body))
      await expect(attempt).rejects.toBeInstanceOf(ValidationError)
      await expect(attempt).rejects.toThrow('Request body must be valid JSON')
    }
  })
})

describe('readJsonBody with deeply nested input', () => {
  it('parses nesting far past any real payload without throwing', async () => {
    for (const depth of [1_000, 100_000]) {
      const arrays = await readJsonBody(post('['.repeat(depth) + ']'.repeat(depth)))
      expect(Array.isArray(arrays)).toBe(true)
      const objects = await readJsonBody(post('{"a":'.repeat(depth) + '1' + '}'.repeat(depth)))
      expect(objects).toHaveProperty('a')
    }
  })

  it('refuses unbalanced deep nesting as a ValidationError', async () => {
    await expect(readJsonBody(post('['.repeat(100_000)))).rejects.toBeInstanceOf(ValidationError)
  })
})

describe('parseLimit', () => {
  const url = (query: string) => new URL(`http://t/?${query}`)

  it('falls back when absent and caps at the max', () => {
    expect(parseLimit(url(''))).toBe(20)
    expect(parseLimit(url('limit='))).toBe(20)
    expect(parseLimit(url(''), { fallback: 30 })).toBe(30)
    expect(parseLimit(url('limit=7'))).toBe(7)
    expect(parseLimit(url('limit=500'))).toBe(100)
    expect(parseLimit(url('limit=50'), { max: 20 })).toBe(20)
  })

  it.each(['0', '-1', 'abc', '2.5', '1e2', ' 3'])('refuses limit=%s', (limit) => {
    expect(() => parseLimit(url(`limit=${encodeURIComponent(limit)}`))).toThrow(
      'limit must be a whole number of 1 or more'
    )
  })
})

describe('parseOffset', () => {
  const url = (query: string) => new URL(`http://t/?${query}`)

  it('is 0 when absent and takes any whole number', () => {
    expect(parseOffset(url(''))).toBe(0)
    expect(parseOffset(url('offset=0'))).toBe(0)
    expect(parseOffset(url('offset=40'))).toBe(40)
  })

  it.each(['-1', 'abc', '1.5'])('refuses offset=%s', (offset) => {
    expect(() => parseOffset(url(`offset=${offset}`))).toThrow(ValidationError)
  })
})

describe('parseCursor', () => {
  const url = (query: string) => new URL(`http://t/?${query}`)

  it('is undefined when absent and takes any TypeID', () => {
    expect(parseCursor(url(''))).toBeUndefined()
    expect(parseCursor(url('cursor='))).toBeUndefined()
    const id = generateId('changelog')
    expect(parseCursor(url(`cursor=${id}`))).toBe(id)
    const other = generateId('post')
    expect(parseCursor(url(`cursor=${other}`))).toBe(other)
  })

  it.each(['garbage', 'not-an-id', 'post_123'])('refuses cursor=%s', (cursor) => {
    expect(() => parseCursor(url(`cursor=${cursor}`))).toThrow('Invalid cursor format')
  })

  it('only requires a cursor of the correct resource type in strict mode', () => {
    const other = generateId('board')
    expect(parseListCursor(url(`cursor=${other}`), 'post')).toEqual({
      cursor: undefined,
      strictCursor: false,
    })
    expect(() => parseListCursor(url(`cursor=${other}&strictCursor=true`), 'post')).toThrow(
      'Invalid cursor'
    )
    expect(() => parseListCursor(url('strictCursor=maybe'), 'post')).toThrow('strictCursor must be')
  })

  it('accepts both article spellings in strict continuations', () => {
    const cursor = 'article_01h455vb4pex5vsknk084sn02q'
    for (const id of [cursor, 'kb_' + cursor]) {
      expect(parseListCursor(url(`cursor=${id}&strictCursor=true`), 'article')).toEqual({
        cursor,
        strictCursor: true,
      })
    }
  })

  it('reads another id parameter by name and names it when refusing', () => {
    const id = generateId('conversation_msg')
    expect(parseCursor(url(`before=${id}`), 'before')).toBe(id)
    expect(parseCursor(url(''), 'before')).toBeUndefined()
    expect(() => parseCursor(url('before=abc'), 'before')).toThrow('Invalid before format')
    expect(() => parseCursor(url('before=abc'), 'before')).toThrow(ValidationError)
  })
})
