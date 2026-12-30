import { describe, expect, it } from 'vitest'
import { readOffsetPage } from '../offset-page'
import { decodeCursor, encodeCursor } from '../responses'

function page(ids: string[], limit: number, cursor?: string, strictCursor = true) {
  return readOffsetPage(
    { limit, cursor, strictCursor },
    async ({ offset, limit: width }) => ({
      items: ids.slice(offset, offset + width),
      total: ids.length,
      hasMore: offset + width < ids.length,
    }),
    (id) => id
  )
}

describe('offset lists', () => {
  const rows = ['a', 'b', 'c', 'd', 'e']

  it('reads the boundary and page together without exposing the overlapping record', async () => {
    const a = await page(rows, 2)
    expect(a.items).toEqual(['a', 'b'])
    const cursor = a.pagination.cursor!
    expect(cursor).toBe(encodeCursor(2, 'b'))
    expect(decodeCursor(cursor)).toBe(2)
    const b = await page(rows, 1, cursor)
    expect(b.items).toEqual(['c'])
    expect(b.pagination).toEqual({ cursor: encodeCursor(3, 'c'), hasMore: true, total: 5 })
    const c = await page(rows, 100, b.pagination.cursor!)
    expect(c.items).toEqual(['d', 'e'])
    expect(c.pagination).toEqual({ cursor: null, hasMore: false, total: 5 })
  })

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'discards the anchor and starts at zero for invalid offset %s',
    async (offset) => {
      const result = await readOffsetPage(
        { limit: 2, cursor: encodeCursor(offset, 'a') },
        async (query) => {
          expect(query).toEqual({ offset: 0, limit: 2 })
          return { items: rows.slice(0, 2), hasMore: true }
        },
        (id) => id
      )
      expect(result.items).toEqual(['a', 'b'])
      expect(result.pagination.cursor).toBe(encodeCursor(2, 'b'))
    }
  )

  it('upgrades old row offsets without changing the requested position', async () => {
    const old = Buffer.from(JSON.stringify({ offset: 1 })).toString('base64url')
    expect(old).toBe(encodeCursor(1))
    const result = await page(rows, 2, old)
    expect(result.items).toEqual(['b', 'c'])
    expect(result.pagination.cursor).toBe(encodeCursor(3, 'c'))
  })

  it('continues at the same position by default when the list changed', async () => {
    const shifted = await page(['new', ...rows], 2, encodeCursor(2, 'b'), false)
    expect(shifted.items).toEqual(['b', 'c'])
    const emptied = await page([], 2, encodeCursor(2, 'b'), false)
    expect(emptied).toMatchObject({ items: [], pagination: { cursor: null, hasMore: false } })
  })

  it.each([
    ['inserted before', ['new', ...rows]],
    ['removed before', rows.slice(1)],
    ['removed boundary', ['a', 'c', 'd', 'e']],
    ['moved boundary', ['a', 'c', 'b', 'd', 'e']],
    ['replaced at the same size', ['new', 'a', 'b', 'c', 'e']],
    ['entire collection removed', []],
  ] as const)('asks for a restart when the boundary changed (%s)', async (_, next) => {
    await expect(page([...next], 2, encodeCursor(2, 'b'))).rejects.toMatchObject({
      code: 'INVALID_CURSOR',
    })
  })

  it('allows changes later in the list while the offset is still valid', async () => {
    const result = await page(['a', 'b', 'new', 'd'], 2, encodeCursor(2, 'b'))
    expect(result.items).toEqual(['new', 'd'])
    expect(result.pagination.hasMore).toBe(false)
  })

  it('accepts a valid boundary that is now the final row', async () => {
    const result = await page(['a', 'b'], 3, encodeCursor(2, 'b'))
    expect(result.items).toEqual([])
    expect(result.pagination.hasMore).toBe(false)
  })

  it('never issues an offset that cannot advance', async () => {
    await expect(
      readOffsetPage(
        { limit: 2 },
        async () => ({ items: [] as string[], hasMore: true }),
        (id) => id
      )
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
  })
})
