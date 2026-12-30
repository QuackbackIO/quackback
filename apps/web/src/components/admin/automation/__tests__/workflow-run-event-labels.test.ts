import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ts from '@typescript/typescript6'
import { createIntl } from 'react-intl'
import { expect, it } from 'vitest'
import { humanizeRunEventKind } from '../workflow-runs-sheet'

// Read the writers themselves, including the claimEvent union and the reasons
// passed through interruptWithReason. Avoid loading the server dependency graph.
function writtenEventKinds() {
  const server = join(import.meta.dirname, '../../../../lib/server')
  const writers = ts.sys
    .readDirectory(server, ['.ts'], ['**/__tests__/**', '**/*.test.ts'])
    .filter((file) => /\b(logRunEvent|interruptWithReason)\b/.test(readFileSync(file, 'utf8')))
  const program = ts.createProgram(writers, { noResolve: true, lib: ['lib.es5.d.ts'], types: [] })
  const checker = program.getTypeChecker()
  const kinds = new Set<string>()

  function collect(expr: ts.Expression): void {
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return collect(decl.initializer)
    if (decl && ts.isParameter(decl) && decl.parent.name?.getText() === 'interruptWithReason')
      return

    let prefix = ''
    if (ts.isTemplateExpression(expr)) {
      prefix = expr.head.text
      // Action names and assignment outcomes are covered separately in the sheet tests.
      if (prefix === 'action_failed:' || prefix === 'action_outcome_unknown:') {
        kinds.add(prefix + 'add_note')
        return
      }
      if (prefix === 'assignment_skipped:') {
        kinds.add(prefix + 'newer')
        return
      }
      expr = expr.templateSpans[0].expression
    }
    const type = checker.getTypeAtLocation(expr)
    for (const part of type.isUnion() ? type.types : [type]) {
      if (!part.isStringLiteral())
        throw new Error(`Unrecognized event expression: ${expr.getText()}`)
      kinds.add(prefix + part.value)
    }
  }

  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText()
      if (name === 'logRunEvent') collect(node.arguments[3])
      if (name === 'interruptWithReason') collect(node.arguments[1])
    }
    ts.forEachChild(node, visit)
  }
  for (const file of program.getSourceFiles()) visit(file)
  return kinds
}

it('labels every event kind written to the workflow timeline', () => {
  const intl = createIntl({ locale: 'en' })
  const kinds = writtenEventKinds()
  expect(kinds).toContain('swept_assistant_expired')
  expect([...kinds].filter((kind) => humanizeRunEventKind(intl, kind) === kind)).toEqual([])
})
