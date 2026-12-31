// The connection, auth list and offline advice must agree on the selection.
// Even an empty key or URL blocks a fallback to the saved workspace.
export function hasEnvironmentKeyOrUrl() {
  return process.env.QUACKBACK_URL !== undefined || process.env.QUACKBACK_API_KEY !== undefined
}

// Suggested commands must never contain a credential in place of a name.
export function profileArgument(name: string, key?: string) {
  return /qb_/i.test(name) || (key && name.includes(key)) ? '"<name>"' : name
}

export function profileOf(opts: { profile?: string }) {
  return opts.profile ?? process.env.QUACKBACK_PROFILE
}
