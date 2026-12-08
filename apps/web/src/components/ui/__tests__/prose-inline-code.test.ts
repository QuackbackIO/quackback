import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(join(__dirname, '../../../globals.css'), 'utf8')

describe('prose inline code', () => {
  it('drops the backticks Tailwind Typography puts around inline code, not around code blocks', () => {
    const rule =
      /\.prose :where\(code\):not\(:where\(pre \*\)\)::before,\s*\.prose :where\(code\):not\(:where\(pre \*\)\)::after\s*\{\s*content: none;/
    expect(css).toMatch(rule)
  })
})
