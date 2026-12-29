import { object, sanitize, type Options, type RecordData } from '../result'
import { hasEnvironmentKeyOrUrl, profileOf } from '../selection'
import { type Endpoint } from './catalog'
import { originOf } from './client'
import { Profiles } from './profiles'

export const previewNotice = 'Nothing was sent. Access was not checked.'

// Local validation still works without a login or a readable profile file.
// Never open the keyring or echo an unchecked profile name or URL.
async function workspace(opts: Options) {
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
    workspace: await workspace(opts),
    ...(Object.keys(record).length ? { record } : {}),
  }
}

const hidden = '[hidden]'
const privateField =
  /secret|password|passphrase|token|credential|(?:api|private|access).?key|authorization|headers|cookie|signature|^emails?$|^graph$|^comment$|^customAttr|^attributes$|^note$/i

function previewField(record: RecordData, key: string, depth: number) {
  const name = key === 'value' && typeof record.key === 'string' ? record.key : key
  return previewValue(record[key], name, depth)
}

export function previewBody(ep: Endpoint, body: RecordData, keys: string[]) {
  if (ep.privateInput) return hidden
  return Object.fromEntries(
    keys.map((key) => {
      if (key === 'url' && ep.command === 'workflows webhook-secret')
        return [key, new URL(String(body.url)).origin]
      if (key === 'content' && (body.isPrivate === true || ep.command?.endsWith(' note')))
        return [key, hidden]
      return [key, previewField(body, key, 0)]
    })
  )
}

export function previewValue(value: unknown, name = '', depth = 0): unknown {
  if (privateField.test(name)) return hidden
  if (typeof value === 'string') {
    if (
      /qb_|(?:bearer|basic)\s|@|https?:\/\/\S*[?#]|(?:secret|password|passphrase|token|(?:api|private|access).?key)(?:\\?["'])?\s*[:=]/i.test(
        value
      )
    )
      return hidden
    const text = sanitize(value.slice(0, 161))
    return text.length > 160 ? text.slice(0, 160) + '…' : text
  }
  if (depth >= 5) return '…'
  if (Array.isArray(value)) {
    const items = value.slice(0, 10).map((item) => previewValue(item, '', depth + 1))
    if (value.length > items.length) items.push('…')
    return items
  }
  if (object(value)) {
    return Object.fromEntries(
      Object.keys(value).map((key) => [
        key,
        name === 'check' && key === 'body' ? hidden : previewField(value, key, depth + 1),
      ])
    )
  }
  return value
}
