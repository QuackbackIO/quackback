import { isDeepStrictEqual } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { lstat } from 'node:fs/promises'
import {
  failure,
  object,
  Problem,
  positive,
  sanitize,
  usage,
  type Options,
  type Result,
} from '../result'
import { readArtifact, target, verifyTarget, type Target } from '../api/plans'
import { connect } from '../api/profiles'
import { protocolError, uncertain } from '../api/client'
import { isId, requireId } from '../api/types'
import { confirm } from '../prompt'
import {
  diffOption,
  mapOption,
  pageOptions,
  outOption,
  reportOption,
  sourceOption,
  yesOption,
  type Spec,
} from '../registry'
import { writeJson } from '../files'
import { readMapping } from './mapping'
import { batchLabel, batchSummary, sourceRecords } from './batches'
import { inspect, planning } from './inspect'
import { websitePlan, websitePaths } from './website'
import {
  diffDraft,
  draftPlanAdvice,
  explainArticleConflict,
  validateChanges,
  updateSummary,
  updateWarnings,
} from './drafts'
import { selection, selectionBlockers } from './prepare'
import { omissionLines, safeImportLabel, type Omission } from './report'

const kind = 'quackback.import'
const scope = 'write:settings + destination read/write'
const permission = 'settings.manage + destination permissions'
const plans = '/imports/plans'
const runs = '/imports/runs'
import { responseFields } from '../api/wire.generated'
import type { ImportPlanInput, ImportReview as Review, ApplyInput } from '../api/wire.generated'
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

const only = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((name) => keys.includes(name))
const exclusionFields = [
  'columns',
  'tables',
  'relatedRecords',
  'authorEmails',
  'voteTotals',
] as const

function review(value: unknown, workspace: string): Review {
  if (
    !object(value) ||
    !only(value, responseFields['POST /imports/plans']) ||
    value.workspaceId !== workspace ||
    !isId(value.planId, 'import_run') ||
    !hash(value.snapshot) ||
    !hash(value.sourceDigest) ||
    !hash(value.mappingDigest) ||
    typeof value.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    new Date(value.expiresAt).toISOString() !== value.expiresAt ||
    !object(value.excluded) ||
    !only(value.excluded, exclusionFields)
  )
    throw protocolError()
  for (const name of exclusionFields) if (!count(value.excluded[name])) throw protocolError()
  const t = value.totals,
    d = value.destination
  if (
    !object(t) ||
    !only(t, ['rows', 'create', 'update', 'unchanged']) ||
    !count(t.rows) ||
    !count(t.create) ||
    !count(t.unchanged) ||
    t.rows !== t.create + t.unchanged + validateChanges(value.updates, t, value.kind) ||
    !t.rows ||
    t.rows > 500
  )
    throw protocolError()
  if (
    !object(d) ||
    !only(d, ['id', 'name', 'visibility', 'revision', 'authorId', 'locale']) ||
    typeof d.name !== 'string' ||
    d.name.length > 1024 ||
    !hash(d.revision)
  )
    throw protocolError()
  if (value.kind === 'article') {
    if (
      value.historicalVotes !== undefined ||
      !isId(d.id, 'kb_category') ||
      !isId(d.authorId, 'principal') ||
      d.visibility !== 'draft' ||
      typeof d.locale !== 'string' ||
      d.locale.length > 35
    )
      throw protocolError()
  } else if (
    value.kind !== 'post' ||
    !count(value.historicalVotes) ||
    d.authorId !== undefined ||
    d.locale !== undefined ||
    !isId(d.id, 'board') ||
    (d.visibility !== 'public' && d.visibility !== 'private')
  )
    throw protocolError()
  return value as unknown as Review
}

function approvalWarnings(v: Review, profileFlag: string) {
  const visibility = v.destination.visibility
  const audience =
    visibility === 'public'
      ? 'PUBLIC · Imported posts are visible to everyone immediately.'
      : visibility === 'private'
        ? 'Team only · Only your team can see the imported posts.'
        : v.totals.update
          ? 'This replaces the drafts marked for update. Articles stay as unpublished drafts.'
          : 'Articles stay as unpublished drafts.'
  return [
    audience,
    'There is no import undo command. Check the destination and counts before you approve.',
    ...updateWarnings(v, profileFlag),
  ]
}

function updateMeta(v: Review, warnings: string[]) {
  return v.updates?.length ? { warnings } : {}
}

function savedOmissions(value: unknown): Omission[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) usage('Check the list of pages left out of the plan.')
  return value.map((item: unknown) => {
    if (object(item)) {
      if (typeof item.folder === 'string' && count(item.pages))
        return { folder: safeImportLabel(item.folder), pages: item.pages }
      if (
        typeof item.file === 'string' &&
        Array.isArray(item.reasons) &&
        item.reasons.length &&
        item.reasons.every((reason: unknown) => typeof reason === 'string')
      )
        return { file: safeImportLabel(item.file), reasons: item.reasons.map(safeImportLabel) }
    }
    usage('Check the list of pages left out of the plan.')
  })
}

function summary(origin: string, v: Review, warnings: string[], omissions: Omission[] = []) {
  const d = v.destination
  return [
    'Workspace    ' + origin + ' · ' + v.workspaceId,
    'Destination  ' + sanitize(d.name) + ' · ' + d.id,
    ...(v.kind === 'article'
      ? ['Author       ' + d.authorId + ' · ' + sanitize(d.locale)]
      : ['Authors      Historical display names only. No account access or invitations.']),
    'Records      ' +
      v.totals.rows +
      ' ' +
      v.kind +
      's · ' +
      v.totals.create +
      ' new · ' +
      v.totals.unchanged +
      ' unchanged',
    ...updateSummary(v),
    ...(v.historicalVotes
      ? ['Votes        ' + v.historicalVotes + ' historical votes · counts only']
      : []),
    'Excluded     ' +
      (Object.entries(v.excluded)
        .filter(([, n]) => n > 0)
        .map(([key, n]) => n + ' ' + sanitize(key))
        .join(' · ') || (omissions.length ? 'Local pages listed below' : 'None')),
    ...omissionLines(omissions),
    'Review       ' + v.planId + ' · expires ' + v.expiresAt,
    ...warnings,
  ].join('\n')
}

// Switching languages can swap in a translation or relabel an article (a record
// conflict). A draft can also keep its old language and block the whole update.
async function plan(source: string, opts: Options): Promise<Result> {
  if (!opts.map || !opts.out)
    usage('Use --map with a reviewed mapping and --out with a new plan filename.')
  const prior = await lstat(opts.out).catch((e) => {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') usage('Cannot inspect the output path.')
  })
  if (prior) throw new Problem('file_exists', 'Select a new plan path before uploading.')
  const map = await readMapping(opts.map)
  if (!map) usage('Choose an import mapping.')
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(source)) {
    if (opts.allowExcludedPages || opts.skipUnsupportedPages)
      usage('Use page exclusions with local documentation only.')
    if (opts.batch !== undefined)
      usage(
        'Use --batch with local documentation or feedback files only. Website imports take one URL per plan.'
      )
    const website = await websitePlan(source, map, opts)
    if (website.result) return website.result
    const { body, meta, destination, count, human } = website
    const v = review(website.review, destination.workspaceId)
    if (
      v.kind !== 'article' ||
      !!v.updates !== !!opts.updateDrafts ||
      v.mappingDigest !== body.mappingDigest ||
      v.destination.id !== body.categoryId ||
      v.destination.authorId !== body.authorId ||
      v.totals.rows !== count ||
      Object.values(v.excluded).some(Boolean)
    )
      throw protocolError()
    if (opts.report)
      await writeJson(opts.report, {
        schemaVersion: 1,
        data: meta.discovery,
        error: null,
        meta: { planId: v.planId, snapshot: v.snapshot },
      })
    await writeJson(opts.out, { version: 1, kind, destination, review: v, website: true })
    const warnings = approvalWarnings(v, website.profileFlag)
    return {
      data: v,
      meta: { ...meta, planWritten: true, ...updateMeta(v, warnings) },
      exit: opts.exitCode && (v.totals.create || v.totals.update) ? 10 : 0,
      human:
        human +
        '\n' +
        summary(destination.origin, v, warnings) +
        '\nPrivate reference saved. Nothing has been applied.',
    }
  }
  if (opts.report)
    usage(
      'Use --report with import inspect for local files, or with import plan for a public website.'
    )
  const scan = await inspect(source, opts, map)
  const blockers = selectionBlockers(scan, opts)
  if (scan.exit || (scan.unit === 'articles' && blockers.length)) {
    const next = planning(scan, opts, map)
    const result = scan.result(opts.verbose, next.status)
    result.meta = { ...result.meta, planning: next }
    if (!scan.exit) {
      result.error = {
        code: 'unsupported_selection',
        message: next.message,
        hint: scan.issues.length
          ? 'Use quackback import inspect <source> --verbose to see the affected files.'
          : undefined,
      }
      result.exit = 1
    }
    return result
  }
  const { inputs, batch, batches } = selection(scan, map, opts)
  if (!inputs)
    throw new Problem(
      'unsupported_selection',
      batchSummary(batches) +
        ' Run quackback import inspect with the same source, --map and exclusions. Then use one --batch ID per plan.'
    )
  const { client, me, destination } = await target(opts)
  if (me.capabilities[inputs.kind === 'post' ? 'importPosts' : 'importDrafts'] !== true)
    throw new Problem(
      'import_unavailable',
      'This server or key cannot stage the selected transfer.',
      1,
      {
        hint:
          inputs.kind === 'post'
            ? `Run quackback auth status${client.profileFlag} to check importPosts. Staging needs write:settings, settings.manage and feedback permissions for reading private posts, creating posts and setting authors.`
            : `Run quackback auth status${client.profileFlag} to check importDrafts. Staging needs write:settings, settings.manage and Help Center management access.`,
      }
    )
  const body: ImportPlanInput = { ...inputs, workspaceId: destination.workspaceId }
  const response = await client.request(plans, { method: 'POST', body }).catch((error: unknown) => {
    // Add the hint before wrapping a numbered error with its source file.
    if (inputs.kind === 'article')
      explainArticleConflict(error, 'plan', !!opts.updateDrafts, client.profileFlag)
    // The server counts from one within the submitted plan. Use the same
    // source numbers as the offline report. Never send local paths to the server.
    if (
      error instanceof Problem &&
      error.details.record &&
      (error.details.serverCode?.startsWith('IMPORT_') ||
        error.details.serverCode === 'INVALID_IMPORT_ROW') &&
      error.status &&
      error.status >= 400 &&
      error.status < 500
    ) {
      if (batch) {
        const local = error.details.record
        const record = sourceRecords(batch)[local - 1]
        const file =
          record && inputs.kind === 'article'
            ? safeImportLabel(scan.articles[record - 1]!.path)
            : undefined
        throw new Problem(
          error.code,
          record
            ? 'Check import record ' +
                record +
                ' in the full export (batch ' +
                batch.number +
                ', record ' +
                local +
                ').' +
                (file ? ' Check ' + file + '.' : '')
            : 'Check batch ' + batch.number + '. The server returned an invalid record number.',
          error.exit,
          { ...error.details, record, file },
          error.status
        )
      }
      if (inputs.kind !== 'article') throw error
      const article = scan.articles[error.details.record - 1]
      if (article) {
        const file = safeImportLabel(article.path)
        throw new Problem(
          error.code,
          error.message + ' Check ' + file + '.',
          error.exit,
          { ...error.details, file },
          error.status
        )
      }
    }
    throw error
  })
  const v = review(response.data, destination.workspaceId)
  if (
    !!v.updates !== !!opts.updateDrafts ||
    v.sourceDigest !== body.sourceDigest ||
    v.mappingDigest !== body.mappingDigest ||
    v.kind !== body.kind ||
    v.totals.rows !== body.records.length ||
    !isDeepStrictEqual(v.excluded, body.excluded) ||
    (body.kind === 'post'
      ? v.destination.id !== body.boardId ||
        v.destination.visibility !== body.visibility ||
        v.historicalVotes !== body.records.reduce((sum, row) => sum + row.voteCount, 0)
      : v.destination.id !== body.categoryId || v.destination.authorId !== body.authorId)
  )
    throw protocolError()
  // Keep the local batch label outside the server review. Only the review
  // identifies the staged changes when the caller applies this plan.
  const local = {
    ...(batch ? { batch } : {}),
    ...(scan.omissions.length ? { omissions: scan.omissions } : {}),
  }
  const artifact = { version: 1, kind, destination, review: v, ...local }
  await writeJson(opts.out, artifact)
  const warnings = approvalWarnings(v, client.profileFlag)
  return {
    data: v,
    meta: {
      ...client.destination,
      uploaded: true,
      planWritten: true,
      applied: false,
      ...updateMeta(v, warnings),
      ...local,
    },
    exit: opts.exitCode && (v.totals.create || v.totals.update) ? 10 : 0,
    human:
      (batch ? batchLabel(batch) + '\n' : '') +
      (batch && 'reordered' in batch && batch.reordered
        ? 'Linked articles stay together. New drafts can appear in a different order.\n'
        : '') +
      summary(client.origin, v, warnings, scan.omissions) +
      (batch
        ? '\nThe private plan file includes the batch ID and plan ID. This command did not apply changes.'
        : '\nPrivate reference saved. Nothing has been applied.'),
  }
}

function runResult(
  data: unknown,
  expectedId: string,
  destination: Target,
  profileFlag: string
): Result {
  if (!object(data) || data.runId !== expectedId) throw protocolError()
  const meta = { ...destination, complete: data.status === 'completed' }
  if (data.status === 'completed') {
    const v = review(data.summary, destination.workspaceId)
    if (v.planId !== expectedId) throw protocolError()
    return {
      data: { runId: expectedId, status: 'completed', summary: v },
      meta,
      human: `Completed ${expectedId} · ${v.totals.create} created · ${v.totals.update ? String(v.totals.update) + ' updated · ' : ''}${v.totals.unchanged} unchanged.\nCheck with quackback import verify ${expectedId}${profileFlag}`,
    }
  }
  if (data.status === 'failed')
    return {
      data: { runId: expectedId, status: 'failed' },
      meta,
      exit: 1,
      error: {
        code: 'import_failed',
        message: 'The import failed. Review the run before planning another transfer.',
      },
    }
  if (data.status === 'pending' || data.status === 'running')
    return {
      data: { runId: expectedId, status: data.status },
      meta,
      exit: 13,
      human: `Import ${expectedId} is still running. Check with quackback import status ${expectedId}${profileFlag}`,
    }
  throw protocolError()
}

async function loadPlan(
  file: string,
  opts: Options,
  syncOnly: boolean,
  action: 'apply' | 'diff' = 'diff'
) {
  // Up to 10,000 local page labels can exceed the normal 1 MiB plan limit.
  const artifact = await readArtifact(file, kind, 16 * 1024 * 1024)
  const omissions = savedOmissions(artifact.omissions)
  const expected = artifact.destination as Target
  const saved = review(artifact.review, expected.workspaceId)
  if (syncOnly && (saved.kind !== 'article' || !saved.updates)) usage(draftPlanAdvice)
  const client = await connect(opts)
  // For apply, these reads happen before approval. A lost write response needs reconciliation.
  function readError(error: unknown): never {
    if (
      action === 'apply' &&
      error instanceof Problem &&
      ['timeout', 'connection_failed', 'rate_limited', 'server_error', 'invalid_response'].includes(
        error.code
      )
    ) {
      const check =
        error.details.hint ?? 'Wait a moment. Check your connection and the workspace URL.'
      error.details.hint =
        `This attempt did not send an apply request. ${check} ` +
        'If you tried this plan earlier, check the original workspace and key. Use the same profile or environment settings. ' +
        `Run quackback import status ${saved.planId}${client.profileFlag} before you retry. Keep the same plan file.`
    }
    throw error
  }
  const { destination } = await verifyTarget(client, expected).catch(readError)
  const current = await client
    .request(plans + '/' + saved.planId)
    .then(({ data }) => review(data, destination.workspaceId))
    .catch(readError)
  if (!isDeepStrictEqual(current, saved))
    throw new Problem(
      'stale_plan',
      'The staged review differs from the selected file. Create and check a new plan.'
    )
  return { current, client, destination, omissions, website: artifact.website === true }
}
async function apply(file: string, opts: Options, syncOnly = false): Promise<Result> {
  const loaded = await loadPlan(file, opts, syncOnly, 'apply')
  const { current, client, destination, omissions, website } = loaded
  const local = omissions.length ? { omissions } : {}
  await confirm(
    {
      action: 'Apply import plan',
      resource: current.planId,
      summary: summary(client.origin, current, [], omissions),
    },
    { ...opts, experimental: opts.experimental || website || !!current.updates },
    client,
    approvalWarnings(current, client.profileFlag)
  )
  try {
    const result = await client.request(runs, {
      method: 'POST',
      body: { planId: current.planId, snapshot: current.snapshot } satisfies ApplyInput,
    })
    const response = runResult(result.data, current.planId, destination, client.profileFlag)
    if (
      object(result.data) &&
      result.data.status === 'completed' &&
      !isDeepStrictEqual(result.data.summary, current)
    )
      throw uncertain()
    if (omissions.length && object(response.data)) {
      response.data = { ...response.data, omissions }
      if (response.human) response.human += '\nLeft out\n' + omissionLines(omissions).join('\n')
    }
    return response
  } catch (e) {
    let problem = failure(e)
    if (problem.code === 'invalid_response') problem = uncertain()
    if (problem.exit !== 12) {
      if (current.kind === 'article')
        explainArticleConflict(problem, 'review', !!current.updates?.length, client.profileFlag)
      throw problem
    }
    return {
      data: { runId: current.planId, ...local },
      meta: { ...destination, complete: false },
      exit: 12,
      error: {
        ...problem.toJSON(),
        hint:
          'Use the same profile or environment settings. Check with quackback import status ' +
          current.planId +
          client.profileFlag +
          ' before retrying this same plan.',
      },
    }
  }
}

async function status(id: string, opts: Options): Promise<Result> {
  requireId(id, 'import_run')
  const seconds = opts.wait === '0' ? 0 : positive(opts.wait, 0, 3600, 'wait')
  const deadline = seconds ? Date.now() + seconds * 1000 : undefined
  const { client, destination } = await target(opts, undefined, deadline)
  let last: Result | undefined
  for (;;) {
    try {
      const { data } = await client.request(runs + '/' + id, { deadline })
      last = runResult(data, id, destination, client.profileFlag)
    } catch (e) {
      if (last && failure(e).code === 'timeout') return last
      throw e
    }
    if (last.exit !== 13 || !deadline || Date.now() >= deadline) return last
    await sleep(Math.min(1000, deadline - Date.now()))
    if (Date.now() >= deadline) return last
  }
}

async function verify(id: string, opts: Options): Promise<Result> {
  requireId(id, 'import_run')
  const { client, destination } = await target(opts)
  const { data } = await client.request(runs + '/' + id + '/report')
  const result = runResult(data, id, destination, client.profileFlag)
  if (result.exit) return result
  if (!object(data) || !Array.isArray(data.records)) throw protocolError()
  const v = review(data.summary, destination.workspaceId)
  const keys = new Set<string>(),
    ids = new Set<string>()
  const updated = new Map(v.updates?.map((change) => [change.record, change.articleId]))
  let matched = 0,
    created = 0,
    historicalVotes = 0
  for (const [i, row] of data.records.entries()) {
    if (
      !object(row) ||
      !only(row, [
        'record',
        'sourceKey',
        'targetId',
        'match',
        'action',
        'historicalVotes',
        'targetPath',
      ]) ||
      row.record !== i + 1 ||
      typeof row.sourceKey !== 'string' ||
      !hash(row.sourceKey) ||
      typeof row.action !== 'string' ||
      !['created', 'updated', 'unchanged'].includes(row.action) ||
      (row.action === 'updated') !== updated.has(i + 1) ||
      (row.action === 'updated' && row.targetId !== null && row.targetId !== updated.get(i + 1)) ||
      typeof row.match !== 'string' ||
      !['missing', 'matched', 'changed'].includes(row.match) ||
      !(row.targetId === null || isId(row.targetId, v.kind))
    )
      throw protocolError()
    if (
      row.targetPath !== undefined &&
      (v.kind !== 'article' ||
        row.match !== 'matched' ||
        typeof row.targetPath !== 'string' ||
        !/^\/hc\/[a-z0-9-]+\/articles\/[1-9][0-9]*-[a-z0-9-]+$/i.test(row.targetPath))
    )
      throw protocolError()
    if (v.kind === 'post') {
      if (!count(row.historicalVotes) || row.historicalVotes > 2147483647) throw protocolError()
      historicalVotes += row.historicalVotes
    } else if (row.historicalVotes !== undefined) throw protocolError()
    if (row.action === 'created') created++
    if (row.match === 'matched' && isId(row.targetId, v.kind)) {
      matched++
      ids.add(row.targetId)
    }
    keys.add(row.sourceKey)
  }
  if (typeof data.complete !== 'boolean' || !count(data.matched)) throw protocolError()
  const urls = opts.inventory ? await websitePaths(opts.inventory, v, data.records) : undefined
  const report = {
    ...(urls ? { urls } : {}),
    runId: id,
    status: 'completed',
    summary: v,
    records: data.records,
    matched: data.matched,
    complete: data.complete,
  }
  const urlsVerified =
    !urls ||
    (urls.every((row) => row.match === 'matched' && row.targetPath) &&
      urls.filter((row) => !row.redirect).length === v.totals.rows)
  const recordsVerified =
    data.matched === matched &&
    matched === v.totals.rows &&
    created === v.totals.create &&
    keys.size === matched &&
    ids.size === matched &&
    data.records.length === matched
  const voteMismatch = recordsVerified && historicalVotes !== (v.historicalVotes ?? 0)
  const complete = data.complete && urlsVerified && recordsVerified && !voteMismatch
  const meta = {
    ...destination,
    complete,
    matched,
    expected: v.totals.rows,
    scope: 'selected records',
  }
  const fields = voteMismatch
    ? 'data.summary.historicalVotes and data.records[].historicalVotes'
    : urlsVerified
      ? 'data.records'
      : 'data.urls and data.records'
  const error = complete
    ? undefined
    : {
        code: 'incomplete_transfer',
        message: voteMismatch
          ? `The historical vote totals differ. The run summary lists ${v.historicalVotes}. The records add up to ${historicalVotes}.`
          : urlsVerified
            ? 'The CLI could not verify all records in this run.'
            : 'The CLI could not verify all website URLs in this run.',
        hint:
          (opts.report
            ? `Check ${fields} in the saved report.`
            : `Check ${fields} in the JSON output (--json). To save a report, use --report with a new file name.`) +
          (v.kind === 'article' && data.records.some((row) => row.match === 'changed')
            ? ' A later sync can change a draft. Someone may also have edited or published it.'
            : '') +
          (voteMismatch
            ? ' Keep this output private. Ask a workspace admin to check the totals before you retry.'
            : ' Check the workspace before you retry.'),
      }
  if (opts.report)
    await writeJson(opts.report, { schemaVersion: 1, data: report, meta, error: error ?? null })
  return {
    data: report,
    meta,
    error,
    exit: complete ? 0 : 11,
    human:
      `${complete ? 'Verified' : 'Matched'} ${matched} of ${v.totals.rows} selected records for ${id}.` +
      (Object.values(v.excluded).some((n) => n > 0)
        ? '\nThe review excluded some source data. Check the report before cutover.'
        : '') +
      (urls
        ? '\n' +
          urls
            .map((row) => {
              const target =
                row.match === 'matched' ? (row.targetPath ?? 'No draft URL') : row.match
              return row.sourceUrl + ' → ' + target
            })
            .join('\n') +
          '\nDraft URLs only. No redirects were installed.'
        : '') +
      (opts.report ? '\nPrivate report saved.' : ''),
  }
}

export function transferCommands(): Spec[] {
  const access = { scope, permission }
  const docs = {
    scope: 'write:settings + write:article',
    permission: 'settings.manage + help_center.manage',
  }
  return [
    {
      path: 'docs plan',
      args: '<source>',
      ...docs,
      effect: 'stage',
      description:
        'Review a draft sync from Markdown, a docs project or a public HTTPS path. Never deletes or publishes',
      keywords: 'sync repeat update diffs managed source docs-as-code documentation',
      options: [
        sourceOption,
        mapOption,
        ...pageOptions,
        outOption,
        diffOption,
        ['--batch <id>', 'Stage one local article batch from import inspect with --map'],
        ['--report <file>', 'Save the website inventory privately'],
      ],
      example: 'quackback docs plan ./docs --map mapping.json --out sync.json',
      run: ([source], opts) => plan(source!, { ...opts, updateDrafts: true }),
    },
    {
      path: 'docs diff',
      args: '<plan>',
      ...docs,
      effect: 'read',
      description:
        'Compare current draft Markdown with one proposed replacement in an unapplied plan',
      options: [
        ['--record <number>', 'Record number within this plan from the reviewed updates'],
        outOption,
      ],
      example: 'quackback docs diff sync.json --record 1',
      async run([file], opts) {
        const { client, current } = await loadPlan(file!, opts, true)
        return diffDraft(client, current, opts).catch((error: unknown) => {
          explainArticleConflict(error, 'review', true, client.profileFlag)
          throw error
        })
      },
    },
    {
      path: 'docs apply',
      args: '<plan>',
      ...docs,
      effect: 'write',
      description: 'Apply a reviewed draft sync to the original workspace, preserving URLs',
      options: [yesOption],
      example: 'quackback docs apply sync.json --profile work --yes',
      run: ([file], opts) => apply(file!, opts, true),
    },
    {
      path: 'import plan',
      args: '<source>',
      ...access,
      effect: 'stage',
      description:
        'Stage files or an authorized public HTTPS path. Website imports and draft sync are experimental',
      keywords: 'migration feedback draft docs transfer website URL sitemap',
      options: [
        sourceOption,
        mapOption,
        ...pageOptions,
        outOption,
        diffOption,
        [
          '--report <file>',
          'For a website, save public source paths and keys in a private inventory',
        ],
        [
          '--update-drafts',
          'Review changes to unchanged drafts from the same source (equivalent to docs plan)',
        ],
        ['--posts-only', 'Explicitly exclude related tables from the selected feedback'],
        [
          '--batch <id>',
          'Stage one local feedback or article batch from import inspect with --map',
        ],
      ],
      example: 'quackback import plan ./export --map mapping.json --out plan.json',
      run: ([source], opts) => plan(source!, opts),
    },
    {
      path: 'import apply',
      args: '<plan>',
      ...access,
      effect: 'write',
      description:
        'Apply a reviewed plan and get its run ID. Website imports and draft sync are experimental',
      options: [yesOption],
      example: 'quackback import apply plan.json',
      run: ([file], opts) => apply(file!, opts),
    },
    {
      path: 'import status',
      args: '<run-id>',
      ...access,
      effect: 'read',
      description: 'Look up a transfer or wait within a time budget',
      options: [['--wait <seconds>', 'Wait up to 3,600 seconds for a pending run']],
      example: 'quackback import status "$RUN_ID" --wait 60',
      run: ([id], opts) => status(id!, opts),
    },
    {
      path: 'import verify',
      args: '<run-id>',
      ...access,
      effect: 'read',
      description: 'Reconcile every selected source ID against its current destination',
      options: [
        reportOption,
        [
          '--inventory <file>',
          'Join the original website plan inventory to the verified draft URLs',
        ],
      ],
      example: 'quackback import verify "$RUN_ID" --report report.json',
      run: ([id], opts) => verify(id!, opts),
    },
  ]
}
