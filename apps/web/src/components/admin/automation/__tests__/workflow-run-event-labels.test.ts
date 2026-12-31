import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as ts from '@typescript/typescript6'
import { createIntl } from 'react-intl'
import { expect, it } from 'vitest'
import { humanizeRunEventKind } from '../workflow-runs-sheet'

// Read the writers themselves, including the claimEvent union and the reasons
// passed through interruption and skip helpers. Avoid loading the server dependency graph.
function writtenEventKinds() {
  const server = join(import.meta.dirname, '../../../../lib/server')
  const writers = ts.sys
    .readDirectory(server, ['.ts'], ['**/__tests__/**', '**/*.test.ts'])
    .filter((file) =>
      /\b(TicketRunEnded|logRunEvent|interruptWithReason|recordSkip|finishSkipped)\b/.test(
        readFileSync(file, 'utf8')
      )
    )
  const program = ts.createProgram(writers, { noResolve: true, lib: ['lib.es5.d.ts'], types: [] })
  const checker = program.getTypeChecker()
  const kinds = new Set<string>()

  const assignments = new Map<ts.Declaration, ts.Expression[]>()

  function collect(expr: ts.Expression): void {
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration
    if (decl && ts.isVariableDeclaration(decl)) {
      if (decl.initializer) return collect(decl.initializer)
      // A timer can stop or go on hold before the event is written.
      const writes = assignments.get(decl)
      if (writes) return writes.forEach(collect)
    }
    if (decl && ts.isParameter(decl)) {
      if (decl.parent.name?.getText() === 'interruptWithReason') return
      if (ts.isArrowFunction(decl.parent) && ts.isVariableDeclaration(decl.parent.parent)) {
        const helper = decl.parent.parent.name.getText()
        if (helper === 'recordSkip' || helper === 'finishSkipped') return
      }
    }
    if (ts.isConditionalExpression(expr)) {
      collect(expr.whenTrue)
      return collect(expr.whenFalse)
    }

    // Reasons decided in workflow-ticket.ts. The visit below reads them there.
    if (/^(await ticketRunEnded\(|ticketStepSkip\(|err\.reason$)/.test(expr.getText())) return

    let prefix = ''
    if (ts.isTemplateExpression(expr)) {
      prefix = expr.head.text
      // Action names and assignment outcomes are covered separately in the sheet tests.
      if (prefix === 'action_failed:' || prefix === 'action_outcome_unknown:') {
        kinds.add(prefix + 'add_note')
        return
      }
      if (prefix.startsWith('assignment_skipped:')) {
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
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const decl = checker.getSymbolAtLocation(node.left)?.valueDeclaration
      if (decl && ts.isVariableDeclaration(decl)) {
        assignments.set(decl, [...(assignments.get(decl) ?? []), node.right])
      }
    }
    if (
      ts.isStringLiteral(node) &&
      node.getSourceFile().fileName.endsWith('/workflow-ticket.ts') &&
      /^(interrupted|\w+_skipped):/.test(node.text)
    )
      kinds.add(node.text)
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText()
      if (name === 'logRunEvent' || name === 'recordSkip') collect(node.arguments[3])
      if (name === 'interruptWithReason' || name === 'finishSkipped') collect(node.arguments[1])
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
  // Only the administrator script can release a held timer.
  expect([...kinds].filter((kind) => kind.startsWith('reminder_'))).toEqual([
    'reminder_review_required',
  ])
  expect(kinds).toContain('ticket_skipped:no_ticket')
  expect(kinds).toContain('ticket_skipped:no_conversation')
  expect(kinds).toContain('interrupted:conversation_linked')
  expect(kinds).toContain('interrupted:ticket_deleted')
  expect([...kinds].filter((kind) => humanizeRunEventKind(intl, kind) === kind)).toEqual([])
})
