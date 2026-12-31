/**
 * Why the CSV import endpoint (`POST /api/import`) refused a file. The JSON
 * answer carries the code beside its English `error`, so the admin page can
 * word the refusal in the teammate's language while API clients keep the
 * sentence.
 */
export type ImportRefusalCode =
  | 'NOT_ALLOWED'
  | 'TOO_LARGE'
  | 'REQUEST_TOO_LARGE'
  | 'NO_FILE'
  | 'NOT_CSV'
  | 'BOARD_ID_INVALID'
  | 'BOARD_NOT_FOUND'
  | 'NO_BOARDS'
  | 'UNREADABLE'
  | 'MISSING_COLUMNS'
  | 'EMPTY'
  | 'TOO_MANY_ROWS'

export interface ImportRefusal {
  error: string
  code: ImportRefusalCode
  /** The missing column names (MISSING_COLUMNS) or the row limit (TOO_MANY_ROWS). */
  columns?: string[]
  maxRows?: number
  /** The CSV parser's own words for an UNREADABLE file. */
  detail?: string
}
