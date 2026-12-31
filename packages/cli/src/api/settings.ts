import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { writeJson } from '../files'
import { confirm } from '../prompt'
import { diffOption, outOption, yesOption, type Spec } from '../registry'
import {
  object,
  Problem,
  table,
  usage,
  type Options,
  type RecordData,
  type Result,
} from '../result'
import { isArea, settingsWriteScopes, settingsPermissions, type Area } from './settings-areas'
import { catalog } from './catalog'
import { inputReader, validate } from './inputs'
import { type Client, protocolError, uncertain } from './client'
import { configDir, privateDirectory } from './profiles'
import { connectForRead } from './identity'
import { isId, requireId } from './types'
import { readArtifact, target, type Target } from './plans'

const planKind = 'quackback.settings'
const receiptKind = 'quackback.settings.receipt'
const permission = 'Varies by area. See settings describe <area>'
const scope =
  'write:settings (+ write:article for help_center, write:changelog for changelog, write:feedback for status, write:chat for support)'
const areas = Object.keys(settingsPermissions)
type Patch = Record<string, unknown>
type Change = { path: string[]; before: unknown; after: unknown; effects?: string[] }
type Plan = {
  kind: typeof planKind
  version: 1
  area: Area
  destination: Target
  revision: string
  patch: Patch
  changes: Change[]
}
const revision = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{32}$/.test(value)

// Compression marks the representation's ETag as weak. The registry's
// revision in the JSON remains authoritative. Only accept its exact tag and
// always build If-Match from the reviewed revision, never from the header.
function matchesRevision(etag: string | undefined, value: string) {
  return etag === '"' + value + '"' || etag === 'W/"' + value + '"'
}

function requireArea(area: unknown): Area {
  if (!isArea(area)) usage('Choose one of ' + areas.join(', ') + '.')
  return area
}
function schemaFor(area: Area) {
  const schema = catalog.get('PATCH /settings/{area}')?.body?.anyOf?.find((s) => s.title === area)
  if (!schema?.properties)
    throw new Problem('contract_mismatch', 'No pinned schema for that settings area.')
  return schema
}
function validatePatch(area: Area, value: unknown): Patch {
  if (!object(value) || !Object.keys(value).length) usage('Choose at least one setting to change.')
  const issue = validate(schemaFor(area), value, area, true)
  if (issue) usage(issue + ' See quackback settings describe ' + area + '.')
  // The server fills in this default for protected terms. Send and save it
  // explicitly so the preview must still match the reviewed patch exactly.
  if (area === 'languages' && Array.isArray(value.glossary))
    return {
      ...value,
      glossary: value.glossary.map((entry) =>
        object(entry) && !Object.hasOwn(entry, 'translations')
          ? { ...entry, translations: {} }
          : entry
      ),
    }
  return value
}
const moduleEffects: Readonly<Record<string, readonly string[]>> = {
  supportInbox: ['widget', 'messengerTab', 'messengerEnabled', 'portalSupport'],
  helpCenter: ['helpTab'],
  statusPage: ['statusEnabled'],
}
const glossaryNotice =
  'If post translation is on, changing the glossary can send existing posts to the AI model again when people read them.'
const automatic = new Set([
  'translateArticles',
  'translateChangelog',
  'translatePosts',
  'translateConversations',
])
function validChanges(area: Area, patch: Patch, value: unknown): value is Change[] {
  if (!Array.isArray(value)) return false
  const paths = new Set<string>()
  for (const change of value) {
    if (
      !object(change) ||
      !Array.isArray(change.path) ||
      change.path.length < 1 ||
      change.path.length > 3 ||
      !change.path.every((p) => typeof p === 'string' && /^[a-zA-Z][a-zA-Z0-9_]*$/.test(p)) ||
      !Object.hasOwn(change, 'before') ||
      !Object.hasOwn(change, 'after') ||
      isDeepStrictEqual(change.before, change.after)
    )
      return false
    const path = change.path.join('.')
    if (paths.has(path)) return false
    paths.add(path)
    let asked: unknown = patch
    for (const part of change.path)
      asked = object(asked) && Object.hasOwn(asked, part) ? asked[part] : undefined
    if (asked === undefined) {
      // Adding the first extra language may enable the available automatic translations.
      if (
        area !== 'languages' ||
        !Array.isArray(patch.extraLanguages) ||
        !patch.extraLanguages.length ||
        !automatic.has(path) ||
        change.before !== false ||
        change.after !== true
      )
        return false
    } else if (!isDeepStrictEqual(asked, change.after)) return false
    if (area === 'messenger' && path === 'enabled') {
      const effects = change.effects
      if (typeof change.before !== 'boolean' || !Array.isArray(effects)) return false
      const expected = ['messengerTab']
      if (change.after === true && effects.includes('widget')) expected.push('widget')
      if (change.after === true && effects.includes('supportInbox'))
        expected.push('supportInbox', 'messengerEnabled', 'portalSupport')
      if (!isDeepStrictEqual(expected, effects)) return false
    } else if (area === 'modules' && change.after === true && Object.hasOwn(moduleEffects, path)) {
      if (change.before !== false || !isDeepStrictEqual(moduleEffects[path], change.effects))
        return false
    } else if (change.effects !== undefined) return false
    if (area === 'messenger' && path === 'welcomeMessage' && typeof change.before !== 'string')
      return false
  }
  return true
}
function approvalWarnings(area: Area, changes: Change[], patch: Patch, profileFlag: string) {
  const warnings = []
  const changed = (field: string) => changes.some((c) => c.path.join('.') === field)
  const enabled = (field: string) =>
    changes.some((c) => c.path.join('.') === field && c.after === true)
  if (changes.some((change) => change.effects?.includes('portalSupport')))
    warnings.push(
      'Support will also open in the portal. Check the current AI agent deployment before enabling replies.'
    )
  if (area === 'modules' && enabled('supportTickets'))
    warnings.push(
      'Enabling tickets makes the Support tab available in the portal. Check who can view tickets.'
    )
  if (area === 'modules' && ['statusPage', 'helpCenter', 'changelog'].some(enabled))
    warnings.push('Each module you enable becomes available to its configured audience.')
  if (area === 'status' && (changed('audience') || changed('allowedSegmentIds')))
    warnings.push(
      'This can change who can read the status page. Check the audience and allowed segments.'
    )
  if (area === 'changelog' && changed('audience'))
    warnings.push('This can change who can read the changelog. Check the audience.')
  if (area === 'help_center' && enabled('seo.indexable'))
    warnings.push(
      'Search engines can index public Help Center pages. Check which pages are public.'
    )
  if (area === 'languages') {
    const languages = changes.find((change) => change.path.join('.') === 'extraLanguages')
    const before = languages?.before
    const after = languages?.after
    const added =
      Array.isArray(before) && Array.isArray(after) && after.some((lang) => !before.includes(lang))
    const turnsOn = [...automatic].some(enabled)
    const languagesChanged = added || changed('defaultLanguage')
    // The plan omits unchanged switches. If the server turns one on for the first
    // extra language, all switches were off before this change.
    const firstActivation = [...automatic].some(
      (field) => enabled(field) && !Object.hasOwn(patch, field)
    )
    const mayRun = (field: string) => enabled(field) || (!firstActivation && patch[field] !== false)
    // Post translations depend on the glossary. Saved conversation translations do not.
    const glossaryAffectsPosts =
      changed('glossary') && !enabled('translatePosts') && mayRun('translatePosts')
    if (turnsOn || languagesChanged || glossaryAffectsPosts) {
      let notice: string
      if (turnsOn) {
        notice = 'This turns on automatic translation. '
        notice +=
          !firstActivation && (languagesChanged || glossaryAffectsPosts)
            ? `Check the plan and run "quackback settings get languages${profileFlag}" for the current settings.`
            : 'Check the languages and content types in the plan.'
      } else {
        notice = languagesChanged
          ? `If automatic translation is on, check which content types use it with "quackback settings get languages${profileFlag}".`
          : `Run "quackback settings get languages${profileFlag}" to check post translation.`
      }
      const affected = (field: string) => (languagesChanged ? mayRun(field) : enabled(field))
      const types = []
      if (affected('translatePosts')) types.push('posts')
      if (affected('translateConversations')) types.push('conversations')
      if (types.length)
        notice +=
          ' Quackback may translate existing ' + types.join(' and ') + ' when people open them.'
      if (glossaryAffectsPosts) notice += ' ' + glossaryNotice
      warnings.push(notice)
    }
  }
  if (area === 'languages' && changed('defaultLanguage'))
    warnings.push(
      'Changing the default language can replace main articles with their translations.'
    )
  return warnings
}

function summary(destination: Target, area: Area, changes: Change[]) {
  return [
    'Workspace   ' + destination.origin + ' · ' + destination.workspaceId,
    ...(!changes.length
      ? ['No changes.']
      : changes.flatMap((change) => [
          'Field       ' + area + '.' + change.path.join('.'),
          'Before      ' + JSON.stringify(change.before),
          'After       ' + JSON.stringify(change.after),
          ...(change.effects?.length
            ? ['Also sets   ' + change.effects.join(', ') + ' to ' + String(change.after)]
            : []),
        ])),
  ].join('\n')
}

async function preview(client: Client, area: Area, patch: Patch, expected?: string) {
  const { data, etag } = await client.request('/settings/' + area, {
    method: 'PATCH',
    query: { dry_run: 'true' },
    body: patch,
    preview: true,
    revision: expected ? '"' + expected + '"' : undefined,
  })
  if (
    !object(data) ||
    data.status !== 'dry_run' ||
    data.area !== area ||
    !revision(data.revision) ||
    !matchesRevision(etag, data.revision) ||
    !validChanges(area, patch, data.changes)
  )
    throw new Problem(
      'unsupported_preview',
      'The server preview differs from your patch or omits required effects. Check the fields, including whitespace, and the server version.'
    )
  return { changes: data.changes, revision: data.revision }
}

async function plan(name: string, opts: Options): Promise<Result> {
  const area = requireArea(name)
  if (!!opts.file === !!opts.data || !opts.out)
    usage(
      'Use settings plan ' +
        area +
        ' --file patch.json --out plan.json. You can also pipe JSON with --data -.'
    )
  const patch = validatePatch(
    area,
    await inputReader().json(
      opts.file ? (opts.file === '-' ? '-' : '@' + opts.file) : opts.data!,
      'Settings patch'
    )
  )
  const { client, destination } = await target(opts)
  const changes = await preview(client, area, patch)
  const value: Plan = { kind: planKind, version: 1, area, destination, patch, ...changes }
  await writeJson(opts.out, value)
  const warnings = approvalWarnings(area, value.changes, patch, client.profileFlag)
  return {
    data: value,
    meta: { applied: false, planWritten: true, ...(warnings.length ? { warnings } : {}) },
    exit: opts.exitCode && value.changes.length ? 10 : 0,
    human: [
      summary(destination, area, value.changes),
      ...warnings,
      'Private plan saved. No settings were changed.',
    ].join('\n'),
  }
}

async function apply(file: string, opts: Options): Promise<Result> {
  const artifact = await readArtifact(file, planKind)
  const area = requireArea(artifact.area)
  const patch = validatePatch(area, artifact.patch)
  if (!revision(artifact.revision) || !validChanges(area, patch, artifact.changes))
    usage('Invalid settings plan. Review a new preview.')
  const selected = await target(opts, artifact.destination as Target)
  const reviewed = { revision: artifact.revision, changes: artifact.changes }
  return applySettings(area, reviewed, patch, opts, selected).catch((error) =>
    reconcileChange(error, area, selected.client.profileFlag)
  )
}

async function applySettings(
  area: Area,
  artifact: { revision: string; changes: Change[] },
  patch: Patch,
  opts: Options,
  { client, destination }: Awaited<ReturnType<typeof target>>
): Promise<Result> {
  const current = await preview(client, area, patch, artifact.revision)
  if (
    artifact.revision !== current.revision ||
    !isDeepStrictEqual(artifact.changes, current.changes)
  )
    throw new Problem(
      'stale_plan',
      'Settings or the reviewed changes no longer match. Create a new plan.',
      1,
      { retryable: false }
    )
  const show = summary(destination, area, current.changes)
  if (!current.changes.length) return { data: { status: 'noop', destination }, human: show }
  const dir = join(configDir(), 'receipts')
  await privateDirectory(dir)
  const warnings = approvalWarnings(area, current.changes, patch, client.profileFlag)
  await confirm({ action: 'Apply settings', resource: area, summary: show }, opts, client, warnings)
  const { data } = await client.request('/settings/' + area, {
    method: 'PATCH',
    revision: '"' + current.revision + '"',
    body: patch,
  })
  if (object(data) && data.status === 'noop')
    return { data: { status: 'noop', destination }, human: 'No changes were needed.' }
  if (!object(data) || data.status !== 'applied' || !object(data.receipt)) throw uncertain()
  const receipt = data.receipt
  if (
    !isId(receipt.id, 'audit') ||
    !revision(receipt.revision) ||
    receipt.area !== area ||
    typeof receipt.undoable !== 'boolean' ||
    !isDeepStrictEqual(receipt.changes, current.changes)
  )
    throw uncertain()
  const value = {
    kind: receiptKind,
    version: 1,
    destination,
    id: receipt.id,
    revision: receipt.revision,
    area,
    fields: current.changes.map((c) => c.path.join('.')),
    ...(current.changes.length === 1 ? { field: current.changes[0]!.path.join('.') } : {}),
    undoable: receipt.undoable,
  }
  const result = { status: 'applied', receipt: value, destination }
  const meta = { applied: true, ...(warnings.length ? { warnings } : {}) }
  // With --yes there was no prompt to show these reminders.
  const applied = [show, ...(opts.yes ? warnings : []), 'Applied. Receipt: ' + value.id].join('\n')
  if (receipt.undoable) {
    try {
      await writeJson(join(dir, value.id + '.json'), value)
    } catch {
      return {
        data: result,
        meta: { ...meta, receiptSaved: false },
        exit: 11,
        human: applied,
        error: {
          code: 'receipt_not_saved',
          message:
            'The setting was applied, but the local undo reference could not be saved. Keep the receipt ID. Do not reapply.',
          retryable: false,
        },
      }
    }
  }
  return {
    data: result,
    meta: { ...meta, receiptSaved: receipt.undoable },
    human:
      applied +
      (receipt.undoable
        ? '\nUndo with quackback settings undo ' + value.id + client.profileFlag
        : '\nThis change cannot be undone.'),
  }
}

// A local receipt is a reminder. The server decides which changes it can undo.
function undoWarnings(area: Area, receipt: RecordData): [string, ...string[]] {
  const fields = receipt.fields ?? [receipt.field]
  const unknown: [string] = [
    'Some fields in the local receipt are unknown. Check the saved plan before undoing this change.',
  ]
  if (!Array.isArray(fields) || !fields.length || fields.length > 64) return unknown
  const names = new Set<string>()
  for (const field of fields) {
    if (typeof field !== 'string') return unknown
    let schema = schemaFor(area)
    const parts = field.split('.', 4)
    if (parts.length > 3) return unknown
    for (const part of parts) {
      if (!schema.properties || !Object.hasOwn(schema.properties, part)) return unknown
      schema = schema.properties[part]!
    }
    names.add(area + '.' + field)
  }
  return [
    'The local receipt lists ' +
      [...names].join(', ') +
      '. Check the saved plan for values and related changes.',
    ...(names.has('languages.glossary') ? [glossaryNotice] : []),
  ]
}

async function undo(id: string, opts: Options): Promise<Result> {
  requireId(id, 'audit', 'receipt ID')
  const dir = join(configDir(), 'receipts')
  await privateDirectory(dir)
  const receipt = await readArtifact(join(dir, id + '.json'), receiptKind).catch(() => null)
  if (
    !receipt ||
    receipt.id !== id ||
    receipt.undoable !== true ||
    !isArea(receipt.area) ||
    !(
      (receipt.area === 'messenger' && receipt.field === 'welcomeMessage') ||
      (Array.isArray(receipt.fields) &&
        receipt.fields.length > 0 &&
        receipt.fields.every((f) => typeof f === 'string' && /^[\w.]+$/.test(f)))
    ) ||
    !revision(receipt.revision)
  )
    throw new Problem(
      'unknown_receipt',
      'Undo requires the private reference saved when this CLI applied the settings change.'
    )
  const area = receipt.area
  const selected = await target(opts, receipt.destination as Target)
  return restore(area, selected, id, opts, undoWarnings(area, receipt)).catch((error) =>
    reconcileChange(error, area, selected.client.profileFlag)
  )
}
async function restore(
  area: Area,
  { client, destination }: Awaited<ReturnType<typeof target>>,
  id: string,
  opts: Options,
  [receiptNotice, ...effects]: [string, ...string[]]
): Promise<Result> {
  await confirm(
    {
      action: 'Restore ' + area + ' settings',
      resource: id,
      summary: `Restore ${area} settings for ${destination.origin} (${destination.workspaceId}) using receipt ${id}?`,
    },
    opts,
    client,
    [receiptNotice, ...effects]
  )
  const { data } = await client.request('/settings/receipts/' + id + '/undo', { method: 'POST' })
  if (!object(data) || data.id !== id || data.area !== area || data.undone !== true)
    throw uncertain()
  return {
    data: { id, area, undone: true, destination },
    ...(effects.length ? { meta: { warnings: effects } } : {}),
    human: [
      'Restored the previous ' + area + ' settings on ' + destination.origin + '.',
      ...(opts.yes ? effects : []),
    ].join('\n'),
  }
}

function reconcileChange(error: unknown, area: Area, profileFlag: string): never {
  if (!(error instanceof Problem) || error.code !== 'outcome_unknown') throw error
  throw new Problem(error.code, error.message, error.exit, {
    ...error.details,
    hint:
      'Run quackback settings get ' +
      area +
      profileFlag +
      ' in the same workspace. Compare the settings with the reviewed change before taking further action.',
  })
}

export function settingsCommands(): Spec[] {
  return [
    {
      path: 'settings list',
      description: 'List available settings areas with permissions and locks',
      scope: 'read:settings',
      effect: 'read',
      fields: ['id', 'title', 'description', 'revision', 'locked', 'gates'],
      example: 'quackback settings list',
      async run(_, opts) {
        const client = await connectForRead(opts)
        const { data } = await client.request('/settings')
        if (
          !Array.isArray(data) ||
          !data.every(
            (s) =>
              object(s) &&
              typeof s.id === 'string' &&
              revision(s.revision) &&
              Array.isArray(s.locked)
          )
        )
          throw protocolError()
        return {
          data,
          meta: client.destination,
          human: table(data, ['id', 'title', 'revision', 'locked']),
        }
      },
    },
    {
      path: 'settings get',
      args: '<area>',
      description: 'Read an area’s current values and revision',
      scope: 'read:settings',
      effect: 'read',
      fields: ['id', 'title', 'description', 'revision', 'locked', 'gates', 'value', 'secrets'],
      example: 'quackback settings get messenger',
      async run([area], opts) {
        if (!areas.includes(area!))
          usage('Choose a supported settings area: ' + areas.join(', ') + '.')
        const client = await connectForRead(opts)
        const { data, etag } = await client.request('/settings/' + area)
        if (
          !object(data) ||
          data.id !== area ||
          !revision(data.revision) ||
          !matchesRevision(etag, data.revision) ||
          !object(data.value)
        )
          throw protocolError()
        return { data, meta: client.destination }
      },
    },
    {
      path: 'settings describe',
      args: '<area>',
      description:
        'Show writable fields, limits and permissions offline (' + areas.join(', ') + ')',
      effect: 'offline',
      example: 'quackback settings describe branding',
      run([name]) {
        const area = requireArea(name)
        return {
          data: {
            area,
            permission: settingsPermissions[area],
            scopes: settingsWriteScopes(area),
            patch: schemaFor(area),
          },
        }
      },
    },
    {
      path: 'settings plan',
      keywords: 'edit change update',
      args: '<area>',
      description: 'Preview settings with the server and save a private plan',
      scope,
      permission,
      effect: 'stage',
      stdin: 'JSON patch with --file - or --data -',
      options: [
        ['--file <file>', 'JSON patch for this area, or - for stdin'],
        ['--data <json>', 'JSON patch, @file or - for stdin'],
        outOption,
        diffOption,
      ],
      example: 'quackback settings plan messenger --file welcome.json --out change.json',
      run: ([area], opts) => plan(area!, opts),
    },
    {
      path: 'settings apply',
      args: '<plan>',
      description: 'Recheck a saved preview and apply the exact settings changes',
      scope,
      permission,
      effect: 'write',
      options: [yesOption],
      example: 'quackback settings apply change.json',
      run: ([file], opts) => apply(file!, opts),
    },
    {
      path: 'settings undo',
      keywords: 'rollback revert',
      args: '<receipt>',
      description: 'Undo a settings change using a trusted local receipt',
      scope,
      permission,
      effect: 'write',
      options: [yesOption],
      example: 'quackback settings undo "$RECEIPT_ID"',
      run: ([id], opts) => undo(id!, opts),
    },
  ]
}
