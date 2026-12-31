import { describe, expect, it } from 'vitest'
import { budgetValue, budgetVerdict, kb, updateTarget } from './transfer-size'

describe('transfer size budgets', () => {
  it('accepts the last byte within a fractional ceiling and fails on the next byte', () => {
    const allowed = 399 * 1.02
    const lastByte = Math.floor(allowed * 1024)
    expect(budgetVerdict('jsKB', kb(lastByte), 399, allowed)).toBe('at')
    expect(budgetVerdict('jsKB', kb(lastByte + 1), 399, allowed)).toBe('over')
  })

  it('only suggests a lower target when --update would write one', () => {
    expect(budgetVerdict('jsKB', kb(408_550), 399, 406.98)).toBe('at')
    expect(budgetVerdict('jsKB', kb(408_480), 399, 406.98)).toBe('at')
    expect(budgetVerdict('jsKB', kb(408_473), 399, 406.98)).toBe('under')
    expect(budgetVerdict('dbQueries', 7, 8, 8)).toBe('under')
    expect(budgetVerdict('dbQueries', 9, 8, 8)).toBe('over')
  })

  it('rounds sizes only for the checked-in ceiling, leaving count metrics alone', () => {
    const value = kb(416_737)
    expect(value).toBeLessThan(406.98)
    expect(budgetValue('jsKB', value)).toBe(407)
    expect(budgetValue('htmlKB', value)).toBe(407)
    expect(budgetValue('htmlTransferKB', value)).toBe(407)
    expect(budgetValue('dbQueries', 8)).toBe(8)
  })

  it('does not fail the same measurement immediately after an update with no tolerance', () => {
    for (const bytes of [1, 1024, 1025, 22_569, 408_473, 408_474, 416_737]) {
      const measured = kb(bytes)
      const written = budgetValue('htmlTransferKB', measured)
      expect(budgetVerdict('htmlTransferKB', measured, written, written)).toBe('at')
      expect(written - measured).toBeLessThan(0.1)
    }
  })

  it('only suggests a lower ceiling if the repeated run can be written', () => {
    const varied = { peak: 399.4, tolerance: 0.02 }
    expect(updateTarget('jsKB', 398.85, varied)).toBe(399.4)
    expect(budgetVerdict('jsKB', 398.85, 399, 406.98, varied)).toBe('at')
    expect(budgetVerdict('jsKB', 398.85, 400, 408, varied)).toBe('under')
    const skipped = { peak: 8, tolerance: undefined }
    expect(updateTarget('dbQueries', 7, skipped)).toBeNull()
    expect(budgetVerdict('dbQueries', 7, 10, 10, skipped)).toBe('at')
    expect(budgetVerdict('dbQueries', 7, 5, 5, skipped)).toBe('over')
  })

  it('detects an overage even when rounding to a tenth would hide it', () => {
    expect(kb(1024)).toBe(1)
    expect(budgetVerdict('jsKB', kb(1025), 1, 1)).toBe('over')
  })

  it('fails a render overage regardless of which repeat went first', () => {
    for (const first of [118, 141]) {
      const varied = { peak: 141, tolerance: 0.1 }
      expect(budgetVerdict('componentRenders', first, 116, 116 * 1.1, varied)).toBe('over')
    }
  })

  it('compares all bytes of a later peak against the allowed size', () => {
    const allowed = 399 * 1.02
    const lastByte = Math.floor(allowed * 1024)
    const first = kb(lastByte - 1)
    const within = { peak: kb(lastByte), tolerance: 0.02 }
    expect(budgetVerdict('jsKB', first, 399, allowed, within)).toBe('at')
    expect(budgetVerdict('jsKB', first, 399, allowed, { ...within, peak: kb(lastByte + 1) })).toBe(
      'over'
    )
  })

  it('checks a late count overage even if --update skips the unstable metric', () => {
    const varied = { peak: 8, tolerance: undefined }
    expect(budgetVerdict('dbQueries', 7, 7, 7, varied)).toBe('over')
    expect(updateTarget('dbQueries', 7, varied)).toBeNull()
  })
})
