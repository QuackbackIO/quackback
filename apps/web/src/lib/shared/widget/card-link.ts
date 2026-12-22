// Match the links we accept for visitor-facing cards. Keep this check shared
// between the editor and the server without bundling the settings schema.
export function isWidgetCardLink(value: string): boolean {
  if (
    value.length > 2000 ||
    !/^https?:\/\/[^/\\\s]/i.test(value) ||
    /[\u0000-\u0020\\]/.test(value)
  )
    return false
  try {
    const url = new URL(value)
    return !url.username && !url.password
  } catch {
    return false
  }
}
