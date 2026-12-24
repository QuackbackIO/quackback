import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ru from '@/locales/ru.json'
import { needsSetupBadgeText, workflowStepSummary } from '../workflows-manager'
import { humanizeRunEventKind } from '../workflow-runs-sheet'
import { assignmentGraph, WORKFLOW_TEMPLATES } from '../workflow-templates'
import { AUTHORABLE_TRIGGER_MESSAGES, pathLabel, triggerLabel } from '../workflow-graph'
import { AUTHORABLE_TRIGGER_TYPES } from '@/lib/shared/workflow-trigger-types'

const german = createIntl({ locale: 'de', messages: de })
const russian = createIntl({ locale: 'ru', messages: ru })

const graph = {
  nodes: [
    { id: 'trigger', type: 'trigger' },
    {
      id: 'scope',
      type: 'condition',
      condition: { field: 'message.body', op: 'contains', value: 'refund' },
    },
    { id: 'act', type: 'action', action: { type: 'set_priority', priority: 'high' } },
  ],
  edges: [
    { from: 'trigger', to: 'scope' },
    { from: 'scope', to: 'act' },
  ],
}

describe('the workflows list in the page language', () => {
  it("names a workflow's steps in the page language", () => {
    expect(workflowStepSummary(german, graph)).toBe('Nachrichtentext · Priorität festlegen')
  })

  it('summarizes repeated assignment actions only once across paths', () => {
    const routes = assignmentGraph([
      { key: 'email', condition: { field: 'conversation.channel', op: 'eq', value: 'email' } },
    ])
    const english = createIntl({ locale: 'en' })
    expect(workflowStepSummary(english, routes)).toBe('Branch on Channel · Assign to team')
  })

  it('words the setup badge with its plural', () => {
    expect(needsSetupBadgeText(russian, { branchOptions: 2, other: 0 })).toBe(
      russian.formatMessage(
        { id: 'automation.workflows.needsSetupBranch', defaultMessage: '' },
        { count: 2 }
      )
    )
    expect(needsSetupBadgeText(german, { branchOptions: 1, other: 0 })).toContain('1 Zweigoption')
  })

  it("words a run's events, and a failed action by its name", () => {
    expect(humanizeRunEventKind(german, 'started')).toBe('Gestartet')
    expect(humanizeRunEventKind(german, 'action_failed:add_tag')).toBe(
      'Aktion fehlgeschlagen: Tag hinzufügen'
    )
  })

  it('explains each template in the page language before creating a draft', () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const { when, then, setup } = template.preview
      for (const message of [when, then, setup]) {
        if (!message) continue
        for (const intl of [german, russian]) {
          expect(intl.formatMessage(message), message.id).not.toBe(message.defaultMessage)
        }
      }
    }
  })

  it('names every trigger a saved workflow may carry, page visits included', () => {
    for (const type of AUTHORABLE_TRIGGER_TYPES) {
      expect(triggerLabel(type), type).not.toBe(type)
      expect(german.formatMessage(AUTHORABLE_TRIGGER_MESSAGES[type]), type).toBe(
        de[AUTHORABLE_TRIGGER_MESSAGES[type].id as keyof typeof de]
      )
    }
    expect(triggerLabel('page.visited')).toBe('Visitor viewed a page')
  })

  it('words the fixed paths by key and keeps a path name a teammate wrote', () => {
    const assistant = { kind: 'let_assistant_answer' as const }
    expect(
      pathLabel(german, assistant, { key: 'escalated', label: 'If escalated to a human' })
    ).toBe(de['admin.automation.graph.path.escalated'])
    expect(
      pathLabel(german, { kind: 'request_csat' }, { key: '1', label: '😞 Very unhappy' })
    ).toBe(`😞 ${de['admin.automation.graph.rating.veryUnhappy']}`)
    // A branch path's key is the name a teammate gave it; it is never reworded.
    expect(pathLabel(german, { kind: 'branch' }, { key: 'continue', label: 'continue' })).toBe(
      'continue'
    )
  })
})
