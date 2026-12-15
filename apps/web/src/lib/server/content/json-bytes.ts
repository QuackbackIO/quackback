/**
 * How much a value takes to store as JSON, worked out without building the
 * JSON: the check that has to pass before anything serialises a document
 * made from untrusted input.
 */

export interface JsonMeasure {
  /**
   * The bytes of `JSON.stringify(value)` in UTF-8, when that is within the
   * limit. Past the limit the count stops, at some figure above it.
   */
  bytes: number
  /** False when a string in the value holds a NUL or a surrogate with no partner, neither of which Postgres stores. */
  storable: boolean
}

/** Measure `value` as `JSON.stringify` would write it, reading no further than `limit` bytes need. */
export function measureJson(value: unknown, limit: number): JsonMeasure {
  const measure: JsonMeasure = { bytes: 0, storable: true }
  addValue(value, measure, limit)
  return measure
}

function addValue(value: unknown, measure: JsonMeasure, limit: number): void {
  if (measure.bytes > limit) return
  if (typeof value === 'string') {
    addString(value, measure, limit)
  } else if (typeof value === 'number') {
    measure.bytes += Number.isFinite(value) ? String(value).length : 4
  } else if (typeof value === 'boolean') {
    measure.bytes += value ? 4 : 5
  } else if (Array.isArray(value)) {
    // The brackets, and a comma between each two items.
    measure.bytes += 2 + Math.max(0, value.length - 1)
    for (const item of value) {
      if (measure.bytes > limit) return
      addValue(item, measure, limit)
    }
  } else if (value !== null && typeof value === 'object') {
    measure.bytes += 2
    let written = 0
    for (const [key, member] of Object.entries(value)) {
      if (measure.bytes > limit) return
      // JSON leaves out a member with no value.
      if (member === undefined || typeof member === 'function') continue
      // The comma before it and the colon after its name.
      measure.bytes += (written++ > 0 ? 1 : 0) + 1
      addString(key, measure, limit)
      addValue(member, measure, limit)
    }
  } else {
    // null, and what JSON writes as null inside an array.
    measure.bytes += 4
  }
}

function addString(text: string, measure: JsonMeasure, limit: number): void {
  let bytes = measure.bytes + 2
  for (let i = 0; i < text.length && bytes <= limit; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x20) {
      // \b \t \n \f \r have a two-character escape; the rest are written \u00XX.
      bytes += code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6
      if (code === 0) measure.storable = false
    } else if (code < 0x80) {
      bytes += code === 0x22 || code === 0x5c ? 2 : 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code < 0xd800 || code > 0xdfff) {
      bytes += 3
    } else {
      const next = text.charCodeAt(i + 1)
      if (code < 0xdc00 && next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i++
      } else {
        // A surrogate with no partner is written as a \uXXXX escape.
        bytes += 6
        measure.storable = false
      }
    }
  }
  measure.bytes = bytes
}
