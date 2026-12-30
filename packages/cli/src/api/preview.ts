import { object, sanitize, type Options, type RecordData } from '../result'
import { hasEnvironmentKeyOrUrl, profileOf } from '../selection'
import { validDate } from '../import/relationships'
import { inputs, type Endpoint, type Schema } from './catalog'
import { validate } from './inputs'
import { originOf } from './client'
import { Profiles } from './profiles'
import { typeIdPattern } from './types'

export const previewNotice = 'Nothing was sent. Access was not checked.'

// Local validation still works without a login or a readable profile file.
// Never open the keyring or echo an unchecked profile name or URL.
export async function previewWorkspace(opts: Options) {
  const selected = profileOf(opts)
  try {
    if (hasEnvironmentKeyOrUrl()) {
      if (selected !== undefined || !process.env.QUACKBACK_URL) return null
      return { origin: originOf(process.env.QUACKBACK_URL) }
    }
    const { profiles, active } = await new Profiles().read()
    const saved = profiles.find((p) => p.name === (selected ?? active))
    if (!saved) return null
    return {
      profile: /^qb_/i.test(saved.name) ? '<hidden>' : saved.name,
      origin: saved.origin,
      workspaceId: saved.workspaceId,
    }
  } catch {
    return null
  }
}

export async function previewTarget(ep: Endpoint, path: string, opts: Options) {
  const parts = path.split('/')
  const record: RecordData = {}
  for (const [i, part] of ep.template.split('/').entries()) {
    if (part.startsWith('{')) record[part.slice(1, -1)] = parts[i]
  }
  return {
    workspace: await previewWorkspace(opts),
    ...(Object.keys(record).length ? { record } : {}),
  }
}

function size(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return `[text, ${text.length} characters]`
}

function privateValue(value: unknown) {
  if (typeof value === 'number') return '[number]'
  if (typeof value === 'boolean') return '[boolean]'
  if (typeof value === 'string' && validDate(value)) return '[date]'
  return size(value)
}

export function previewFields(ep: Endpoint, record: RecordData, keys?: string[]) {
  if (ep.privateInput) return '[hidden]'
  const fields = inputs(ep).filter((f) => f.source === (keys ? 'body' : 'query'))
  const properties = Object.fromEntries(fields.map((f) => [f.name, f.schema]))
  return preview(record, { properties }, ep.body?.$defs, '', 0, keys)
}

function preview(
  value: unknown,
  rule: Schema = {},
  defs: Schema['$defs'],
  name = '',
  depth = 0,
  keys?: string[]
): unknown {
  if (rule.$ref) rule = defs?.[rule.$ref.slice('#/$defs/'.length)] ?? {}
  const choices = rule.oneOf ?? rule.anyOf
  const schema = choices?.find((s) => !validate(s, value, name, false, undefined, defs)) ?? rule
  if (typeof value === 'string') {
    const url = /\s/.test(value) ? null : URL.parse(value)
    if (url && url.origin !== 'null') return value === url.origin ? value : url.origin + '/…'
    if (/^(title|name)$/.test(name) && /qb_|@|:\/\//i.test(value)) return size(value)
    if (
      schema.const === value ||
      schema.enum?.includes(value) ||
      typeIdPattern.test(value) ||
      validDate(value) ||
      /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/.test(value)
    )
      return value
    // Query numbers and booleans are already encoded for the wire.
    if (schema.type === 'integer' || schema.type === 'number' || schema.type === 'boolean')
      return value
    if (!/^(title|name|slug|color|locale|language)$/.test(name)) return size(value)
    return sanitize(value.slice(0, 160)) + (value.length > 160 ? '…' : '')
  }
  if (depth >= 6) return '…'
  if (Array.isArray(value)) {
    const items = value.slice(0, 10).map((item) => preview(item, schema.items, defs, '', depth + 1))
    if (value.length > items.length) items.push('…')
    return items
  }
  if (!object(value)) return value
  return Object.fromEntries(
    (keys ?? Object.keys(value)).map((key) => {
      if (!schema.properties || !Object.hasOwn(schema.properties, key))
        return [key, keys ? '[hidden]' : privateValue(value[key])]
      if (key === 'value' && ['key', 'metadataKey', 'attribute', 'field'].some((k) => k in value))
        return [key, privateValue(value[key])]
      return [key, preview(value[key], schema.properties[key], defs, key, depth + 1)]
    })
  )
}
