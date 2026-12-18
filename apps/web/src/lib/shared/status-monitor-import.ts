/**
 * Importing monitors from a CSV or JSON file: the columns, the request and
 * the result, shared by the admin dialog, the server function and the REST
 * API. The file is read and checked on the server (status.monitor-import.ts).
 *
 * Columns (CSV headers or JSON keys; case, spaces and dashes do not matter):
 * - `name` (required): the Friendly name.
 * - `type`: manual, http, keyword, port or dns. Left empty, a row with a URL
 *   is http and one without is manual. Heartbeat and Inbound alert monitors
 *   are created from New monitor, which shows their URL once.
 * - `url`: the URL (http, keyword), `host:port` (port) or the name (dns).
 * - `interval`: the monitoring interval in seconds.
 * - `keyword`: the text a keyword monitor looks for.
 * - `group`: a group name; a missing group is created.
 * - `public_name`: the name on the status page.
 * - `visibility`: everyone (default) or hidden.
 */
import { z } from 'zod'

export const MONITOR_IMPORT_COLUMNS = [
  'name',
  'type',
  'url',
  'interval',
  'keyword',
  'group',
  'public_name',
  'visibility',
] as const

export const MONITOR_IMPORT_TYPES = ['manual', 'http', 'keyword', 'port', 'dns'] as const

/** The most rows one import takes. */
export const MAX_MONITOR_IMPORT_ROWS = 200
/** The largest file one import takes, in characters. */
export const MAX_MONITOR_IMPORT_CHARS = 256 * 1024

export const monitorImportSchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z.string().min(1).max(MAX_MONITOR_IMPORT_CHARS),
  /** Check every row and the plan limits, and create nothing. */
  dryRun: z.boolean().optional(),
})

export type MonitorImportInput = z.infer<typeof monitorImportSchema>

export interface MonitorImportRow {
  /** The row's number in the file: its line in a CSV (after the header, 2 is the first), its index + 1 in JSON. */
  row: number
  name: string
  type: string
  target: string | null
  intervalSeconds: number | null
  group: string | null
  /** Whether the group is created by this import. */
  newGroup: boolean
  visibility: 'everyone' | 'hidden'
  /** What is wrong with the row, in words; empty when it can be created. */
  errors: string[]
}

export interface MonitorImportResult {
  dryRun: boolean
  rows: MonitorImportRow[]
  /** What stops the whole file, in words: unreadable, too many rows, over a plan limit. */
  errors: string[]
  /** Monitors created; 0 on a dry run or when anything was wrong. */
  created: number
}

/** A template with one row of each type. */
export const MONITOR_IMPORT_CSV_TEMPLATE = [
  MONITOR_IMPORT_COLUMNS.join(','),
  'Website,http,https://example.com,60,,Web,Website,everyone',
  'Sign in page,keyword,https://example.com/login,300,Sign in,Web,,everyone',
  'Database,port,db.example.com:5432,120,,Infrastructure,,hidden',
  'DNS,dns,example.com,300,,Infrastructure,,everyone',
  'Support desk,manual,,,,,,everyone',
].join('\n')
