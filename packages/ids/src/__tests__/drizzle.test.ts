import { describe, it, expect } from 'vitest'
import { pgTable } from 'drizzle-orm/pg-core'
import { generateId, InvalidTypeIdError } from '../core'
import { typeIdColumn, typeIdColumnNullable, typeIdTextColumn } from '../drizzle'

const rows = pgTable('rows', {
  id: typeIdColumn('post')('id'),
  ownerId: typeIdColumnNullable('principal')('owner_id'),
  textId: typeIdTextColumn('post')('text_id'),
})

describe('TypeID columns', () => {
  it('store a TypeID as its UUID, and pass a UUID through', () => {
    const id = generateId('post')
    const uuid = rows.id.mapToDriverValue(id) as string
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(rows.id.mapToDriverValue(uuid)).toBe(uuid)
    expect(rows.textId.mapToDriverValue(id)).toBe(uuid)
    expect(rows.ownerId.mapToDriverValue(null)).toBeNull()
  })

  it.each(['', 'garbage', 'post_', 'post_not-base32-not-base32-xx'])(
    'refuse %j with one typed error on every column kind',
    (value) => {
      for (const column of [rows.id, rows.ownerId, rows.textId]) {
        expect(() => column.mapToDriverValue(value)).toThrow(InvalidTypeIdError)
      }
    }
  )

  it('keep the value out of the error message', () => {
    const error = (() => {
      try {
        rows.id.mapToDriverValue('secret-looking-value')
      } catch (e) {
        return e as Error
      }
    })()
    expect(error).toBeInstanceOf(InvalidTypeIdError)
    expect(error?.message).not.toContain('secret-looking-value')
  })
})
