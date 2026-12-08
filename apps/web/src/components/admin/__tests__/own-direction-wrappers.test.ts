import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom has no layout, so the guard for "long names still ellipsize and the
// icons stay in the row" is the wrapper's classes: `min-w-0` lets the flex
// item shrink below its content, `truncate` clips it, and a `dir` on the
// wrapper would make `text-start` resolve against the name instead of the page.
const ROOT = join(__dirname, '..')
const SITES: Array<[file: string, count: number]> = [
  ['conversation/inbox-nav-sidebar.tsx', 4],
  ['feedback/inbox-filters.tsx', 1],
  ['feedback/single-select-filter-list.tsx', 1],
  ['roadmap-sidebar.tsx', 1],
  ['users/users-segment-nav.tsx', 2],
]

describe('names rendered with OwnDirection in sidebar rows', () => {
  it.each(SITES)('%s wraps every name in a shrinkable, truncating block', (file, count) => {
    const source = readFileSync(join(ROOT, file), 'utf8')
    const wrappers = [...source.matchAll(/<span([^>]*)>\s*<OwnDirection>/g)].map((m) => m[1])
    expect(wrappers).toHaveLength(count)
    for (const attrs of wrappers) {
      expect(attrs).toMatch(/className="[^"]*\bmin-w-0\b[^"]*"/)
      expect(attrs).toMatch(/className="[^"]*\bflex-1\b[^"]*"/)
      expect(attrs).toMatch(/className="[^"]*\btruncate\b[^"]*"/)
      expect(attrs).not.toMatch(/\bdir=/)
    }
  })
})
