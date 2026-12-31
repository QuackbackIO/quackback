/**
 * The skip budget's detector: which markers count, which lines a diff adds,
 * and what passes as a reason for a new skip.
 */
import { describe, it, expect } from 'vitest'
import { addedLines, findMarkers, hasReason } from '../check-skip-budget'

const DOT = '.'
/** Builds a marker without writing one in this file. */
const m = (owner: string, kind: string) => `${owner}${DOT}${kind}`

describe('findMarkers', () => {
  it('counts every marker kind and chained form', () => {
    const text = [
      `${m('it', 'skip')}('a', () => {})`,
      `${m('test', 'skip')}()`,
      `${m('describe', 'skip')}('b', () => {})`,
      `${m('it', 'fails')}('c', () => {})`,
      `${m('test', 'fixme')}('d', () => {})`,
      `${m('it', 'todo')}('e')`,
      `${m('test.describe', 'skip')}('f', () => {})`,
      `xit('g', () => {})`,
    ].join('\n')
    expect(findMarkers(text).map((x) => x.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('leaves conditional runners and look-alikes alone', () => {
    const text = [
      `${m('it', 'skipIf')}(cond)('a', () => {})`,
      `${m('it', 'runIf')}(cond)('b', () => {})`,
      `${m('audit', 'skip')}()`,
      `${m('it', 'each')}([1])('c', () => {})`,
    ].join('\n')
    expect(findMarkers(text)).toEqual([])
  })

  it('ignores a marker written inside a comment', () => {
    const text = [
      `// ${m('it', 'skip')}('a')`,
      ` * ${m('it', 'skip')}('b')`,
      `x() // ${m('test', 'skip')}()`,
    ].join('\n')
    expect(findMarkers(text)).toEqual([])
  })
})

describe('hasReason', () => {
  const reasonFor = (text: string) => {
    const [marker] = findMarkers(text)
    return hasReason(text, marker)
  }

  it('rejects a bare skip and a skipped test with only a title', () => {
    expect(reasonFor(`if (x) ${m('test', 'skip')}()`)).toBe(false)
    expect(reasonFor(`${m('it', 'skip')}('does a thing', async () => {})`)).toBe(false)
    expect(reasonFor(`const a = 1\n${m('describe', 'skip')}('group', () => {})`)).toBe(false)
  })

  it('accepts a comment on the same line or the line above', () => {
    expect(reasonFor(`${m('test', 'skip')}() // needs the mail sandbox`)).toBe(true)
    expect(reasonFor(`// Needs the mail sandbox.\n${m('it', 'skip')}('a', () => {})`)).toBe(true)
    expect(
      reasonFor(`/**\n * Needs the mail sandbox.\n */\n${m('it', 'skip')}('a', () => {})`)
    ).toBe(true)
  })

  it('does not take a comment two lines up, or an empty one', () => {
    expect(reasonFor(`// reason\n\n${m('it', 'skip')}('a', () => {})`)).toBe(false)
    expect(reasonFor(`//\n${m('it', 'skip')}('a', () => {})`)).toBe(false)
  })

  it('accepts the conditional form with a description, across lines', () => {
    expect(reasonFor(`${m('test', 'skip')}(!ISOLATED, 'runs in the isolated project')`)).toBe(true)
    expect(reasonFor(`${m('test', 'skip')}(\n  !fn(a, b),\n  REASON\n)`)).toBe(true)
  })

  it('rejects the conditional form without a description', () => {
    expect(reasonFor(`${m('test', 'skip')}(!ISOLATED)`)).toBe(false)
  })
})

describe('addedLines', () => {
  it('reads added line numbers per file from a zero-context diff', () => {
    const diff = [
      'diff --git a/apps/a.test.ts b/apps/a.test.ts',
      '--- a/apps/a.test.ts',
      '+++ b/apps/a.test.ts',
      '@@ -10,0 +11,2 @@ describe',
      '+x',
      '+y',
      '@@ -20 +23 @@',
      '-old',
      '+new',
      '@@ -30,2 +32,0 @@',
      '-gone',
      '-gone',
      'diff --git a/apps/b.test.ts b/apps/b.test.ts',
      '--- a/apps/b.test.ts',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
    ].join('\n')
    const added = addedLines(diff)
    expect([...added.keys()]).toEqual(['apps/a.test.ts'])
    expect([...added.get('apps/a.test.ts')!]).toEqual([11, 12, 23])
  })
})
