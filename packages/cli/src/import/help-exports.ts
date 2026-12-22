import { parseFileJson } from '../files'
import { object, Problem, type RecordData } from '../result'
import { textFile, textLines } from './tables'
import type { Location, Scan } from './report'

export const helpExports = ['intercom', 'zendesk', 'helpscout', 'crisp']
type Entry = {
  id?: string
  locale?: string
  title?: string
  body?: string
  link?: string
  published?: boolean
  hidden?: boolean
  restricted?: boolean
  legacyId?: string
  reference?: boolean
  translation?: boolean
  loc: Location
}
const string = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const identifier = (v: unknown) => (Number.isSafeInteger(v) ? String(v) : string(v))
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined)
const publication = (v: unknown) =>
  v === 'published' ? true : v === 'draft' || v === 'notpublished' ? false : undefined

// No provider credentials, requests, HTML execution or implicit conversion.
// These inventories are deliberately separate from writable Markdown drafts.
export function helpExport(scan: Scan) {
  const versions = new Map<string, Entry>()
  const articles = new Set<string>(),
    locales = new Set<string>(),
    paths = new Set<string>()
  const legacy = new Map<string, string>(),
    parents = new Set<string>()
  const declaredPages = new Set<number>()
  let expectedArticles = 0
  let maxPage = 0,
    rows = 0
  scan.unit = 'article versions'
  scan.coverage.restore = 'inventory only'
  scan.coverage.discovery = 'supplied files only'

  function record(input: Entry) {
    if (++rows > 100000)
      throw new Problem(
        'incomplete_scan',
        'Inspect at most 100,000 article versions per selection.',
        11
      )
    const key = JSON.stringify([input.id ?? rows, input.locale?.toLowerCase()])
    scan.item(key)
    if (input.id) articles.add(input.id)
    else
      scan.issue(
        'error',
        'missing_article_id',
        'Supply the original article ID or Crisp tree path.',
        input.loc,
        key
      )
    if (input.locale) locales.add(input.locale.toLowerCase())
    const previous = versions.get(key)
    if (previous) {
      // Full Help Scout records and Zendesk source-locale translations can
      // accompany a reference to the very same version. Compare, then merge.
      if (
        (previous.title && input.title && previous.title !== input.title) ||
        (previous.body && input.body && previous.body !== input.body) ||
        (previous.restricted !== undefined &&
          input.restricted !== undefined &&
          previous.restricted !== input.restricted) ||
        (previous.hidden !== undefined &&
          input.hidden !== undefined &&
          previous.hidden !== input.hidden) ||
        (previous.published !== undefined &&
          input.published !== undefined &&
          previous.published !== input.published)
      )
        scan.issue(
          'error',
          'conflicting_article',
          'This article and locale have conflicting content, audience or publication states.',
          input.loc,
          key
        )
      if (previous.reference || input.reference || previous.translation !== input.translation)
        scan.count('joinedReferences')
      else
        scan.issue(
          'warning',
          'duplicate_article',
          'An article version is repeated.',
          input.loc,
          key
        )
      for (const [field, value] of Object.entries(input))
        if (value !== undefined) Object.assign(previous, { [field]: value })
      previous.reference = !previous.body
    } else versions.set(key, input)
  }

  function add(row: RecordData, loc: Location, translation = false) {
    const id = identifier(row.id)
    if (scan.type === 'intercom') {
      const sourceLocale = string(row.default_locale)
      const addText = (text: RecordData, locale?: string, translated = false) => {
        const gate = string(text.help_center_audience) ?? string(row.help_center_audience)
        record({
          id,
          locale,
          title: string(text.title),
          body: string(text.body_markdown) ?? string(text.body),
          published: publication(text.state),
          restricted: gate === undefined ? undefined : gate !== 'everyone',
          link: string(text.url),
          translation: translated,
          loc,
        })
      }
      addText(row, sourceLocale)
      if (object(row.translated_content)) {
        for (const [locale, value] of Object.entries(row.translated_content)) {
          if (locale === 'type' || !object(value)) continue
          addText(value, locale, true)
        }
      }
      if (row.has_unpublished_changes) scan.count('unpublishedChanges')
      if (Array.isArray(row.parent_ids))
        for (const parent of row.parent_ids) if (identifier(parent)) parents.add(String(parent))
      return
    }
    if (scan.type === 'zendesk') {
      if (translation && row.source_type && String(row.source_type).toLowerCase() !== 'article') {
        scan.count('nonArticleTranslations')
        return
      }
      const restricted =
        (Array.isArray(row.user_segment_ids) && row.user_segment_ids.length > 0) ||
        row.user_segment_id != null
      const declared = Array.isArray(row.user_segment_ids) || Object.hasOwn(row, 'user_segment_id')
      record({
        id: translation ? identifier(row.source_id) : id,
        locale: string(row.locale),
        title: string(row.title),
        body: string(row.body),
        published: typeof row.draft === 'boolean' ? !row.draft : undefined,
        restricted: declared ? restricted : undefined,
        link: string(row.html_url),
        translation,
        loc,
      })
      if (identifier(row.section_id)) parents.add(String(row.section_id))
      if (row.outdated) scan.count('outdatedVersions')
      return
    }
    if (scan.type === 'helpscout') {
      const body = string(row.text)
      record({
        id,
        title: string(row.name),
        body,
        link: string(row.publicUrl),
        published: publication(row.status),
        reference: !body,
        loc,
      })
      if (row.hasDraft) scan.count('unpublishedChanges')
      if (identifier(row.collectionId)) parents.add(String(row.collectionId))
      return
    }
    // Crisp exports combine a tree path and locale with their two saved
    // responses (metadata and content). A legacy ID never replaces a path.
    const path = string(row.tree_path) ?? string(row.path)
    if (path && string(row.path) && string(row.path) !== path)
      scan.issue(
        'error',
        'conflicting_path',
        'The saved path differs from the Crisp tree path.',
        loc
      )
    const locale = string(row.locale)
    const metadata = object(row.metadata) ? row.metadata : row
    const legacyId = identifier(row.legacy_id)
    record({
      id:
        path && /\.md$/i.test(path) && !path.startsWith('/') && !path.split('/').includes('..')
          ? path
          : undefined,
      locale,
      legacyId,
      title: string(metadata.title),
      link: string(row.url),
      body: string(row.content),
      published: object(metadata.state) ? bool(metadata.state.published) : undefined,
      hidden: object(metadata.state) ? bool(metadata.state.hidden) : undefined,
      loc,
    })
    if (legacyId && path) {
      const k = JSON.stringify([locale, legacyId])
      if (legacy.has(k) && legacy.get(k) !== path)
        scan.issue(
          'warning',
          'moved_article',
          'One legacy ID maps to multiple tree paths in this locale.',
          loc
        )
      legacy.set(k, path)
    }
  }

  function read(raw: unknown, file: string, line?: number) {
    if (!object(raw) && !Array.isArray(raw))
      throw new Problem(
        'invalid_json',
        'Supply an article, an article list or a supported response object.'
      )
    const root = object(raw) ? raw : {}
    const list = object(root.articles) ? root.articles : root
    const page = object(root.pages) ? root.pages : list
    const count =
      scan.type === 'intercom'
        ? root.total_count
        : scan.type === 'helpscout'
          ? list.count
          : undefined
    if (Number.isSafeInteger(count)) expectedArticles = Math.max(expectedArticles, Number(count))
    if (Number.isSafeInteger(page.page)) declaredPages.add(Number(page.page))
    const total = page.total_pages ?? page.pages
    if (Number.isSafeInteger(total)) maxPage = Math.max(maxPage, Number(total))
    if (
      ((object(root.meta) && root.meta.has_more === true) ||
        root.next_page ||
        (object(root.pages) && root.pages.next)) &&
      !Number.isSafeInteger(total)
    )
      scan.issue(
        'incomplete',
        'more_pages',
        'This response names another page. Supply a complete export or a consolidated array.',
        { file }
      )
    const translation = Array.isArray(root.translations) || object(root.translation)
    const selected = Array.isArray(raw)
      ? raw
      : (root.translations ??
        list.items ??
        root.articles ??
        root.data ?? [root.article ?? root.translation ?? root])
    if (!Array.isArray(selected))
      throw new Problem('invalid_json', 'Expected an article array or single article.')
    for (const [i, value] of selected.entries()) {
      const loc = { file, row: line ?? i + 1 }
      if (!object(value)) {
        scan.issue('error', 'invalid_article', 'Expected an article object.', loc)
        continue
      }
      add(value, loc, translation || value.source_type === 'Article')
    }
  }

  for (const file of scan.input.files.keys()) {
    if (!/\.(?:json|ndjson|jsonl)$/i.test(file)) {
      scan.count('otherFiles')
      continue
    }
    const text = textFile(scan.input, file)
    try {
      if (/\.json$/i.test(file)) read(parseFileJson(text), file)
      else {
        let n = 0
        for (const line of textLines(text)) {
          n++
          if (line.trim()) read(parseFileJson(line), file, n)
        }
      }
    } catch (e) {
      if (e instanceof Problem) throw e
      throw new Problem('invalid_json', 'The article export contains invalid JSON.')
    }
  }
  if (!versions.size)
    throw new Problem(
      'missing_articles',
      'Select downloaded article responses as JSON or JSON Lines.'
    )
  if (
    maxPage > declaredPages.size ||
    (maxPage && [...declaredPages].some((n) => n <= 0 || n > maxPage))
  )
    scan.issue('incomplete', 'missing_pages', 'Some numbered result pages are absent.')
  if (expectedArticles > articles.size)
    scan.issue(
      'incomplete',
      'missing_articles',
      'The declared result count exceeds the number of distinct articles.'
    )
  for (const [key, row] of versions) {
    if (!row.title)
      scan.issue('error', 'missing_title', 'The article version has no title.', row.loc, key)
    if (!row.body)
      scan.issue(
        'incomplete',
        'missing_body',
        'Supply the complete article body for this version.',
        row.loc,
        key
      )
    if (!row.locale && scan.type !== 'helpscout')
      scan.issue(
        'warning',
        'missing_locale',
        'Check the language of this article version.',
        row.loc,
        key
      )
    if (row.published === undefined) scan.count('unknownPublication')
    else scan.count(row.published ? 'published' : 'drafts')
    // Hidden from navigation does not establish an access rule.
    if (row.hidden) scan.count('hiddenVersions')
    if (row.restricted === undefined) scan.count('unknownAudience')
    else if (row.restricted) scan.count('restrictedVersions')
    if (row.link) {
      if (paths.has(row.link))
        scan.issue(
          'warning',
          'duplicate_url',
          'Multiple versions use one public URL. Check redirects.',
          row.loc,
          key
        )
      paths.add(row.link)
    }
  }
  scan.count('articles', articles.size)
  scan.count('versions', versions.size)
  scan.count('locales', locales.size)
  scan.count('publicUrls', paths.size)
  if (parents.size) scan.count('referencedParents', parents.size)
  if (legacy.size) scan.count('legacyIds', legacy.size)
  if (scan.inventory.unknownAudience)
    scan.issue(
      'warning',
      'check_audience',
      'Confirm access rules on the source before converting or publishing.'
    )
}
