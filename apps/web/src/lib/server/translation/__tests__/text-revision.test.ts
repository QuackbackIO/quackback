import { describe, it, expect } from 'vitest'
import { PgDialect, pgTable, integer, text } from 'drizzle-orm/pg-core'
import { nextTextRevision, sourceTextOf, touchesTranslatedText } from '../text-revision'

const items = pgTable('items', {
  textRevision: integer('text_revision').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  content: text('content').notNull(),
})
const noDescription = pgTable('entries', {
  textRevision: integer('text_revision').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
})

const render = (q: Parameters<PgDialect['sqlToQuery']>[0]) => new PgDialect().sqlToQuery(q)

describe('nextTextRevision', () => {
  it('keeps the revision when no translated text is written', () => {
    expect(render(nextTextRevision(items, {})).sql).toBe('"items"."text_revision"')
  })

  it('bumps the revision only when a written field really changes', () => {
    const q = render(nextTextRevision(items, { title: 'New', content: 'Body' }))
    expect(q.sql).toBe(
      'CASE WHEN ("items"."title" IS DISTINCT FROM $1 or "items"."content" IS DISTINCT FROM $2) THEN "items"."text_revision" + 1 ELSE "items"."text_revision" END'
    )
    expect(q.params).toEqual(['New', 'Body'])
  })

  it('ignores a description on an item without one', () => {
    const q = render(nextTextRevision(noDescription, { description: 'x' }))
    expect(q.sql).toBe('"entries"."text_revision"')
  })
})

describe('sourceTextOf / touchesTranslatedText', () => {
  it('reads a missing description as null', () => {
    expect(sourceTextOf({ title: 'T', content: 'C' })).toEqual({
      title: 'T',
      description: null,
      content: 'C',
    })
  })

  it('counts any text field, and nothing else', () => {
    expect(touchesTranslatedText({ contentJson: {} })).toBe(true)
    expect(touchesTranslatedText({})).toBe(false)
  })
})
