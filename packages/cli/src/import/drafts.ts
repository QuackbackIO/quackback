import { object, Problem, sanitize, usage, type Options, type Result } from '../result'
import { writeJson } from '../files'
import { protocolError, type Client } from '../api/client'
import { isId } from '../api/types'
import type { ImportReview } from '../api/wire.generated'

export function explainArticleConflict(
  error: unknown,
  step: 'plan' | 'review',
  replacing: boolean,
  profileFlag: string
) {
  if (!(error instanceof Problem) || error.code !== 'import_target_changed') return

  const language = `Run quackback settings get languages${profileFlag} and check defaultLanguage. If it changed, ask a workspace admin whether to restore the original main language.`
  if (error.details.record !== undefined) {
    error.details.hint = [
      error.details.hint,
      'A change to the main workspace language can also cause this.',
      language,
    ]
      .filter(Boolean)
      .join(' ')
  } else if (replacing) {
    const mapping =
      step === 'plan'
        ? 'Check targetCategoryId and authorId in the mapping. They must match the original category and author of each draft. '
        : ''
    error.details.hint =
      mapping +
      'The main workspace language must match each draft you replace. A new plan cannot change the draft language. ' +
      language
  }
}

// Keep ordinary v1 receipts compatible. Sync receipts explicitly state the
// number of replacements and identify every one, even on a no-op run.
export function validateChanges(updates: unknown, t: Record<string, unknown>, kind: unknown) {
  if (updates === undefined && t.update === undefined) return 0
  if (
    kind !== 'article' ||
    !Array.isArray(updates) ||
    updates.length !== t.update ||
    updates.length > 500
  )
    throw protocolError()
  const ids = new Set<string>()
  let previous = 0
  for (const u of updates) {
    if (
      !object(u) ||
      Object.keys(u).length !== 4 ||
      !isId(u.articleId, 'article') ||
      ids.has(u.articleId) ||
      typeof u.record !== 'number' ||
      !Number.isSafeInteger(u.record) ||
      u.record <= previous ||
      u.record > Number(t.rows) ||
      ![u.previous, u.proposed].every((h) => typeof h === 'string' && /^[a-f0-9]{64}$/.test(h))
    )
      throw protocolError()
    ids.add(u.articleId)
    previous = u.record
  }
  return updates.length
}

export function updateSummary(review: ImportReview) {
  if (!review.updates?.length) return []
  return [
    'Draft updates  ' +
      review.updates.length +
      ' · existing URLs retained · no publishing or deletions',
    ...review.updates
      .slice(0, 12)
      .map((u) => '  Record ' + u.record + ' in this plan → ' + u.articleId),
    ...(review.updates.length > 12
      ? ['  See the saved review for all ' + review.updates.length + ' records.']
      : []),
  ]
}

const sourceCheck =
  'A page ID, relative path or URL can match the wrong draft. For a different collection, copy the mapping file. Change "source" in the copy and plan again. Keep the original mapping for future updates.'

export function updateWarnings(review: ImportReview, profileFlag: string) {
  if (!review.updates?.length) return []
  return [
    sourceCheck,
    `Check each update by record number. Set PLAN_FILE to the saved plan path. Start with quackback docs diff "$PLAN_FILE" --record ${review.updates[0]!.record}${profileFlag}`,
  ]
}

type Text = { title: string; content: string }
function valid(v: unknown): v is Text {
  return (
    object(v) &&
    typeof v.title === 'string' &&
    typeof v.content === 'string' &&
    v.title.length <= 1024 &&
    v.content.length <= 200000 &&
    Object.keys(v).length === 2
  )
}
// Linear-space comparison suitable for very large single sections. Include
// every changed line and keep unchanged context around the changed region.
function lines(before: Text, source: Text) {
  const split = (text: Text) => [text.title, '', ...text.content.split(/\r?\n/)]
  const a = split(before),
    b = split(source)
  let prefix = 0,
    suffix = 0
  while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++
  if (prefix === a.length && prefix === b.length)
    return ['No visible source text changes. Inspect the link mapping.']
  while (
    suffix < Math.min(a.length, b.length) - prefix &&
    a[a.length - suffix - 1] === b[b.length - suffix - 1]
  )
    suffix++
  const line = (prefix: string) => (s: string) => prefix + ' ' + sanitize(s)
  return [
    '@@ line ' + (prefix + 1) + ' @@',
    ...a.slice(Math.max(0, prefix - 2), prefix).map(line(' ')),
    ...a.slice(prefix, a.length - suffix).map(line('-')),
    ...b.slice(prefix, b.length - suffix).map(line('+')),
    ...b.slice(b.length - suffix, b.length - suffix + 2).map(line(' ')),
  ]
}
export function draftPlanAdvice(flag: string) {
  return flag
    ? 'Run quackback docs plan' + flag + ' to create a draft sync review.'
    : 'Use a draft sync review from quackback docs plan.'
}

export async function diffDraft(
  client: Client,
  review: ImportReview,
  opts: Options
): Promise<Result> {
  const pending = review.updates
  if (!pending) usage(draftPlanAdvice(client.profileFlag))
  if (!pending.length) {
    if (opts.record) usage('No existing drafts will be changed by this plan.')
    return { data: { updates: [] }, human: 'No existing draft text will be replaced.' }
  }
  if (!opts.record && pending.length > 1)
    usage(
      'Use --record with a record number in this plan. Choices include ' +
        pending
          .slice(0, 8)
          .map((u) => u.record)
          .join(', ') +
        '.'
    )
  if (opts.record !== undefined && !/^[1-9][0-9]{0,2}$/.test(opts.record))
    usage('Use a one-based record number.')
  const row = opts.record ? pending.find((item) => item.record === Number(opts.record)) : pending[0]
  if (!row) usage('Choose one of the changed draft record numbers in this plan.')
  const { data } = await client.request('/imports/plans/' + review.planId + '/diff', {
    query: { record: String(row.record) },
  })
  if (
    !object(data) ||
    data.planId !== review.planId ||
    data.snapshot !== review.snapshot ||
    data.workspaceId !== review.workspaceId ||
    data.articleId !== row.articleId ||
    data.record !== row.record ||
    !valid(data.before) ||
    !valid(data.source) ||
    Object.keys(data).length !== 7
  )
    throw protocolError()
  const note = 'The incoming Markdown shows source links before conversion to destination URLs.'
  const warnings =
    data.before.title === data.source.title
      ? [sourceCheck]
      : ['The title changed. Check that this is the same page.', sourceCheck]
  const meta = { note, warnings }
  if (opts.out) {
    await writeJson(opts.out, data)
    return {
      data: { articleId: row.articleId, record: row.record, saved: true },
      human: ['Saved the private comparison to ' + sanitize(opts.out) + '.', ...warnings].join(
        '\n'
      ),
      meta,
    }
  }
  return {
    data,
    meta,
    get human() {
      return [
        'Draft ' + row.articleId + ' · record ' + row.record,
        ...warnings,
        note,
        '--- Current draft',
        '+++ Staged source',
        ...lines(data.before as Text, data.source as Text),
      ].join('\n')
    },
  }
}
