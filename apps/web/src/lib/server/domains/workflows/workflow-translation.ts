/**
 * Workflow messages sent in the customer's language.
 *
 * While conversations are translated automatically, a workflow sends each block's words (the body, reply
 * button and select option labels, the rating comment prompt, and the
 * fallback text of a `{token|fallback}`) in the customer's language. The
 * block is translated as authored, before its `{token}`s are filled in, so one
 * translation serves every customer who reads that language; the result is
 * kept in `workflow_block_translations`, keyed by a hash of the block's words
 * and the language they are written in.
 *
 * Before the model sees the body, each `{token}` becomes a ⟦V0⟧ mark, and the
 * Markdown masking shared with the other translations (translation-text.ts)
 * hides code, link targets and rich nodes. A result is used only when it
 * keeps every mark once, answers every label, keeps labels within their
 * limits, and passes the shared checks; anything else sends the original.
 * Nothing here throws to the caller: a failure sends the original, and a run
 * never waits longer than the call's deadline.
 *
 * Option keys and ids never change, so a reply still matches its branch and
 * stores the same value; only the label a customer reads is translated.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { JSONContent } from '@tiptap/core'
import type { WorkflowId } from '@quackback/ids'
import {
  db,
  and,
  eq,
  workflowBlockTranslations,
  type TiptapContent,
  type WorkflowBlockTranslatedLabels,
} from '@/lib/server/db'
import { templateTokenPattern } from '@/lib/shared/workflows/interpolate'
import { callTranslationModel } from '@/lib/server/domains/ai/translate-call'
import { wrapUntrustedText } from '@/lib/server/domains/assistant/injection-guard'
import {
  prepareTranslationText,
  restoreTranslationText,
} from '@/lib/server/translation/translation-text'
import {
  addedTargets,
  checkTranslation,
  cutRunOnLinks,
  inexactLinkTargets,
} from '@/lib/server/translation/translation-checks'
import {
  EMPTY_GLOSSARY,
  glossaryFor,
  glossaryHashPart,
  glossaryPromptLines,
  type TranslationGlossary,
} from '@/lib/server/translation/glossary'
import { MAX_BUTTON_LABEL, MAX_CSAT_COMMENT_PROMPT } from './workflow.schemas'
import type { BlockSendSpec } from './action.executor'
import { safeAiError } from '@/lib/server/domains/ai/safe-error'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'workflow-translation' })

export const WORKFLOW_TRANSLATION_PIPELINE_STEP = 'workflow_translation'
/** The longest a send waits for a translation before sending the original. */
export const WORKFLOW_TRANSLATION_DEADLINE_MS = 15_000

/** A block a workflow sends words in (every kind but the reply-time line). */
export type TranslatableBlock = Exclude<BlockSendSpec, { kind: 'replyTime' }>

/** One `{token}` of the body, by its ⟦V⟧ mark number. */
interface TemplateVariable {
  name: string
  fallback: string | null
}

/** What one label slot holds, in the order the labels go to the model. */
type LabelSlot =
  | { kind: 'option'; key: string; max: number }
  | { kind: 'commentPrompt'; max: number }
  | { kind: 'fallback'; index: number; max: number }

const variableMark = (i: number) => `⟦V${i}⟧`
const VARIABLE_MARK = /⟦\s*V\s*(\d+)\s*⟧/g

/** Swap every `{token}` in the body's text for a ⟦V⟧ mark. Escaped braces stay. */
export function maskTemplateVariables(body: TiptapContent): {
  body: TiptapContent
  variables: TemplateVariable[]
} {
  const variables: TemplateVariable[] = []
  const walk = (node: JSONContent): JSONContent => {
    if (typeof node.text === 'string') {
      const text = node.text.replace(
        templateTokenPattern(),
        (match, name?: string, fallback?: string) => {
          if (!name) return match
          variables.push({ name, fallback: fallback ?? null })
          return variableMark(variables.length - 1)
        }
      )
      return { ...node, text }
    }
    if (node.content) return { ...node, content: node.content.map(walk) }
    return node
  }
  return { body: walk(body as JSONContent) as TiptapContent, variables }
}

/** Put each `{token}` back, with its translated fallback. */
function unmaskTemplateVariables(
  body: TiptapContent,
  variables: TemplateVariable[],
  fallbacks: Map<number, string>
): TiptapContent {
  const walk = (node: JSONContent): JSONContent => {
    if (typeof node.text === 'string') {
      const text = node.text.replace(VARIABLE_MARK, (match, i: string) => {
        const variable = variables[Number(i)]
        if (!variable) return match
        const fallback = fallbacks.get(Number(i)) ?? variable.fallback
        return fallback === null ? `{${variable.name}}` : `{${variable.name}|${fallback}}`
      })
      return { ...node, text }
    }
    if (node.content) return { ...node, content: node.content.map(walk) }
    return node
  }
  return walk(body as JSONContent) as TiptapContent
}

/**
 * The longest translation of words the authoring schema puts no limit on (a
 * select option's label, a token's fallback): room for a language that needs
 * several times the characters, never less than a button label's limit.
 */
export function uncappedLabelMax(source: string): number {
  return Math.max(MAX_BUTTON_LABEL, source.length * 4)
}

function optionsOf(block: TranslatableBlock): Array<{ key: string; label: string }> {
  if (block.kind === 'buttons') return block.options.map((o) => ({ key: o.key, label: o.label }))
  if (block.kind === 'collect' && block.fieldType === 'select') {
    return (block.options ?? []).map((o) => ({ key: o.id, label: o.label }))
  }
  return []
}

/** The words of a block that are translated, as one hashable value. */
function translatableWords(block: TranslatableBlock) {
  return {
    kind: block.kind,
    body: block.body,
    options: optionsOf(block),
    commentPrompt: block.kind === 'csat' ? (block.commentPrompt ?? null) : null,
  }
}

/** Stable across sends; changes when the block's words, their language or the glossary change. */
export function blockSourceHash(
  block: TranslatableBlock,
  sourceLocale: string,
  glossary: TranslationGlossary = EMPTY_GLOSSARY
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        sourceLocale,
        words: translatableWords(block),
        glossary: glossaryHashPart(glossary),
      })
    )
    .digest('hex')
}

export function buildBlockTranslationPrompt(input: {
  markdown: string
  labels: string[]
  targetLocale: string
  glossary?: TranslationGlossary
}): { system: string; user: string } {
  const system = `You translate the messages an automated customer-support workflow sends to customers.
Translate into the locale "${input.targetLocale}". The input is JSON: "body" is Markdown, and
"labels" are short button labels, choices and prompts. Keep a friendly, natural tone.
Preserve all Markdown formatting. Keep every token written like ⟦V0⟧, ⟦C0⟧, ⟦I0⟧, ⟦U0⟧,
⟦P0⟧ or ⟦N0⟧ exactly as it is, once, in the matching place. Return one translated label
for each label, in the same order, each as short as the original.${glossaryPromptLines(input.glossary ?? EMPTY_GLOSSARY)}

Return strict JSON only:
{"body": "string", "labels": ["string"]}

Example output:
{"body": "Bonjour ⟦V0⟧ ! Comment pouvons-nous vous aider ?", "labels": ["Facturation", "Problème technique"]}`
  const user = wrapUntrustedText(
    'Workflow message to translate',
    JSON.stringify({ body: input.markdown, labels: input.labels })
  )
  return { system, user }
}

const BlockTranslationSchema = z.object({
  body: z.string(),
  labels: z.array(z.string()),
})
export type BlockTranslationAnswer = z.infer<typeof BlockTranslationSchema>

/** What a block translation is made from: the masked body and the label slots. */
export interface PreparedBlock {
  markdown: string
  prepared: ReturnType<typeof prepareTranslationText>
  maskedBody: TiptapContent
  variables: TemplateVariable[]
  slots: LabelSlot[]
  labels: string[]
}

export function prepareBlock(block: TranslatableBlock): PreparedBlock {
  const { body: maskedBody, variables } = maskTemplateVariables(block.body)
  const prepared = prepareTranslationText(maskedBody)
  const slots: LabelSlot[] = []
  const labels: string[] = []
  for (const option of optionsOf(block)) {
    // Reply buttons have an authored limit; select options have none.
    const max = block.kind === 'buttons' ? MAX_BUTTON_LABEL : uncappedLabelMax(option.label)
    slots.push({ kind: 'option', key: option.key, max })
    labels.push(option.label)
  }
  if (block.kind === 'csat' && block.commentPrompt) {
    slots.push({ kind: 'commentPrompt', max: MAX_CSAT_COMMENT_PROMPT })
    labels.push(block.commentPrompt)
  }
  variables.forEach((v, index) => {
    if (v.fallback) {
      slots.push({ kind: 'fallback', index, max: uncappedLabelMax(v.fallback) })
      labels.push(v.fallback)
    }
  })
  return { markdown: prepared.markdown, prepared, maskedBody, variables, slots, labels }
}

/** A translation ready to store, or null when it fails any rule. */
export interface CheckedBlockTranslation {
  bodyJson: TiptapContent
  labels: WorkflowBlockTranslatedLabels
}

/**
 * Accept the model's answer only when every ⟦V⟧ mark is kept once, every
 * label is answered within its limit (and a fallback has no braces), and the
 * body passes the shared translation checks.
 */
export function acceptBlockTranslation(
  source: PreparedBlock,
  answer: BlockTranslationAnswer
): CheckedBlockTranslation | null {
  if (answer.labels.length !== source.labels.length) return null
  for (let i = 0; i < source.variables.length; i++) {
    const marks = answer.body.match(new RegExp(`⟦\\s*V\\s*${i}\\s*⟧`, 'g')) ?? []
    if (marks.length !== 1) return null
  }
  const extra = [...answer.body.matchAll(VARIABLE_MARK)].some(
    (m) => Number(m[1]) >= source.variables.length
  )
  if (extra) return null

  const labels: WorkflowBlockTranslatedLabels = {}
  const fallbacks = new Map<number, string>()
  for (const [i, slot] of source.slots.entries()) {
    const label = answer.labels[i].trim()
    if (!label || label.length > slot.max) return null
    if (slot.kind === 'option') labels.options = { ...labels.options, [slot.key]: label }
    else if (slot.kind === 'commentPrompt') labels.commentPrompt = label
    else {
      if (/[{}]/.test(label)) return null
      fallbacks.set(slot.index, label)
    }
  }

  // A written address followed by Chinese, Japanese or Thai words comes back
  // linked together with them; the link is cut back to the source's address.
  const body = cutRunOnLinks(
    source.maskedBody,
    restoreTranslationText(answer.body, source.prepared).contentJson
  )
  const check = checkTranslation({
    // The checks compare bodies; a block has no title of its own.
    source: { title: 'block', body: source.maskedBody },
    result: { title: 'block', body },
  })
  if (!check.ok) return null
  // The help center's checks look for what a translation lost; a block goes to
  // the customer unreviewed, so it may not gain a link, image or address
  // either, and each link goes exactly where one of the source's goes.
  if (addedTargets(source.maskedBody, body).length > 0) return null
  if (inexactLinkTargets(source.maskedBody, body).length > 0) return null
  return {
    bodyJson: unmaskTemplateVariables(body, source.variables, fallbacks),
    labels,
  }
}

/** The block with its translated words; keys, ids and settings unchanged. */
export function applyBlockTranslation(
  block: TranslatableBlock,
  translation: CheckedBlockTranslation
): TranslatableBlock {
  const label = (key: string, original: string) => translation.labels.options?.[key] ?? original
  switch (block.kind) {
    case 'buttons':
      return {
        ...block,
        body: translation.bodyJson,
        options: block.options.map((o) => ({ ...o, label: label(o.key, o.label) })),
      }
    case 'collect':
      return {
        ...block,
        body: translation.bodyJson,
        ...(block.options
          ? { options: block.options.map((o) => ({ ...o, label: label(o.id, o.label) })) }
          : {}),
      }
    case 'csat':
      return {
        ...block,
        body: translation.bodyJson,
        ...(block.commentPrompt
          ? { commentPrompt: translation.labels.commentPrompt ?? block.commentPrompt }
          : {}),
      }
    default:
      return { ...block, body: translation.bodyJson }
  }
}

async function readCached(key: {
  workflowId: WorkflowId
  nodeId: string
  locale: string
  sourceHash: string
}) {
  const [row] = await db
    .select()
    .from(workflowBlockTranslations)
    .where(
      and(
        eq(workflowBlockTranslations.workflowId, key.workflowId),
        eq(workflowBlockTranslations.nodeId, key.nodeId),
        eq(workflowBlockTranslations.locale, key.locale),
        eq(workflowBlockTranslations.sourceHash, key.sourceHash)
      )
    )
    .limit(1)
  return row ?? null
}

export interface TranslateBlockInput {
  workflowId: WorkflowId
  nodeId: string
  block: TranslatableBlock
  sourceLocale: string
  targetLocale: string
  deadlineMs?: number
}

/**
 * The block in the customer's language, from the cache or one model call, or
 * null to send the original. Never throws.
 */
export async function translateBlockForSend(
  input: TranslateBlockInput
): Promise<TranslatableBlock | null> {
  const locale = input.targetLocale.trim().toLowerCase()
  const glossary = await glossaryFor(locale)
  const sourceHash = blockSourceHash(input.block, input.sourceLocale, glossary)
  const key = { workflowId: input.workflowId, nodeId: input.nodeId, locale, sourceHash }
  try {
    const cached = await readCached(key)
    if (cached) {
      if (!cached.checkOk || !cached.bodyJson) return null
      return applyBlockTranslation(input.block, {
        bodyJson: cached.bodyJson,
        labels: cached.labels,
      })
    }

    const source = prepareBlock(input.block)
    const { system, user } = buildBlockTranslationPrompt({
      markdown: source.markdown,
      labels: source.labels,
      targetLocale: locale,
      glossary,
    })
    const answer = await callTranslationModel({
      feature: 'workflowTranslation',
      pipelineStep: WORKFLOW_TRANSLATION_PIPELINE_STEP,
      label: 'workflow translation',
      // Counted, never blocking: a run must not stall on the allowance.
      allowance: 'count',
      system,
      user,
      metadata: { workflowId: input.workflowId, nodeId: input.nodeId, targetLocale: locale },
      outputSchema: BlockTranslationSchema,
      signal: AbortSignal.timeout(input.deadlineMs ?? WORKFLOW_TRANSLATION_DEADLINE_MS),
    })
    // No AI, or the dial is off: nothing is stored, so a later send tries again.
    if (!answer) return null

    const checked = acceptBlockTranslation(source, answer)
    await db
      .insert(workflowBlockTranslations)
      .values({
        ...key,
        bodyJson: checked?.bodyJson ?? null,
        labels: checked?.labels ?? {},
        checkOk: checked !== null,
      })
      .onConflictDoNothing()
    if (!checked) {
      log.warn(
        { workflow_id: input.workflowId, node_id: input.nodeId, locale },
        'workflow translation failed its checks; sending the original'
      )
      return null
    }
    return applyBlockTranslation(input.block, checked)
  } catch (err) {
    log.warn(
      { ai_error: safeAiError(err), workflow_id: input.workflowId, node_id: input.nodeId, locale },
      'workflow translation unavailable; sending the original'
    )
    return null
  }
}
