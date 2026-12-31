// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ts from '@typescript/typescript6'
import { expect, it } from 'vitest'

it('uses the shared logging options on every server chat call', () => {
  const server = join(__dirname, '../../..')
  const offenders: string[] = []
  let calls = 0
  for (const file of readdirSync(server, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || file.includes('__tests__') || file.includes('.test.')) continue
    const source = readFileSync(join(server, file), 'utf8')
    if (!source.includes('@tanstack/ai')) continue
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText(tree) === 'chat') {
        calls++
        const options = node.arguments[0]?.getText(tree) ?? ''
        if (!/^\{\s*\.\.\.oneShotChatOptions\(\)/.test(options)) {
          offenders.push(
            `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`
          )
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
  }
  expect(calls).toBeGreaterThan(0)
  expect(offenders).toEqual([])
})
