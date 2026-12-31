/**
 * Guard: a memoized callback or value that words text with `intl` lists
 * `intl` among its dependencies. Without it, the callback keeps the intl of
 * its first render and its toasts and labels stay in the language the page
 * had then. Effects are left out: an effect may read intl once on purpose.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { adminSourceFiles, parseSource, SRC_ROOT, walk, type Node } from './admin-ratchet'

const MEMO_HOOKS = new Set(['useCallback', 'useMemo'])

function hookName(callee: Node): string {
  if (callee.type === 'Identifier') return callee.name as string
  if (callee.type === 'MemberExpression' && !callee.computed) {
    return (callee.property as Node).name as string
  }
  return ''
}

/** Each memo hook in a source that reads `intl` without listing it, by line. */
function staleIntlHooks(source: string, file: string): number[] {
  const program = parseSource(source, file)
  if (!program) return []
  const lines: number[] = []
  walk(program, (node) => {
    if (node.type !== 'CallExpression' || !MEMO_HOOKS.has(hookName(node.callee as Node))) return
    const [fn, deps] = node.arguments as Node[]
    if (!fn || !deps || deps.type !== 'ArrayExpression') return
    const listed = (deps.elements as (Node | null)[]).some(
      (element) => element?.type === 'Identifier' && element.name === 'intl'
    )
    if (listed) return
    let reads = false
    walk(fn, (inner) => {
      if (inner.type === 'Identifier' && inner.name === 'intl') reads = true
    })
    if (reads) lines.push(node.loc?.start.line ?? 0)
  })
  return lines
}

describe('memoized intl', () => {
  it('finds a callback that reads intl without listing it', () => {
    const source = `
      const a = useCallback(() => intl.formatMessage(m), [id])
      const b = useCallback(() => intl.formatMessage(m), [id, intl])
      const c = useMemo(() => label(intl), [])
      useEffect(() => { toast(intl.formatMessage(m)) }, [])`
    expect(staleIntlHooks(source, 'x.tsx')).toEqual([2, 4])
  })

  it('every admin callback that words text lists intl', () => {
    const stale = adminSourceFiles().flatMap((file) =>
      staleIntlHooks(readFileSync(join(SRC_ROOT, file), 'utf8'), file).map(
        (line) => `${file}:${line}`
      )
    )
    expect(stale).toEqual([])
  })
})
