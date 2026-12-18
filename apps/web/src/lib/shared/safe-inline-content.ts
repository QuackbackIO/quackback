/** Keep legacy/generated CSS inert inside an HTML style element. */
export function escapeInlineStyle(css: string): string {
  return css.replaceAll('<', '\\3C ')
}

/**
 * JSON text for a script element. HTML delimiters and the two line separators
 * a script reads as a line end are written as escapes, so the text stays one
 * value for the HTML parser and for the script, and parses back unchanged.
 */
export function serializeJsonForHtml(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029')
}

/**
 * Script text that sends the browser to `to`, replacing the current history
 * entry. The target is written with {@link serializeJsonForHtml}, so it stays
 * one string literal for the HTML parser and for the script.
 */
export function locationReplaceScript(to: string): string {
  return `window.location.replace(${serializeJsonForHtml(to)})`
}
