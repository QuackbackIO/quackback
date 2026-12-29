import { type Input } from './input'
import { type Result, sanitize } from '../result'
import catalog from './catalog.json'

const planningLabels = {
  blocked: 'Blocked',
  inventory_only: 'Inventory only',
  needs_mapping: 'Mapping required',
  needs_review: 'Review required',
  ready: 'Ready for server review',
}
export type PlanningStatus = keyof typeof planningLabels

function metricLabel(key: string) {
  if (key === 'changelog_entry_translations') return 'Changelog translations'
  if (key === 'kb_articles') return 'Help articles'
  return key
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\b(ids?|api|html|urls?)\b/g, (word) => word.toUpperCase().replace(/S$/, 's'))
    .replace(/^[a-z]/, (letter) => letter.toUpperCase())
}

export interface Location {
  file?: string
  row?: number
  line?: number
  field?: string
}
interface Issue extends Location {
  severity: 'warning' | 'error' | 'incomplete'
  code: string
  message: string
}

function issueHint({ line, row, message }: Issue): string {
  if (line && row) {
    const note = line === row ? '' : ' A quoted field can span several lines.'
    return `In a text editor, go to line ${line}. ${message} This is row ${row}. The CLI counts the header and skips empty rows.${note}`
  }
  if (line) return `Check line ${line}. ${message}`
  if (row) return `Check row ${row}. ${message}`
  return message
}

export type Post = {
  source_id?: string
  title: string
  content: string
  author_name?: string
  author_email?: string
  board?: string
  status?: string
  tags?: string
  created_at?: string
  vote_count?: number
}
export interface Article {
  source_id: string
  title: string
  content: string
  path: string
  links: Array<{ url: string; target: string }>
  locale?: string
}
export type Omission = { folder: string; pages: number } | { file: string; reasons: string[] }

export function omissionLines(omissions: Omission[]) {
  return omissions.map((item) =>
    'folder' in item
      ? `  ${item.folder}/ · ${item.pages} ${item.pages === 1 ? 'page' : 'pages'}`
      : `  ${item.file} · ${item.reasons.join(', ')}`
  )
}

export interface Mapping {
  version: 1
  source: string
  columns: Record<string, string>
  targetBoardId?: string | null
  targetCategoryId?: string | null
  authorId?: string | null
  statuses?: Record<string, string>
  boards?: Record<string, string>
  votes?: 'counts_only' | 'individual' | 'none'
  visibility?: 'private' | 'public'
}

export function safeImportLabel(value: string): string {
  return sanitize(value)
    .replace(/[^\s/\\]+@[^\s/\\]+/g, '[address]')
    .replace(/\bqb_[A-Za-z0-9_-]{8,}/g, '[credential]')
    .slice(0, 250)
}
const MAX_ISSUES = 100

export class Scan {
  readonly inventory: Record<string, number> = Object.create(null)
  readonly coverage: Record<string, string | number | boolean> = {}
  readonly mappings: Record<string, string> = Object.create(null)
  readonly issues: Issue[] = []
  readonly counts: Record<string, number> = Object.create(null)
  relatedTables = 0
  relatedRecords = 0
  readonly posts: Post[] = []
  readonly articles: Article[] = []
  readonly omissions: Omission[] = []
  readonly sourceDrafts: string[] = []
  readonly statuses = new Set<string>()
  readonly boards = new Set<string>()
  // Count each primary item only once, even with several missing fields.
  private readonly items = new Map<string, 'ready' | 'review' | 'blocked'>()
  unit = 'records'
  errors = 0
  warnings = 0
  incomplete = 0
  constructor(
    readonly input: Input,
    public type: string,
    readonly explicit: boolean
  ) {
    this.inventory.files = input.files.size
    this.inventory.bytes = input.bytes
    if (input.skipped) this.coverage.ignoredPaths = input.skipped
    if (input.archived) this.coverage.archive = true
  }
  count(key: string, n = 1) {
    this.inventory[key] = (this.inventory[key] ?? 0) + n
  }
  item(id: string) {
    if (!this.items.has(id)) this.items.set(id, 'ready')
  }
  issue(
    severity: Issue['severity'],
    code: string,
    message: string,
    loc: Location = {},
    item?: string
  ) {
    this.counts[code] = (this.counts[code] ?? 0) + 1
    if (severity === 'error') this.errors++
    else if (severity === 'incomplete') this.incomplete++
    else this.warnings++
    if (item && this.items.get(item) !== 'blocked')
      this.items.set(item, severity === 'warning' ? 'review' : 'blocked')
    // Keep the reason for the exit code visible even after 100 warnings.
    const firstBlocker =
      (severity === 'incomplete' && this.incomplete === 1) ||
      (severity === 'error' && this.errors === 1 && !this.incomplete)
    // Keep an example of a new issue even when one repeated warning fills
    // the report. Never evict the first location for the reason we stopped.
    if (this.issues.length >= MAX_ISSUES) {
      if (!firstBlocker && this.counts[code] !== 1) return
      const seen = new Set<string>()
      let duplicate = -1
      for (const [index, example] of this.issues.entries()) {
        if (seen.has(example.code)) duplicate = index
        seen.add(example.code)
      }
      if (duplicate === -1 && !firstBlocker) return
      this.issues.splice(duplicate, 1)
    }
    const issue = {
      severity,
      code,
      message,
      ...loc,
      ...(loc.file ? { file: safeImportLabel(loc.file) } : {}),
    }
    if (firstBlocker) this.issues.unshift(issue)
    else this.issues.push(issue)
  }
  get readiness() {
    let ready = 0,
      review = 0,
      blocked = 0
    for (const state of this.items.values()) {
      if (state === 'ready') ready++
      else if (state === 'review') review++
      else blocked++
    }
    return { unit: this.unit, ready, review, blocked }
  }
  get complete() {
    return !this.incomplete
  }
  get exit() {
    return this.incomplete ? 11 : this.errors ? 1 : 0
  }
  data() {
    return {
      source: {
        type: this.type,
        selection: this.explicit ? 'explicit' : 'detected',
        sha256: this.input.fingerprint,
      },
      inventory: this.inventory,
      readiness: this.readiness,
      ...(this.omissions.length ? { omissions: this.omissions } : {}),
      ...(this.sourceDrafts.length ? { sourceDrafts: this.sourceDrafts } : {}),
      coverage: this.coverage,
      mappings: this.mappings,
      issueCounts: this.counts,
      issues: this.issues,
      issuesTruncated: this.errors + this.incomplete + this.warnings > this.issues.length,
    }
  }
  result(verbose = false, planning?: PlanningStatus): Result {
    const { ready, review, blocked } = this.readiness
    const entries = (
      obj: Record<string, unknown>,
      kind: 'metric' | 'mapping' | 'issue' = 'metric'
    ) =>
      Object.entries(obj).map(([k, v]) => {
        const label =
          this.type === 'quackback' && kind === 'metric' && k === 'users'
            ? 'People (users.csv)'
            : safeImportLabel(kind === 'metric' ? metricLabel(k) : k)
        const value = typeof v === 'number' ? v.toLocaleString('en-US') : safeImportLabel(String(v))
        return `  ${label.padEnd(23)} ${kind === 'mapping' ? '→ ' : ''}${value}`
      })
    const source = catalog.find((item) => item.id === this.type)?.name ?? this.type
    const lines = [
      'Quackback · Import inspection',
      '',
      'Source    ' +
        source +
        (this.input.archived && !source.endsWith(' ZIP') ? ' (ZIP)' : '') +
        (this.explicit ? ' · selected' : ' · detected'),
      ...(planning ? ['Planning  ' + planningLabels[planning]] : []),
      '',
      'Discovered data',
      ...entries(this.inventory),
      '',
      'Readiness · ' + this.unit,
      `  ${ready} passed local checks · ${review} need review · ${blocked} blocked`,
    ]
    if (Object.keys(this.coverage).length) lines.push('', 'Coverage', ...entries(this.coverage))
    if (Object.keys(this.mappings).length)
      lines.push('', 'Column mappings', ...entries(this.mappings, 'mapping'))
    for (const file of this.sourceDrafts) lines.push('  Source draft · ' + file)
    if (this.omissions.length) lines.push('', 'Left out', ...omissionLines(this.omissions))
    if (this.issues.length) {
      lines.push('', 'Issues', ...entries(this.counts, 'issue'))
      const shown = this.issues.slice(0, verbose ? MAX_ISSUES : 5)
      for (const i of shown) {
        const location = [
          i.file,
          i.row ? 'row ' + i.row : '',
          i.line ? 'line ' + i.line : '',
          i.field,
        ]
          .filter(Boolean)
          .join(' · ')
        lines.push(
          `  ${i.severity === 'warning' ? '!' : '×'} ${location}${location ? ' — ' : ''}${i.message}`
        )
      }
      if (this.errors + this.incomplete + this.warnings > shown.length)
        lines.push('  Results are capped. Use --verbose or --json for up to 100 examples.')
    }
    lines.push('', 'Offline check. No uploads or workspace changes.')
    const first = this.issues[0]
    return {
      data: this.data(),
      meta: { complete: this.complete, uploaded: false, offline: true },
      exit: this.exit,
      error:
        this.exit && first
          ? {
              code: this.complete ? 'validation_failed' : 'incomplete_scan',
              message: this.complete
                ? `Fix ${this.errors} ${this.errors === 1 ? 'error' : 'errors'} before you plan the import.`
                : 'The CLI could not check the entire source.',
              issueCode: first.code,
              hint:
                issueHint(first) +
                (this.errors > 1 ? ' Review the Issues list and repeat the check.' : ''),
              retryable: false,
            }
          : undefined,
      human: lines.join('\n'),
    }
  }
}
