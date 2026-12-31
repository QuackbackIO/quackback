// Loaded only by the isolated test app. Delivery workers are disabled too.
const localFetch = globalThis.fetch
globalThis.fetch = Object.assign(async (resource, init) => {
  const url = new URL(resource instanceof Request ? resource.url : resource)
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('Non-local fetch disabled during CLI tests.')
  return localFetch(resource, init)
}, localFetch)
