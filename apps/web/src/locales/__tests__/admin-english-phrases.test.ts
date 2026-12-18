/**
 * The English scan's phrase rule: copy built outside a read prop (a lookup
 * table, a template, a variable with another name, a choice) still counts,
 * and class lists, keys, logs and page titles do not.
 */
import { describe, expect, it } from 'vitest'
import { readsAsPhrase, scanEnglish } from './admin-english-scan'

const texts = (source: string, file = 'x.tsx') => scanEnglish(source, file).map(({ text }) => text)

describe('the English scan, phrases', () => {
  it('finds copy in a lookup table, a template and a choice under any name', () => {
    expect(
      texts(`
        const METHOD_LABELS = { manual: 'Manual (assign the team only)' }
        const seatLine = \`\${used} of \${limit} seats\`
        const reason = only ? 'This is the only enabled sign-in method.' : null
        const left = days === 0 ? ' (ends today)' : ''
        setError({ code: null, message: "Couldn't add people. Try again." })
      `)
    ).toEqual([
      '"Manual (assign the team only)"',
      '"{…} of {…} seats"',
      '"This is the only enabled sign-in method."',
      '"(ends today)"',
      `"Couldn't add people. Try again."`,
    ])
  })

  it('counts a phrase once when a read prop already found it', () => {
    expect(texts(`const a = <Button title="Save the draft" />`)).toEqual(['title="Save the draft"'])
  })

  it('leaves classes, keys, logs, errors for developers and page titles alone', () => {
    expect(
      texts(`
        import { thing } from 'some module name'
        const cls = cn('flex items-center gap-2', active && 'text-muted-foreground')
        const ref = \`\${base} text-sm font-medium\`
        log.info({ id }, 'sync finished for the workspace')
        console.warn('do not ship this')
        const head = adminPageHead('General settings')
        const a = <div className="rounded-md border px-3 py-2" data-state="open now" />
        if (kind === 'some value') {}
        const k = { 'Some key here': 1 }
        throw new Error('Unexpected state in the reducer')
        type T = 'a literal type with words'
      `)
    ).toEqual([])
  })

  it('reads a phrase as words, a class list or a key list as values', () => {
    expect(readsAsPhrase('Paid through {…}')).toBe(true)
    expect(readsAsPhrase('{…} of {…} seats')).toBe(true)
    expect(readsAsPhrase('flex items-center gap-2')).toBe(false)
    expect(readsAsPhrase('{…} text-sm')).toBe(false)
    expect(readsAsPhrase('Save')).toBe(false)
  })
})
