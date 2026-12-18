/**
 * Tidy text pulled out of an uploaded file: trailing spaces and tabs off
 * every line, runs of blank lines collapsed to one, and the ends trimmed.
 *
 * One forward pass. The obvious regexes (`/[ \t]+\n/g`) backtrack over a
 * long run of spaces that is not followed by a newline, which turns one
 * crafted line into seconds of blocked event loop.
 */
export function tidyExtractedText(text: string): string {
  const out: string[] = []
  let blankRun = 0
  for (const line of text.split('\n')) {
    let end = line.length
    while (end > 0) {
      const c = line.charCodeAt(end - 1)
      if (c !== 0x20 && c !== 0x09) break
      end--
    }
    const kept = end === line.length ? line : line.slice(0, end)
    if (kept === '') {
      blankRun++
      if (blankRun > 1) continue
    } else {
      blankRun = 0
    }
    out.push(kept)
  }
  return out.join('\n').trim()
}
