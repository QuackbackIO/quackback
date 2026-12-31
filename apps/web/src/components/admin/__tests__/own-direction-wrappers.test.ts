import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// jsdom has no layout, so the guard for "long names still ellipsize and the
// icons stay in the row" is the wrapper's classes: `min-w-0` lets the flex
// item shrink below its content so it clips, and a `dir` on the wrapper would
// make `text-start` resolve against the name instead of the page.
const ROOT = join(__dirname, '..')
// The least number of name wrappers each file has today. Update it when a
// name wrapper is added or moved.
const SITES: Array<[file: string, atLeast: number]> = [
  ['conversation/inbox-nav-sidebar.tsx', 4],
  ['feedback/inbox-filters.tsx', 1],
  ['feedback/single-select-filter-list.tsx', 1],
  ['roadmap-sidebar.tsx', 1],
  ['users/users-segment-nav.tsx', 2],
]

// The tag directly around an <OwnDirection>, allowing JSX comments between
// them. The attribute text cannot cross another tag, so a class on a
// neighbouring element does not count. Every repeated part has one way to
// match each character (a comment body cannot contain its own `*/`), so the
// pattern cannot backtrack exponentially.
const WRAPPER =
  /<(\w+)\b((?:[^<>=]|=>|=(?!>))*)>\s*(?:\{\/\*(?:[^*]|\*(?!\/))*\*\/\}\s*)*<OwnDirection\b/g

describe('names rendered with OwnDirection in sidebar rows', () => {
  it.each(SITES)('%s wraps every name in a shrinkable block', (file, atLeast) => {
    const source = readFileSync(join(ROOT, file), 'utf8')
    const wrappers = [...source.matchAll(WRAPPER)].map((m) => m[2])
    expect(
      wrappers.length,
      `${file}: update SITES when adding or moving a name wrapper`
    ).toBeGreaterThanOrEqual(atLeast)
    for (const attrs of wrappers) {
      expect(attrs, `${file}: the wrapper needs min-w-0 to shrink`).toMatch(/\bmin-w-0\b/)
      expect(attrs, `${file}: the wrapper needs flex-1`).toMatch(/\bflex-1\b/)
      expect(attrs, `${file}: dir belongs on OwnDirection, not the wrapper`).not.toMatch(/\bdir=/)
    }
  })
})
