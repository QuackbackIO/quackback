import Papa from 'papaparse'
import { decode, parseFileJson } from '../files'
import { Problem, object } from '../result'
import { safeImportLabel } from './report'
import { normalize } from './mapping'
import type { Input } from './input'

export type Cells = Record<string, string>
export interface Row {
  n: number
  line?: number
  cells: Cells
  malformed: boolean
}
export interface Table {
  file: string
  headers: string[]
  keys: string[]
  rows: Row[]
}
export const tabular = /\.(?:csv|tsv|json|jsonl|ndjson)$/i
const maxRows = 100000
// A short CSV full of empty cells can expand into millions of properties.
// Bound that cost across the entire export as well as each table.
export class TableBudget {
  remaining = 1500000
  use(n: number) {
    this.remaining -= n
    if (this.remaining < 0)
      throw new Problem(
        'incomplete_scan',
        'The selection exceeds 1,500,000 cells. Split it into smaller batches.',
        11
      )
  }
}

export function* textLines(text: string) {
  let start = 0
  while (start < text.length) {
    const end = text.indexOf('\n', start)
    if (end === -1) {
      yield text.slice(start)
      break
    }
    yield text.slice(start, end)
    start = end + 1
  }
}

export function textFile(input: Input, name: string) {
  try {
    const value = decode(input.files.get(name)!)
    if (value.includes('\0')) throw new Error()
    return value
  } catch {
    throw new Problem(
      'invalid_encoding',
      'An input file is not UTF-8 text. Convert the original to UTF-8 and try again.'
    )
  }
}

function validate(headers: string[]): string[] {
  if (headers.length > 256 || headers.some((h) => h.length > 256))
    throw new Problem(
      'invalid_columns',
      'Use at most 256 columns with names of up to 256 characters.'
    )
  const keys = headers.map(normalize)
  if (keys.some((k) => !k) || new Set(keys).size !== keys.length)
    throw new Problem(
      'invalid_columns',
      'Column names must be non-empty and unique after normalisation. Use at most 256 columns.'
    )
  return keys
}

// Papa's cursor is just after a parsed record. Its span can start with
// skipped empty records and can contain newlines inside quoted fields.
// Walk each span once. Keep the physical line separate from the row number.
function csvLines(text: string) {
  let cursor = 0
  let line = 1
  return (end: number, separator: string) => {
    // With skipEmptyLines, only an empty field (including "") is skipped.
    while (cursor < end && separator) {
      if (text.startsWith(separator, cursor)) cursor += separator.length
      else if (text.startsWith('""' + separator, cursor)) cursor += 2 + separator.length
      else break
      if (separator === '\r' && text[cursor] === '\n') cursor++
      line++
    }
    // Papa picks one separator per file. A different line ending on a
    // blank line can become part of the next record's first field.
    const start = line
    let first: number | undefined
    for (; cursor < end; cursor++) {
      if (text[cursor] === '\r') {
        if (text[cursor + 1] === '\n') cursor++
        line++
      } else if (text[cursor] === '\n') line++
      else first ??= line
    }
    return first ?? start
  }
}

function csv(file: string, text: string, budget: number, cost: TableBudget): Table {
  // Count UTF-8 bytes between physical line breaks. CSV allows CR, LF or CRLF.
  let start = 0
  let lineNumber = 1
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n' && text[i] !== '\r') continue
    if (Buffer.byteLength(text.slice(start, i)) > 1024 * 1024) {
      const name = safeImportLabel(file)
      throw new Problem(
        'incomplete_scan',
        `Line ${lineNumber} in ${name} exceeds 1 MiB. The scan stopped without results.`,
        11,
        {
          issueCode: 'line_too_long',
          file: name,
          line: lineNumber,
          retryable: false,
          hint: 'Keep the original file. In a copy, fix any missing line breaks. If the line is valid, ask the data owner before shortening it. Removed text will be missing from the import. Check the copy again.',
        }
      )
    }
    if (text[i] === '\r' && text[i + 1] === '\n') i++
    lineNumber++
    start = i + 1
  }
  const rows: Row[] = []
  let headers: string[] = [],
    keys: string[] = [],
    n = 0
  const startLine = csvLines(text)
  Papa.parse<string[]>(text, {
    delimiter: /\.tsv$/i.test(file) ? '\t' : '',
    delimitersToGuess: [',', '\t', ';', '|'],
    skipEmptyLines: true,
    step({ data, errors, meta }) {
      const line = startLine(meta.cursor, meta.linebreak)
      n++
      if (n > budget + 1)
        throw new Problem(
          'incomplete_scan',
          'The selection exceeds 100,000 rows. Split it into smaller files.',
          11
        )
      if (n === 1) {
        // A single column has no separator to detect. Papa falls back to
        // commas, so continue to field validation unless parsing itself failed.
        if (errors.some((e) => e.code !== 'UndetectableDelimiter' || data.length !== 1))
          throw new Problem('invalid_csv', 'The CSV header could not be parsed.')
        headers = data.map((c) => c.trim())
        keys = validate(headers)
      } else {
        cost.use(Math.max(data.length, keys.length))
        const cells: Cells = Object.create(null)
        keys.forEach((key, i) => (cells[key] = data[i]?.trim() ?? ''))
        rows.push({ n, line, cells, malformed: errors.length > 0 || data.length !== keys.length })
      }
    },
  })
  return { file, headers, keys, rows }
}

function json(file: string, text: string, budget: number, cost: TableBudget): Table {
  const lines = /\.(?:jsonl|ndjson)$/i.test(file)
  const rows: Row[] = []
  const fields = new Set<string>()
  const add = (value: unknown, n: number) => {
    if (rows.length >= budget)
      throw new Problem(
        'incomplete_scan',
        'The selection exceeds 100,000 rows. Split it into smaller files.',
        11
      )
    const cells: Cells = Object.create(null)
    let malformed = !object(value)
    if (object(value))
      for (const [k, v] of Object.entries(value)) {
        cost.use(1)
        if (k.length > 256)
          throw new Problem('invalid_columns', 'Column names may have up to 256 characters.')
        fields.add(k)
        if (fields.size > 256)
          throw new Problem('invalid_columns', 'Expected at most 256 fields in each table.')
        if (
          (v != null && typeof v === 'object') ||
          (typeof v === 'number' && !Number.isSafeInteger(v) && Number.isInteger(v))
        )
          malformed = true
        else cells[normalize(k)] = String(v ?? '').trim()
      }
    rows.push({ n, cells, malformed })
  }
  try {
    if (lines) {
      let i = 0
      for (const str of textLines(text)) {
        i++
        if (str.trim()) add(parseFileJson(str), i)
      }
    } else {
      const value: unknown = parseFileJson(text)
      if (!Array.isArray(value))
        throw new Problem(
          'invalid_json',
          'Expected an array of flat records or a JSON Lines export.'
        )
      value.forEach((v, i) => add(v, i + 1))
    }
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem('invalid_json', 'The input contains invalid JSON.')
  }
  const headers = [...fields]
  return { file, headers, keys: validate(headers), rows }
}

export function readTable(
  input: Input,
  name: string,
  budget = maxRows,
  cost = new TableBudget()
): Table {
  const text = textFile(input, name)
  return /\.(?:csv|tsv)$/i.test(name)
    ? csv(name, text, budget, cost)
    : json(name, text, budget, cost)
}
export function readTables(input: Input, names: string[]) {
  let budget = maxRows
  const cost = new TableBudget()
  return names.map((file) => {
    const table = readTable(input, file, budget, cost)
    budget -= table.rows.length
    return table
  })
}
