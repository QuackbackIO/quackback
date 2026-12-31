/**
 * Importing monitors from a CSV or JSON file (`lib/shared/status-monitor-import.ts`
 * has the columns).
 *
 * Every row is checked the way New monitor checks it
 * (`resolveMonitorSettings` against the plan and the locations), plus: a
 * name used by another row or by a live monitor is refused, so importing the
 * same file twice creates nothing the second time. The whole file is then
 * checked against the plan: checked monitors (`maxStatusMonitors`) and lines
 * on the public page (`maxStatusComponents`).
 *
 * A dry run stops there. Otherwise nothing is created unless every row and
 * the limits pass; then the missing groups are created and each monitor is
 * created as New monitor creates it (`createStatusComponent`, which checks
 * the monitor limit again under its own lock). A failure part way, such as a
 * limit reached by someone else meanwhile, stops the import and reports how
 * many were created.
 */
import Papa from 'papaparse'
import type { StatusComponentGroupId } from '@quackback/ids'
import { db, statusComponentGroups, statusComponents } from '@/lib/server/db'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { statusMonitorLimitError } from '@/lib/server/domains/settings/status-monitor-limits'
import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { ValidationError } from '@/lib/shared/errors'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import {
  MAX_MONITOR_IMPORT_ROWS,
  MONITOR_IMPORT_TYPES,
  type MonitorImportInput,
  type MonitorImportResult,
  type MonitorImportRow,
} from '@/lib/shared/status-monitor-import'
import { createStatusComponentGroup } from './status.components'
import { NEW_MONITOR_SETTINGS, resolveMonitorSettings } from './status.monitor-config'
import {
  singleDatabaseSourceRegistry,
  type MonitorSource,
  type MonitorSourceRegistry,
} from './status.monitor-sources'
import { createStatusComponent } from './status.monitors'

const log = logger.child({ component: 'status-monitor-import' })

type RawRow = Record<string, unknown>

export interface MonitorImportDeps {
  limits?: () => Promise<TierLimits>
  registry?: MonitorSourceRegistry
}

/** A column name as compared: lower case, spaces and dashes as underscores. */
function columnKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
}

function text(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

/** The file's rows, each with its row number, or what stops it being read. */
export function parseMonitorImport(input: Pick<MonitorImportInput, 'format' | 'content'>): {
  rows: Array<{ row: number; fields: Record<string, string> }>
  error: string | null
} {
  let records: RawRow[]
  let firstRow: number
  if (input.format === 'csv') {
    const parsed = Papa.parse<RawRow>(input.content.replace(/^﻿/, ''), {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: columnKey,
    })
    const fatal = parsed.errors.find((e) => e.type === 'Quotes')
    if (fatal) return { rows: [], error: `The CSV file could not be read: ${fatal.message}.` }
    records = parsed.data
    firstRow = 2
  } else {
    let json: unknown
    try {
      json = JSON.parse(input.content)
    } catch {
      return { rows: [], error: 'The JSON file could not be read.' }
    }
    const list = Array.isArray(json) ? json : (json as { monitors?: unknown } | null)?.monitors
    if (!Array.isArray(list)) {
      return {
        rows: [],
        error: 'The JSON file must be a list of monitors, or { "monitors": [...] }.',
      }
    }
    records = list.map((item) =>
      item !== null && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).map(([k, v]) => [columnKey(k), v]))
        : {}
    )
    firstRow = 1
  }
  if (records.length === 0) return { rows: [], error: 'The file has no monitors in it.' }
  if (records.length > MAX_MONITOR_IMPORT_ROWS) {
    return {
      rows: [],
      error: `Import at most ${MAX_MONITOR_IMPORT_ROWS} monitors at a time; this file has ${records.length}.`,
    }
  }
  return {
    rows: records.map((record, i) => ({
      row: firstRow + i,
      fields: Object.fromEntries(Object.entries(record).map(([k, v]) => [k, text(v)])),
    })),
    error: null,
  }
}

interface PlannedRow {
  report: MonitorImportRow
  settings: MonitorSettingsInput
  publicName: string | null
}

/** One row's monitor settings, or what is wrong with it. */
function settingsOf(fields: Record<string, string>): {
  type: string
  settings: MonitorSettingsInput
  errors: string[]
} {
  const errors: string[] = []
  const target = fields.url || ''
  const rawType = (fields.type || (target ? 'http' : 'manual')).toLowerCase()
  const type = rawType === 'https' ? 'http' : rawType
  if (!(MONITOR_IMPORT_TYPES as readonly string[]).includes(type)) {
    errors.push(
      type === 'heartbeat' || type === 'inbound'
        ? 'Create Heartbeat and Inbound alert monitors from New monitor, so their URL can be shown.'
        : `Type ${fields.type} is not one of ${MONITOR_IMPORT_TYPES.join(', ')}.`
    )
    return { type, settings: {}, errors }
  }
  const settings: MonitorSettingsInput = {
    checkType: type as MonitorSettingsInput['checkType'],
  }

  const visibility = (fields.visibility || 'everyone').toLowerCase()
  if (visibility === 'everyone' || visibility === 'hidden') settings.visibility = visibility
  else errors.push('Visibility must be everyone or hidden.')

  if (fields.interval) {
    const seconds = Number(fields.interval)
    if (!Number.isInteger(seconds) || seconds < 1) {
      errors.push('Interval must be a whole number of seconds.')
    } else if (type !== 'manual') {
      settings.intervalSeconds = seconds
    }
  }
  if (fields.keyword && type !== 'keyword') errors.push('Only a keyword monitor has a keyword.')

  if (type === 'manual') {
    if (target) errors.push('A manual monitor has no URL.')
  } else if (!target) {
    errors.push(type === 'port' ? 'Enter host:port in url.' : 'Enter the URL or host in url.')
  } else if (type === 'http' || type === 'keyword') {
    settings.check = { url: target }
    if (type === 'keyword') {
      if (fields.keyword) settings.check.keyword = { text: fields.keyword, mode: 'present' }
      else errors.push('A keyword monitor needs a keyword.')
    }
  } else if (type === 'port') {
    const match = /^(.+):(\d{1,5})$/.exec(target)
    const port = match ? Number(match[2]) : NaN
    if (!match || port < 1 || port > 65_535)
      errors.push('Enter host:port in url, such as example.com:443.')
    else settings.check = { host: match[1].replace(/^\[|\]$/g, ''), port }
  } else {
    settings.check = { host: target, recordType: 'A' }
  }
  return { type, settings, errors }
}

/** Live monitors' names, lower case, and existing groups by lower-case name. */
async function readExisting(): Promise<{
  names: Set<string>
  groups: Map<string, StatusComponentGroupId>
  checked: number
  publicLines: number
}> {
  const [components, groups] = await Promise.all([
    db
      .select({
        name: statusComponents.name,
        checkType: statusComponents.checkType,
        visibility: statusComponents.visibility,
      })
      .from(statusComponents)
      .where(componentReadFilter('team')),
    db
      .select({ id: statusComponentGroups.id, name: statusComponentGroups.name })
      .from(statusComponentGroups),
  ])
  return {
    names: new Set(components.map((c) => c.name.trim().toLowerCase())),
    groups: new Map(groups.map((g) => [g.name.trim().toLowerCase(), g.id])),
    checked: components.filter((c) => c.checkType !== 'manual').length,
    publicLines: components.filter((c) => c.visibility !== 'hidden').length,
  }
}

/**
 * Check a file and, unless it is a dry run, create its monitors. Never
 * throws for what is wrong with the file: that comes back in the result.
 */
export async function importStatusMonitors(
  input: MonitorImportInput,
  deps: MonitorImportDeps = {}
): Promise<MonitorImportResult> {
  const dryRun = input.dryRun ?? false
  const parsed = parseMonitorImport(input)
  if (parsed.error) return { dryRun, rows: [], errors: [parsed.error], created: 0 }

  const [limits, sources, existing] = await Promise.all([
    (deps.limits ?? (() => getTierLimits()))(),
    (deps.registry ?? singleDatabaseSourceRegistry).listSources() as Promise<MonitorSource[]>,
    readExisting(),
  ])

  const seen = new Set<string>()
  const planned: PlannedRow[] = parsed.rows.map(({ row, fields }) => {
    const name = fields.name ?? ''
    const { type, settings, errors } = settingsOf(fields)
    const key = name.toLowerCase()
    if (!name) errors.unshift('Enter a name.')
    else if (name.length > 200) errors.unshift('The name is longer than 200 characters.')
    else if (existing.names.has(key)) errors.unshift('A monitor with this name already exists.')
    else if (seen.has(key)) errors.unshift('Another row has this name.')
    if (name) seen.add(key)

    const publicName = fields.public_name || null
    if (publicName && publicName.length > 200) {
      errors.push('The public name is longer than 200 characters.')
    }
    if (errors.length === 0) {
      try {
        resolveMonitorSettings(
          NEW_MONITOR_SETTINGS,
          { ...settings, publicName },
          { limits, sources, storedSecrets: null }
        )
      } catch (err) {
        if (!(err instanceof ValidationError)) throw err
        errors.push(err.message)
      }
    }
    const group = fields.group || null
    if (group && group.length > 200) errors.push('The group name is longer than 200 characters.')
    const groupKey = group?.toLowerCase() ?? null
    const newGroup = groupKey !== null && !existing.groups.has(groupKey)
    return {
      report: {
        row,
        name,
        type,
        target: fields.url || null,
        intervalSeconds: settings.intervalSeconds ?? null,
        group,
        newGroup,
        visibility: settings.visibility === 'hidden' ? 'hidden' : 'everyone',
        errors,
      },
      settings,
      publicName,
    }
  })

  const errors: string[] = []
  const checked = planned.filter((p) => p.settings.checkType && p.settings.checkType !== 'manual')
  if (checked.length > 0) {
    const limitError = statusMonitorLimitError(existing.checked + checked.length - 1, limits)
    if (limitError) {
      const room = Math.max(0, (limits.maxStatusMonitors ?? 0) - existing.checked)
      errors.push(
        limits.maxStatusMonitors === 0
          ? limitError.message
          : `Your plan has room for ${room} more checked monitors; this file has ${checked.length}.`
      )
    }
  }
  const visible = planned.filter((p) => p.report.visibility !== 'hidden').length
  const maxLines = limits.maxStatusComponents
  if (maxLines !== null && visible > 0 && existing.publicLines + visible > maxLines) {
    errors.push(
      `Your plan shows at most ${maxLines} monitors on the status page; this file adds ${visible} to ${existing.publicLines}.`
    )
  }

  const rows = planned.map((p) => p.report)
  const valid = errors.length === 0 && rows.every((r) => r.errors.length === 0)
  if (dryRun || !valid) return { dryRun, rows, errors, created: 0 }

  let created = 0
  try {
    const groupIds = new Map(existing.groups)
    for (const p of planned) {
      const key = p.report.group?.toLowerCase()
      if (!key || groupIds.has(key)) continue
      const group = await createStatusComponentGroup({ name: p.report.group! })
      groupIds.set(key, group.id)
    }
    for (const p of planned) {
      await createStatusComponent(
        {
          name: p.report.name,
          groupId: p.report.group ? (groupIds.get(p.report.group.toLowerCase()) ?? null) : null,
          monitor: { ...p.settings, publicName: p.publicName },
        },
        deps
      )
      created++
    }
  } catch (err) {
    log.warn({ err, created }, 'monitor import stopped part way')
    const reason = err instanceof Error && 'code' in err ? err.message : 'Something went wrong.'
    return {
      dryRun,
      rows,
      errors: [`The import stopped after ${created} monitors: ${reason}`],
      created,
    }
  }
  return { dryRun, rows, errors: [], created }
}
