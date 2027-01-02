import { describe, it, expect } from 'vitest'
import { generateId } from '@quackback/ids'
import { Route } from '../admin/inbox'

const options = (
  Route as unknown as {
    options: {
      loaderDeps?: unknown
      loader?: unknown
      validateSearch?: (search: Record<string, unknown>) => Record<string, unknown>
    }
  }
).options

describe('inbox route shape', () => {
  it('has no loaderDeps so selection/filter changes never re-run the loader', () => {
    expect(options.loaderDeps).toBeUndefined()
    expect(typeof options.loader).toBe('function')
  })

  it('keeps typed ticket rules alongside workspace date chips in the URL', () => {
    const dates = [
      {
        field: 'ticket_field',
        ticketTypeId: generateId('ticket_type'),
        key: 'tree',
        operator: 'eq',
        value: 'Oak',
      },
      { field: 'attribute', key: 'due', operator: 'before', value: 0 },
    ]
    expect(options.validateSearch?.({ dates }).dates).toEqual(dates)
    expect(
      options.validateSearch?.({ dates: [{ ...dates[0], ticketTypeId: 'bad' }] }).dates
    ).toBeUndefined()
  })

  it('normalizes the legacy ?c= alias to ?i= for loader and component alike', () => {
    const id = generateId('conversation')
    expect(options.validateSearch?.({ c: id }).i).toBe(id)
  })

  it('keeps date rules from the address and drops anything else', () => {
    const due = (operator: string, value?: unknown) => ({
      field: 'attribute',
      key: 'due',
      operator,
      value,
    })
    const read = (dates: unknown) => options.validateSearch?.({ dates }).dates
    const good = [due('before', 0), due('on', '2026-01-02'), due('is_empty')]
    expect(read(good)).toEqual(good)
    for (const bad of [
      'due',
      [],
      [null],
      [due('contains', 'x')],
      [due('before', 1.5)],
      [due('on', 'today')],
      [due('on')],
      [{ ...due('on', 0), field: 'priority' }],
      [due('on', 0), due('nope', 0)],
    ]) {
      expect(read(bad)).toBeUndefined()
    }
  })
})
