import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkSdk } from '../scripts/check-sdk-size'

describe('checkSdk', () => {
  it('reports a size problem when the gzipped source is over budget', () => {
    // Random bytes do not compress, so gzip stays above the 1 KB budget.
    const source = randomBytes(4096).toString('base64')
    const problems = checkSdk(source, 1024)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/budget/)
  })

  it('reports a React problem when React is bundled into the source', () => {
    const source = 'var a=Symbol.for("react.element");console.log(a)'
    const problems = checkSdk(source, 100_000)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/React/)
  })

  it('reports nothing for a small source without React', () => {
    const source = 'document.createElement("div");window.Quackback=function(){}'
    expect(checkSdk(source, 100_000)).toEqual([])
  })
})
