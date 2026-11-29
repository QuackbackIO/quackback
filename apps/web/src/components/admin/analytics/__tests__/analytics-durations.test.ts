import { describe, expect, it } from 'vitest'
import { formatAxisMinutes, formatResponseTime, responseBucketLabel } from '../analytics-constants'

describe('formatResponseTime', () => {
  it('reads as before in English', () => {
    expect(formatResponseTime(null, 'en')).toBe('-')
    expect(formatResponseTime(0.4, 'en')).toBe('<1m')
    expect(formatResponseTime(45, 'en')).toBe('45m')
    expect(formatResponseTime(120, 'en')).toBe('2h')
    expect(formatResponseTime(135, 'en')).toBe('2h 15m')
    expect(formatResponseTime(2160, 'en')).toBe('1.5d')
  })

  it("uses the page language's units and decimal mark", () => {
    expect(formatResponseTime(45, 'de')).toBe('45 Min.')
    expect(formatResponseTime(2160, 'de')).toBe('1,5 T')
    expect(formatAxisMinutes(120, 'de')).toBe('2 Std.')
  })
})

describe('responseBucketLabel', () => {
  it("keeps the server's label in English", () => {
    expect(responseBucketLabel('5–30m', 1, 'en')).toBe('5–30m')
  })

  it('words each bucket in the page language', () => {
    expect(responseBucketLabel('<5m', 0, 'de')).toBe('<5 Min.')
    expect(responseBucketLabel('1–4h', 3, 'de')).toBe('1–4 Std.')
    expect(responseBucketLabel('>3d', 6, 'de')).toBe('>3 T')
  })

  it('keeps the label of a bucket it does not know', () => {
    expect(responseBucketLabel('later', 9, 'de')).toBe('later')
  })
})
