import { inventoryOnly } from './catalog'
import { digest } from '../files'
import { Problem, usage, type Options } from '../result'
import { destinationId, labelKey } from './mapping'
import type { Mapping, Scan } from './report'
import { feedbackBatches, inputBytes, sourceRecords } from './batches'
import { articleBatches, articleGroupBlocker } from './article-batches'

function block(message: string): never {
  throw new Problem('unsupported_selection', message)
}
export function selection(scan: Scan, map: Mapping, opts: Options) {
  const inputs = prepareSelection(scan, map, opts)
  const batches =
    inputs.kind === 'post' ? feedbackBatches(scan.type, inputs) : articleBatches(scan, inputs)
  if (batches.length && opts.batch === undefined) return { batches }
  const batch = batches.find((b) => b.id === opts.batch)
  if (opts.batch !== undefined && !batch)
    usage(
      'This batch does not match the export and mapping. Run quackback import inspect again with the same source and --map. Include --from if you used it before. Use a batch ID only if that report lists one.'
    )
  if (batch) {
    const numbers = sourceRecords(batch)
    const selected = <T>(records: T[]) => numbers.map((n) => records[n - 1]!)
    if (inputs.kind === 'article') inputs.records = selected(inputs.records)
    else {
      inputs.records = selected(inputs.records)
      const rows = selected(scan.posts)
      inputs.excluded.authorEmails = rows.filter(
        (row) => row.author_email || row.author_name?.includes('@')
      ).length
      inputs.excluded.voteTotals =
        map.votes === 'none' ? rows.reduce((n, row) => n + (row.vote_count ?? 0), 0) : 0
    }
  }
  if (Buffer.byteLength(JSON.stringify({ ...inputs, updateDrafts: undefined })) > inputBytes)
    block('The selection exceeds 4 MiB. Split it into smaller plans.')
  return { inputs, batch }
}

// Report content problems before asking someone to edit a mapping that
// could never pass plan. Keep the same checks in both paths.
export function selectionBlockers(scan: Scan, opts: Options) {
  const reasons: { code: string; message: string }[] = []
  function add(code: string, message: string) {
    reasons.push({ code, message })
  }
  if (scan.unit === 'posts' && scan.counts.restricted_record)
    add(
      'restricted_record',
      'Select unrestricted posts only. Check moderation and visibility in the source. Ignoring a column cannot remove a restriction.'
    )
  if (scan.unit !== 'articles') return reasons
  if (scan.inventory.excludedPages && !opts.allowExcludedPages)
    add(
      'excluded_pages',
      'Review the excluded pages. Adjust the selection or use --allow-excluded-pages to leave them out.'
    )
  if (scan.counts.html_conversion && !opts.skipUnsupportedPages)
    add(
      'html_conversion',
      'Convert HTML to Markdown or use --skip-unsupported-pages to leave it out.'
    )
  if (scan.counts.excluded_tables)
    add('excluded_tables', 'Select only the Markdown pages. Review database tables separately.')
  if (!opts.skipUnsupportedPages && (scan.inventory.imageReferences || scan.inventory.remoteAssets))
    add(
      'article_images',
      'Transfer images separately or use --skip-unsupported-pages to leave these pages out.'
    )
  if (scan.inventory.unmappedLinks || scan.counts.ambiguous_link || scan.counts.missing_anchor)
    add(
      'article_links',
      'Resolve every internal link and heading before planning a documentation transfer.'
    )
  if (
    !opts.skipUnsupportedPages &&
    (scan.inventory.htmlBlocks || scan.inventory.components || scan.counts.dynamic_content)
  )
    add(
      'article_markup',
      'Replace HTML, components and dynamic expressions or use --skip-unsupported-pages to leave these pages out.'
    )
  if (
    scan.inventory.versionFolders ||
    scan.counts.mixed_locales ||
    scan.inventory.explicitLocales! > 1
  )
    add('article_versions', 'Choose one documentation version and language at a time.')
  const tooMany = articleGroupBlocker(scan.articles)
  if (tooMany) add('article_count', tooMany)
  return reasons
}

export function sourceHint(scan: Scan) {
  return `In the mapping file, set source to a name such as ${scan.type}:acme. Use a different name for each source account. Use the same source name for repeat imports from that account.`
}

function prepareSelection(scan: Scan, map: Mapping, opts: Options) {
  const reasons = selectionBlockers(scan, opts)
  if (reasons.length) block(reasons.map(({ message }) => message).join(' '))
  if (map.source.endsWith(':replace-me') || map.source === 'replace-me') usage(sourceHint(scan))
  if (inventoryOnly.includes(scan.type)) block('This format supports inventory checks only.')
  const excluded = {
    columns: Object.values(scan.mappings).filter((v) => v === 'ignore').length,
    tables: scan.relatedTables,
    relatedRecords: scan.relatedRecords,
    authorEmails: 0,
    voteTotals: 0,
  }
  const common = {
    version: 1 as const,
    account: digest(map.source),
    sourceDigest: scan.input.fingerprint,
    mappingDigest: digest(JSON.stringify(map)),
    excluded,
  }
  if (scan.unit === 'articles') {
    if (opts.postsOnly) usage('--posts-only applies only to feedback exports.')
    if (
      Object.keys(map.columns).length ||
      map.targetBoardId ||
      map.votes ||
      map.visibility === 'public'
    )
      usage('Use a draft article mapping for documentation.')
    const categoryId = destinationId(map, 'targetCategoryId')
    const authorId = destinationId(map, 'authorId')
    const records = scan.articles.map((row) => ({
      id: row.source_id,
      title: row.title,
      content: row.content,
      locale: row.locale,
      links: row.links,
    }))
    return {
      ...common,
      kind: 'article' as const,
      categoryId,
      authorId,
      records,
      ...(opts.updateDrafts ? { updateDrafts: true as const } : {}),
    }
  }
  if (opts.skipUnsupportedPages || opts.allowExcludedPages)
    usage('Use page exclusions with local documentation only.')
  if (opts.updateDrafts)
    usage(
      'Draft sync accepts documentation only. Use import plan without --update-drafts for feedback.'
    )
  if (map.targetCategoryId || map.authorId) usage('Use a feedback mapping for a post export.')
  const boardId = destinationId(map, 'targetBoardId')
  if (!map.visibility)
    usage('Declare board visibility as private (team) or public (everyone) in the mapping.')
  if (scan.coverage.withoutSourceId)
    block('Every post needs a durable source ID. Map a stable ID or URL to source_id.')
  if (scan.inventory.unmappedColumns)
    block('Review unmapped columns. Give each one a destination or explicitly mark it as ignore.')
  if (scan.inventory.postsWithAttachmentReferences || scan.counts.excluded_documents)
    block('Split out attached files or documents. These records need separate review.')
  if (scan.relatedTables && !opts.postsOnly)
    block(
      'Related tables are present. Choose --posts-only to exclude them explicitly or select a post file.'
    )
  if (map.votes === 'individual')
    block(
      'Individual votes are inspection only. Set votes to none or counts_only and review exclusions.'
    )
  if (map.votes === 'counts_only' && scan.inventory.historicalVotes === undefined)
    block('The mapping requests vote totals but no vote count column was supplied.')
  if (scan.inventory.historicalVotes !== undefined && !map.votes)
    usage('Set votes to counts_only or none in the mapping.')
  if (scan.boards.size > 1 || (map.boards && Object.keys(map.boards).length)) {
    for (const board of scan.boards) {
      const key = labelKey('board', board)
      if (!map.boards || !Object.hasOwn(map.boards, key) || map.boards[key] !== boardId)
        block(
          'Select one source board or map each board name to the chosen destination ID. Use import inspect with --write-map and --include-labels to list the source boards in a private file.'
        )
    }
  }
  const records = scan.posts.map((row) => {
    const id = digest(row.source_id!)
    const authorName =
      row.author_name && !row.author_name.includes('@') ? row.author_name : 'Imported author'
    if (authorName.length > 200) block('Author display names can have up to 200 characters.')
    if (row.author_email || row.author_name?.includes('@')) excluded.authorEmails++
    const authorKey = row.author_email
      ? digest(JSON.stringify([map.source, row.author_email.toLowerCase()]))
      : id
    const tags = (row.tags ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean)
    if (tags.length > 20 || tags.some((name) => name.length > 50))
      block('Use at most 20 comma-separated tags of up to 50 characters per post.')
    return {
      id,
      title: row.title,
      content: row.content,
      authorName,
      authorKey,
      tags,
      status: row.status,
      voteCount: map.votes === 'counts_only' ? (row.vote_count ?? 0) : 0,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : undefined,
    }
  })
  if (map.votes === 'none') excluded.voteTotals = scan.inventory.historicalVotes ?? 0
  return { ...common, kind: 'post' as const, boardId, visibility: map.visibility, records }
}
