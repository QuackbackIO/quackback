import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ru from '@/locales/ru.json'
import { needsSetupBadgeText, workflowStepSummary } from '../workflows-manager'
import { humanizeRunEventKind } from '../workflow-runs-sheet'
import { TEMPLATE_CHIP_MESSAGES } from '../workflow-templates'
import { AUTHORABLE_TRIGGER_MESSAGES, triggerLabel } from '../workflow-graph'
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

  it("words a template chip's count with the language's plural", () => {
    expect(german.formatMessage(TEMPLATE_CHIP_MESSAGES.teams, { count: 1 })).toBe(
      '1 Team auszuwählen'
    )
    expect(russian.formatMessage(TEMPLATE_CHIP_MESSAGES.tags, { count: 5 })).toBe('Выбрать 5 тегов')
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
})
