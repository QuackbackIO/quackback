/**
 * Pull the addr-spec out of a mailbox (`Jane <jane@x>` or a bare
 * address), normalized to lower case. Returns null when no plausible single
 * address is present — callers treat that as "sender unknown", never as a
 * wildcard match.
 */
export function extractEmailAddress(raw: string | null): string | null {
  if (!raw) return null
  const angled = raw.match(/<([^<>]+)>\s*$/)
  const candidate = (angled ? angled[1] : raw).trim().toLowerCase()
  if (!candidate || /[\s<>,;"]/.test(candidate)) return null
  const at = candidate.indexOf('@')
  if (at <= 0 || at !== candidate.lastIndexOf('@') || at === candidate.length - 1) return null
  return candidate
}

/** Preserve quoted display names, including commas that look like extra
 * recipients. Only separators outside the name start another mailbox. */
export function splitRecipients(value: string): string[] {
  const addresses: string[] = []
  let quoted = false
  let start = 0
  for (let i = 0; i < value.length; i++) {
    if (quoted && value[i] === '\\') i++
    else if (value[i] === '"') quoted = !quoted
    else if (!quoted && value[i] === ',') {
      addresses.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  addresses.push(value.slice(start).trim())
  return addresses.filter(Boolean)
}
