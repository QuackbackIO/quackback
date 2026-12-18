import type { IntlShape } from 'react-intl'
import {
  branchPathName,
  conditionSummary,
  conditionNeedsSetup,
  resolveConditionField,
  isConditionField,
  type BranchPath,
  type EntityLabels,
  type TreeStep,
} from '../workflow-graph'
import { CARD_MESSAGES } from './step-content'
import { editorMessages as M } from './editor-messages'

export type Split = Extract<TreeStep, { kind: 'branch' }>

export function appendPath(step: Split, intl: IntlShape, otherwise = false) {
  const paths = step.paths.slice()
  const hasFallback = paths.at(-1)?.otherwise
  const keys = new Set(paths.map((p) => p.key))
  let i = paths.length + (hasFallback ? 0 : 1)
  let key = otherwise ? intl.formatMessage(M.otherwise) : branchPathName(intl, i)
  while (keys.has(key)) key = branchPathName(intl, ++i)
  const path: BranchPath = {
    key,
    condition: {},
    steps: [],
    ...(otherwise ? { otherwise: true } : {}),
  }
  paths.splice(paths.length - (hasFallback ? 1 : 0), 0, path)
  return { next: { ...step, paths }, key: path.key }
}

/** Only shorten equality tests when the split heading supplies the same
 * field for every row. Mixed fields, operators and groups keep their text. */
function commonField(step: Split) {
  let field: string | undefined
  for (const path of step.paths) {
    if (path.otherwise) continue
    const c = path.condition
    if (!('field' in c) || c.op !== 'eq' || (field && c.field !== field)) return
    field = c.field
  }
  return field && isConditionField(field) ? field : undefined
}

export function describeSplit(intl: IntlShape, step: Split, labels: EntityLabels) {
  const field = commonField(step)
  const { attributes, teams, personAttributes, companyAttributes, ticketTypes } = labels
  const meta =
    field &&
    resolveConditionField(
      intl,
      field,
      attributes,
      teams,
      personAttributes,
      companyAttributes,
      ticketTypes
    )
  return {
    title: meta ? intl.formatMessage(M.by, { field: meta.label }) : intl.formatMessage(M.split),
    hint: intl.formatMessage(M.ordered),
    paths: step.paths.map((path) => {
      if (path.otherwise) return intl.formatMessage(M.otherwise)
      const c = path.condition
      if (conditionNeedsSetup(c)) return intl.formatMessage(M.configure)
      if (meta && 'field' in c) {
        const value = String(c.value)
        if (meta.kind === 'boolean')
          return intl.formatMessage(value === 'true' ? CARD_MESSAGES.yes : CARD_MESSAGES.no)
        return meta.options?.find((o) => o.value === value)?.label ?? value
      }
      return conditionSummary(
        intl,
        c,
        attributes,
        teams,
        personAttributes,
        companyAttributes,
        ticketTypes
      )
    }),
  }
}

export function assignedTeam(path: BranchPath) {
  const first = path.steps[0]
  return first?.kind === 'action' && first.action.type === 'assign_team'
    ? { id: first.id, teamId: first.action.teamId }
    : undefined
}
