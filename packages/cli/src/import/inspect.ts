import { resolve } from 'node:path'
import { batchLabel, batchSummary, type Batch } from './batches'
import {
  failure,
  labelled,
  Problem,
  usage,
  localHint,
  localProfile,
  usageMessage,
  type Options,
  type Result,
} from '../result'
import { writeJson } from '../files'
import { helpExports, helpExport } from './help-exports'
import { people, peopleTables } from './people'
import { localSource, docSources, inventoryOnly } from './catalog'
import { inventory, skippedOutputHint } from './input'
import { detectDocs, documents, docsPattern } from './docs'
import { detectFeedback } from './feedback-columns'
import { feedback } from './feedback'
import { Scan, type Mapping, type PlanningStatus } from './report'
import { readTables, tabular, textFile } from './tables'
import { readMapping, template } from './mapping'
import { workspace } from './workspace'
import { selectionBlockers, selection, sourceHint } from './prepare'

export async function inspect(source: string, opts: Options, map?: Mapping): Promise<Scan> {
  const override = localSource(source, opts.from)
  const input = await inventory(source)
  const names = [...input.files.keys()]
  const manifests = names.filter(
    (n) =>
      /(^|\/)manifest\.json$/i.test(n) && /"generator"\s*:\s*"quackback"/.test(textFile(input, n))
  )
  if (manifests.length > 1)
    usage('Several Quackback exports were found. Select a single workspace archive or directory.')
  const manifest = manifests[0]
  if (manifest || override === 'quackback') {
    if (!manifest)
      throw new Problem('missing_manifest', 'A Quackback export requires a valid manifest.json.')
    if (override && override !== 'quackback')
      usage('Inspect the workspace as a Quackback archive or select an individual dataset.')
    const scan = new Scan(input, 'quackback', !!override)
    workspace(scan, manifest)
    return scan
  }
  if (override && helpExports.includes(override)) {
    const scan = new Scan(input, override, true)
    helpExport(scan)
    return scan
  }
  const docs = names.filter((n) => docsPattern.test(n))
  const tables = names.filter(
    (n) =>
      tabular.test(n) &&
      !/(^|\/)(?:package(?:-lock)?|[tj]sconfig|docs|mint|versions|_category_|manifest|openapi|swagger|sidebar[s]?)\.json$/i.test(
        n
      ) &&
      (!/\.json$/i.test(n) ||
        /^\s*\[/.test(textFile(input, n)) ||
        names.length === 1 ||
        override === 'json')
  )
  const type = override ?? (docs.length ? detectDocs(names) : '')
  if (
    !override &&
    type !== 'notion' &&
    docs.length &&
    tables.some((t) => /\.(?:csv|tsv|jsonl|ndjson)$/i.test(t))
  )
    usage('Both documents and tables were found. Select a specific subfolder or pass --from.')
  if (type && docSources.includes(type)) {
    const scan = new Scan(input, type, !!override)
    if (tables.length)
      scan.issue(
        'warning',
        'excluded_tables',
        'Tabular records are outside this documentation selection.',
        { file: tables[0] }
      )
    documents(scan, opts)
    return scan
  }
  if (!tables.length)
    throw new Problem(
      'unknown_source',
      'No supported documents or tabular exports found. Use quackback guide import.',
      1,
      { hint: skippedOutputHint(input.skippedOutputs) }
    )
  const files = readTables(input, tables)
  if (override === 'people' || (!override && peopleTables(files))) {
    const scan = new Scan(input, 'people', !!override)
    people(scan, files)
    return scan
  }
  const detected = detectFeedback(files)
  if (
    override &&
    override !== 'csv' &&
    override !== 'json' &&
    detected !== 'csv' &&
    detected !== 'json' &&
    detected !== override &&
    !(override === 'canny' && detected === 'canny-ideas')
  ) {
    usage(
      'The supplied reader does not match the export headers. Check --from and select a single source.'
    )
  }
  const scan = new Scan(
    input,
    override === 'canny' && detected === 'canny-ideas' ? detected : (override ?? detected),
    !!override
  )
  if (docs.length)
    scan.issue('warning', 'excluded_documents', 'Documents are outside this feedback selection.')
  if (names.length > tables.length) scan.coverage.otherFiles = names.length - tables.length
  feedback(scan, files, map)
  return scan
}

function writeMapHint(scan: Scan) {
  const columns = Object.keys(scan.mappings).length
    ? 'The CLI detected column mappings but did not save them. '
    : ''
  return (
    columns +
    'Planning needs a mapping file. Repeat this check with --write-map mapping.json. The file must not already exist.'
  )
}

function feedbackNext(scan: Scan, opts: Options, map?: Mapping) {
  if (scan.unit !== 'posts' || scan.exit === 11) return
  const fields = new Set(Object.values(scan.mappings))
  const steps: string[] = []
  if (scan.counts.missing_source_ids)
    steps.push(
      fields.has('source_id')
        ? 'Fill blank source IDs in the export or choose another stable source_id column.'
        : scan.mappings['External ID'] === 'ignore'
          ? 'If External ID is stable, map it to source_id.'
          : 'Map a stable ID or URL to source_id.'
    )
  if (scan.counts.missing_author)
    steps.push(
      fields.has('author_name') || fields.has('author_email')
        ? 'Supply missing author names or emails in the export.'
        : scan.mappings['Submitted By'] === 'ignore'
          ? 'Check Submitted By for the original author. Map names to author_name or addresses to author_email.'
          : 'Map the original submitter to author_name or author_email.'
    )
  if (!steps.length) return
  if (!opts.writeMap && !map) steps.unshift(writeMapHint(scan))
  return steps.join(' ') + ' Check the same source again with --map and the edited file.'
}

export function planning(
  scan: Scan,
  opts: Options,
  map?: Mapping
): {
  status: PlanningStatus
  message: string
  code?: string
  batches?: Batch[]
  blockers?: ReturnType<typeof selectionBlockers>
} {
  if (scan.type === 'quackback')
    return {
      status: 'inventory_only',
      message: scan.exit
        ? 'Generate a fresh export and inspect it again before relying on the totals.'
        : scan.coverage.peopleCheck
          ? 'Regenerate the ZIP on an updated server if the totals differ.'
          : 'Compare the totals with the source workspace. Restore is unavailable.',
    }
  const exclusions = [
    opts.allowExcludedPages && '--allow-excluded-pages',
    opts.skipUnsupportedPages && '--skip-unsupported-pages',
  ]
    .filter(Boolean)
    .join(' ')
  const keep = exclusions ? ' Keep ' + exclusions + '.' : ''
  const blockers = selectionBlockers(scan, opts)
  const reasons = blockers.map(({ message }) => message).join(' ')
  if (scan.exit) {
    const feedback = feedbackNext(scan, opts, map)
    return {
      status: 'blocked',
      ...(blockers.length ? { blockers } : {}),
      message:
        feedback ??
        'Fix the errors shown above. Repeat the check with the same source.' +
          (reasons ? ' ' + reasons : '') +
          (opts.writeMap ? ' Review the saved template and pass it with --map.' : ''),
    }
  }
  if (inventoryOnly.includes(scan.type))
    return {
      status: 'inventory_only',
      message:
        scan.type === 'html'
          ? 'This check only lists HTML pages. For draft articles, convert the pages to Markdown and run quackback guide import markdown.'
          : 'Review the supplied inventory. This reader cannot upload or publish records.',
    }
  if (blockers.length)
    return { status: 'needs_review', code: 'unsupported_selection', message: reasons, blockers }
  const feedback = feedbackNext(scan, opts, map)
  if (feedback && map)
    return { status: 'needs_review', code: 'unsupported_selection', message: feedback }
  if (!map) {
    const destination = localHint(opts, (flag) =>
      scan.unit === 'articles'
        ? 'Run quackback categories list' +
          flag +
          ' for targetCategoryId and quackback members list' +
          flag +
          ' for authorId.'
        : 'Run quackback boards list' +
          flag +
          ' for targetBoardId. For private visibility, choose a board with audience.kind set to team.'
    )
    return {
      status: 'needs_mapping',
      message:
        feedback ??
        [opts.writeMap ? '' : writeMapHint(scan), sourceHint(scan), destination]
          .filter(Boolean)
          .join(' '),
    }
  }
  try {
    const { batches } = selection(scan, map, opts)
    if (batches)
      return {
        status: 'needs_review',
        code: 'unsupported_selection',
        batches,
        message: localHint(
          opts,
          (flag) =>
            batchSummary(batches) +
            ' Run quackback import plan' +
            flag +
            ' with the same source and mapping.' +
            (scan.unit === 'articles'
              ? ' To update existing drafts, use quackback docs plan' +
                flag +
                ' with the same batch ID.'
              : '') +
            (scan.relatedTables ? ' Keep --posts-only to exclude related tables.' : '') +
            keep +
            ' Add one --batch ID and a new --out file per plan. Each plan uploads only its batch. Review, apply and verify each plan before planning the next batch.'
        ),
      }
  } catch (e) {
    const error = failure(e)
    return { status: 'needs_review', code: error.code, message: usageMessage(error, opts) }
  }
  return {
    status: 'ready',
    message: localHint(
      opts,
      (flag) =>
        (flag ? 'Run quackback import plan' + flag : 'Use import plan') +
        ' with this mapping and a new --out file.' +
        keep +
        ' Planning uploads the selected content.'
    ),
  }
}

export async function inspectCommand(source: string, opts: Options): Promise<Result> {
  if (opts.includeLabels && !opts.writeMap)
    usage('Use --include-labels with --write-map and a new private file.')
  if (opts.report && opts.writeMap && resolve(opts.report) === resolve(opts.writeMap))
    usage('Map and report need different output paths.')
  const map = await readMapping(opts.map)
  const scan = await inspect(source, opts, map)
  if (opts.includeLabels && (scan.unit !== 'posts' || inventoryOnly.includes(scan.type)))
    usage('Use --include-labels only with a feedback export.')
  if (opts.postsOnly && (scan.unit !== 'posts' || !map || inventoryOnly.includes(scan.type)))
    usage('Use --posts-only with a feedback mapping to check explicit exclusions.')
  if ((opts.allowExcludedPages || opts.skipUnsupportedPages) && scan.unit !== 'articles')
    usage('Use page exclusions with local documentation only.')
  const next = planning(scan, opts, map)
  if (next.status === 'blocked' && opts.writeMap)
    next.message += ' Use a new file name if you save another template.'
  if (opts.report && (next.status === 'blocked' || next.status === 'needs_mapping'))
    next.message += ' Omit --report or choose a new report file.'
  const result = scan.result(opts.verbose, next.status)
  result.meta = { ...result.meta, planning: next }
  if (opts.writeMap) {
    if (inventoryOnly.includes(scan.type)) usage('This format supports inventory checks only.')
    const mapping = template(scan, map, opts.includeLabels)
    if (Buffer.byteLength(JSON.stringify(mapping, null, 2) + '\n') > 1024 * 1024)
      throw new Problem(
        'mapping_too_large',
        'The mapping exceeds 1 MiB. Split the export or omit --include-labels.'
      )
    await writeJson(opts.writeMap, mapping)
    result.human += '\nMapping template saved.'
    result.meta = { ...result.meta, mapWritten: true }
  }
  if (opts.report) {
    await writeJson(opts.report, {
      schemaVersion: 1,
      data: result.data,
      error: result.error ?? null,
      meta: result.meta,
    })
    result.human += '\nInspection report saved.'
    result.meta = { ...result.meta, reportWritten: true }
  }
  if (next.batches)
    result.human +=
      '\n\n' + next.batches.map((b) => batchLabel(b) + ' · --batch ' + b.id).join('\n')
  // A hard line break before --profile can turn a pasted suggestion into a
  // command for the default workspace. Let the terminal wrap these lines.
  const { flag } = localProfile(opts)
  result.human +=
    '\n' +
    (flag && next.message.includes(flag)
      ? 'Next  ' + next.message
      : labelled('Next', next.message, 6))
  if (
    opts.destinations ||
    ((next.status === 'ready' || next.status === 'needs_mapping') &&
      process.stdout.isTTY &&
      !opts.json &&
      !opts.noInput &&
      !process.env.CI)
  ) {
    const destinations = [
      {
        label: 'New Cloud workspace',
        command: 'quackback auth login --cloud --new-workspace --profile import',
      },
      {
        label: 'Existing Cloud workspace',
        command: 'quackback auth login --cloud --profile import',
      },
      {
        label: 'Self-hosted workspace',
        command:
          'quackback auth login --url https://feedback.example.org --browser --profile import',
      },
    ]
    result.human +=
      '\n\nOptional destinations · nothing uploaded\n' +
      destinations.map((d) => '  ' + d.label + '\n    ' + d.command).join('\n') +
      '\nThen add --profile import to every command for this import. Your saved default stays the same.' +
      '\nSign-in does not upload your source. Planning a transfer can upload data for review.'
    if (opts.destinations) result.meta = { ...result.meta, destinations, uploaded: false }
  }
  return result
}
