import { usage } from '../result'

export const typeIdPattern = /^([a-z][a-z_]*)_([0-7][0-9a-hjkmnp-tv-z]{25})$/
const aliases: Record<string, string> = { kb_article: 'article', category: 'kb_category' }
export function isId(value: unknown, prefix: string): value is string {
  if (typeof value !== 'string') return false
  const kind = typeIdPattern.exec(value)?.[1]
  return !!kind && (Object.hasOwn(aliases, kind) ? aliases[kind] : kind) === prefix
}
export function requireId(value: string, prefix: string, field = 'ID') {
  if (!isId(value, prefix)) {
    const list =
      prefix === 'post_status'
        ? 'statuses list'
        : prefix === 'ticket_status'
          ? 'tickets statuses'
          : undefined
    const message = `Expected a full ${prefix}_… TypeID for ${field}.`
    if (list) usage((flag) => message + ' Run quackback ' + list + flag + ' to find the ID.')
    usage(message)
  }
  return value
}
