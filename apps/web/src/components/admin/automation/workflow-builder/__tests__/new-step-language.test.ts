/**
 * A step the palette inserts is worded in the teammate's language where only
 * teammates read it: a new branch's path names and the "empty message" a new
 * message-like step shows on its card and outline row.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import {
  blockBodyPreview,
  createStep,
  deriveOutline,
  insertStepAt,
  newTree,
  ROOT_LOCATION,
  type TreeStep,
} from '../../workflow-graph'

const LOCALES = join(import.meta.dirname, '../../../../../locales')

function intlFor(locale: string) {
  const messages = JSON.parse(readFileSync(join(LOCALES, `${locale}.json`), 'utf8')) as Record<
    string,
    string
  >
  return createIntl({ locale, messages })
}

const german = intlFor('de')
const arabic = intlFor('ar')

describe('a new step in the teammate language', () => {
  it("names a new branch's paths in German and Arabic", () => {
    const de = createStep(newTree(), 'branch', german) as Extract<TreeStep, { kind: 'branch' }>
    expect(de.paths.map((p) => p.key)).toEqual(['Pfad 1', 'Ansonsten'])
    const ar = createStep(newTree(), 'branch', arabic) as Extract<TreeStep, { kind: 'branch' }>
    expect(ar.paths.map((p) => p.key)).toEqual(['المسار 1', 'وإلا'])
  })

  it('moves the steps after a new branch into its first worded path', () => {
    let tree = newTree()
    const wait = createStep(tree, 'wait', german)
    tree = insertStepAt(tree, ROOT_LOCATION, 0, wait)
    const branch = createStep(tree, 'branch', german)
    tree = insertStepAt(tree, ROOT_LOCATION, 0, branch)
    const [inserted] = tree.steps as Extract<TreeStep, { kind: 'branch' }>[]
    expect(inserted.paths[0]).toMatchObject({ key: 'Pfad 1', steps: [wait] })
    expect(inserted.paths[1]).toMatchObject({ key: 'Ansonsten', steps: [] })
  })

  it('says a new message is empty in German, and keeps a written body', () => {
    const step = createStep(newTree(), 'message', german) as Extract<TreeStep, { kind: 'message' }>
    expect(blockBodyPreview(german, step.body)).toBe('Leere Nachricht')
    expect(blockBodyPreview(arabic, undefined)).toBe('رسالة فارغة')
    const body = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hallo' }] }],
    }
    expect(blockBodyPreview(german, body)).toBe('Hallo')
  })

  it('shows no English on the outline rows of new steps', () => {
    let tree = newTree()
    for (const kind of ['message', 'branch'] as const) {
      tree = insertStepAt(tree, ROOT_LOCATION, tree.steps.length, createStep(tree, kind, german))
    }
    const labels = deriveOutline(german, tree, 'Auslöser', new Map()).map((entry) => entry.label)
    expect(labels).toContain('Leere Nachricht')
    expect(labels.join(' ')).not.toMatch(/Empty message|Path \d/)
    expect(labels.some((label) => label.includes('Pfad 1'))).toBe(true)
  })
})
