import { filters, searchOption, type Spec } from '../registry'
import {
  failure,
  object,
  positive,
  Problem,
  table,
  usage,
  type Options,
  type RecordData,
  type Result,
} from '../result'
import { validDate } from '../import/relationships'
import { catalog, inputs, longFlag, type Endpoint } from './catalog'
import { prepareInputs } from './inputs'
import { checkRead } from './contract'
import { connectForRead } from './identity'
import { protocolError } from './client'
import { isId, requireId } from './types'

type Resource = {
  name: string
  path: string
  prefix: string
  scope: string
  permission?: string
  pagination: 'none' | 'cursor'
  columns: string[]
  listFields: string[]
  detailFields?: string[]
  description: string
  keywords?: string
  extra?: Spec['options']
  example?: string
}
const dates = ['createdAt', 'updatedAt']
const feedback = { scope: 'read:feedback', permission: 'post.view_private' }
const commonPosts = [
  'id',
  'title',
  'content',
  'voteCount',
  'commentCount',
  'boardId',
  'boardSlug',
  'boardName',
  'statusId',
  'authorName',
  'tags',
  'summaryJson',
  'canonicalPostId',
  'mergedAt',
  'isCommentsLocked',
  'attachments',
  ...dates,
  'deletedAt',
]
const tickets = [
  'id',
  'number',
  'reference',
  'type',
  'ticketType',
  'title',
  'status',
  'stage',
  'priority',
  'requesterPrincipalId',
  'assigneePrincipalId',
  'assigneeTeamId',
  'companyId',
  'firstResponseAt',
  'dueAt',
  'resolvedAt',
  'sla',
  'reopenedCount',
  ...dates,
]
const articles = [
  'id',
  'title',
  'locale',
  'slug',
  'description',
  'content',
  'publishedAt',
  'viewCount',
  'helpfulCount',
  'notHelpfulCount',
  'position',
  'segmentIds',
  'category',
  'author',
  ...dates,
]
const changelog = [
  'id',
  'title',
  'content',
  'language',
  'fellBack',
  'publishedAt',
  'displayDate',
  'announceOnLauncher',
  'categoryIds',
  'segmentIds',
  'featuredImageUrl',
  'linkedPosts',
  'translations',
  ...dates,
]
const localeOption: ['--locale <code>', string] = [
  '--locale <code>',
  'Request a translated version and include fallback information',
]
function locale(value: string) {
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(value))
    usage('Choose a supported locale such as en or pt-BR.')
  return value
}
const resources: Resource[] = [
  {
    name: 'boards',
    path: '/boards',
    prefix: 'board',
    ...feedback,
    pagination: 'none',
    description: 'List boards with their IDs, slugs and feedback counts',
    columns: ['id', 'name', 'slug', 'audience', 'postCount'],
    listFields: ['id', 'name', 'slug', 'postCount', 'description', 'audience', ...dates],
  },
  {
    name: 'statuses',
    path: '/statuses',
    prefix: 'post_status',
    scope: 'read:feedback',
    permission: 'status.view',
    pagination: 'none',
    description: 'Look up feedback status slugs for import mappings',
    keywords: 'map values taxonomy',
    columns: ['id', 'name', 'slug', 'isDefault'],
    listFields: [
      'id',
      'name',
      'slug',
      'category',
      'position',
      'color',
      'showOnRoadmap',
      'isDefault',
      'createdAt',
    ],
  },
  {
    name: 'tags',
    path: '/tags',
    prefix: 'post_tag',
    scope: 'read:feedback',
    permission: 'tag.view',
    pagination: 'none',
    description: 'Find existing feedback tag names and visibility',
    keywords: 'map labels taxonomy',
    columns: ['id', 'name', 'isPublic'],
    listFields: ['id', 'name', 'isPublic', 'color', 'description', 'createdAt'],
  },
  {
    name: 'members',
    path: '/principals',
    prefix: 'principal',
    scope: 'read:feedback',
    permission: 'member.view',
    pagination: 'none',
    description: 'Look up a human teammate ID for a draft article byline',
    keywords: 'author authorId team principals users import docs',
    columns: ['id', 'name', 'role'],
    listFields: ['id', 'name', 'role', 'createdAt', 'language'],
  },
  {
    name: 'posts',
    path: '/posts',
    prefix: 'post',
    ...feedback,
    pagination: 'cursor',
    description: 'Search feedback and rank feature requests by votes or date',
    keywords:
      'top feature requests most requested popular feedback search ideas demand highest voted export',
    columns: ['id', 'title', 'voteCount', 'commentCount', 'boardName'],
    listFields: [...commonPosts, 'ownerId'],
    detailFields: [
      ...commonPosts,
      'contentJson',
      'authorEmail',
      'ownerPrincipalId',
      'pinnedComment',
      'summaryUpdatedAt',
      'eta',
      'mergedPosts',
    ],
    extra: [
      searchOption,
      ['--board <id>', 'Filter by full board ID'],
      ['--tags <ids>', 'Filter by comma-separated feedback tag IDs'],
      ['--status <slug>', 'Filter by status slug'],
      ['--from <date>', 'Created on or after an ISO date or timestamp'],
      ['--to <date>', 'Through the full UTC day or an exact timestamp with timezone'],
      ['--sort <order>', 'newest (default), oldest or votes'],
    ],
    example: 'quackback posts list --sort votes --limit 3 --fields id,title,voteCount --json',
  },
  {
    name: 'tickets',
    path: '/tickets',
    prefix: 'ticket',
    scope: 'read:chat',
    permission: 'ticket.view',
    pagination: 'cursor',
    description: 'List visible tickets without message bodies',
    keywords: 'support help desk issues conversations',
    columns: ['id', 'reference', 'title', 'stage', 'priority'],
    listFields: tickets,
    detailFields: tickets,
    extra: inputs(catalog.get('GET /tickets')!)
      .filter((i) => !['strictCursor', 'cursor', 'limit'].includes(i.name))
      .map((i) => [
        longFlag(i),
        i.schema.enum
          ? 'Choose ' + i.schema.enum.join(' | ')
          : (i.schema.description ?? 'Filter by ' + i.name),
      ]),
  },
  {
    name: 'articles',
    path: '/help-center/articles',
    prefix: 'article',
    scope: 'read:article',
    pagination: 'cursor',
    description: 'Find help articles visible to this key',
    keywords: 'search docs help center knowledge base',
    columns: ['id', 'title', 'slug', 'publishedAt'],
    listFields: articles,
    detailFields: [...articles, 'translations', 'requestedLocale', 'fallback'],
    extra: [
      searchOption,
      ['--category <id>', 'Filter by help category ID'],
      ['--status <value>', 'draft, published or all. Drafts require verified management access'],
    ],
  },
  {
    name: 'categories',
    path: '/help-center/categories',
    prefix: 'kb_category',
    scope: 'read:article',
    pagination: 'none',
    description: 'List visible help categories, parents and article counts',
    columns: ['id', 'name', 'parentId', 'articleCount'],
    listFields: [
      'id',
      'name',
      'parentId',
      'articleCount',
      'slug',
      'description',
      'icon',
      'isPublic',
      'segmentIds',
      'position',
      ...dates,
    ],
  },
  {
    name: 'changelog',
    path: '/changelog',
    prefix: 'changelog',
    scope: 'read:feedback',
    permission: 'changelog.view_draft',
    pagination: 'cursor',
    description: 'List releases and draft announcements',
    keywords: 'what has shipped releases product updates',
    columns: ['id', 'title', 'publishedAt'],
    listFields: changelog,
    detailFields: changelog,
    extra: [
      ['--published <boolean>', 'true for published entries or false for drafts'],
      localeOption,
    ],
  },
]

const limit: ['--limit <n>', string] = ['--limit <n>', 'Page size from 1 to 100 (default 20)']
const paging: NonNullable<Spec['options']> = [
  limit,
  ['--cursor <id>', 'Continue from a previous result'],
  ['--all', 'Read multiple pages within a budget'],
  ['--max-pages <n>', 'Page budget with --all (default 10, maximum 100)'],
]

export function select(fields: string[] | undefined, value?: string) {
  if (value === undefined) return fields
  const requested = value.split(',').map((x) => x.trim())
  if (new Set(requested).size !== requested.length || requested.some((f) => !fields?.includes(f)))
    usage('Select unique fields from ' + fields?.join(', ') + '.')
  return requested
}
export function project(row: RecordData, fields?: string[]) {
  if (!fields) return row
  return Object.fromEntries(fields.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]))
}

// Compare normalized bounds at PostgreSQL precision. Date.parse alone
// considers two instants in the same millisecond equal.
function postBound(value: string, name: 'from' | 'to') {
  const fraction = value.split('.')[1]?.split(/[Z+-]/)[0] ?? ''
  const date = new Date(value)
  if (
    !validDate(value) ||
    fraction.length > 6 ||
    date.getUTCFullYear() < 100 ||
    date.getUTCFullYear() > 9999
  )
    usage(
      `Use an ISO date or timestamp with timezone for --${name} (years 0100–9999, up to six fractional digits).`
    )
  if (name === 'to' && value.length === 10) return value + 'T23:59:59.999999Z'
  return date.toISOString().slice(0, 20) + fraction.padEnd(6, '0') + 'Z'
}

function queryOf(r: Resource, opts: Options) {
  const query: Record<string, string> = {}
  if (r.pagination !== 'none') query.limit = String(positive(opts.limit, 20, 100, 'limit'))
  if (opts.cursor !== undefined) query.cursor = requireId(opts.cursor, r.prefix, '--cursor')
  if (opts.board !== undefined) query.boardId = requireId(opts.board, 'board', '--board')
  if (opts.tags !== undefined) {
    const tags = opts.tags.split(',').map((value) => requireId(value.trim(), 'post_tag', '--tags'))
    if (tags.length > 20 || new Set(tags).size !== tags.length)
      usage('Select up to 20 distinct post tag IDs.')
    query.tagIds = tags.join(',')
  }
  if (opts.category !== undefined)
    query.categoryId = requireId(opts.category, 'kb_category', '--category')
  if (opts.search !== undefined) {
    if (!opts.search.trim() || opts.search.length > 1024)
      usage('Supply a search term of 1–1,024 characters.')
    query.search = opts.search
  }
  if (opts.status !== undefined) {
    if (r.name === 'articles') {
      if (!['published', 'draft', 'all'].includes(opts.status))
        usage('Article status must be published, draft or all.')
    } else if (!/^[\p{L}\p{N}_-]{1,120}$/u.test(opts.status)) usage('Expected a status slug.')
    query.status = opts.status
  }
  if (opts.locale !== undefined) query.locale = locale(opts.locale)
  if (opts.published !== undefined) {
    if (!['true', 'false'].includes(opts.published))
      usage('Use --published true or --published false.')
    query.published = opts.published
  }
  if (opts.sort !== undefined) {
    if (!['newest', 'oldest', 'votes'].includes(opts.sort))
      usage('Sort by newest, oldest or votes.')
    query.sort = opts.sort
  }
  const from = opts.from === undefined ? undefined : postBound(opts.from, 'from')
  const to = opts.to === undefined ? undefined : postBound(opts.to, 'to')
  if (from && to && from > to) usage('--from cannot be later than --to.')
  if (opts.from) query.dateFrom = opts.from
  if (opts.to) query.dateTo = opts.to
  return query
}

export function visibleFields(get: Endpoint, fields: readonly string[]) {
  const resource = resources.find((r) => r.path === get.template)
  const available = resource?.listFields ?? get.fields
  const id = available.includes('id') ? 'id' : 'principalId'
  const selected = new Set<string>()
  for (const name of [id, ...fields]) {
    const field = available.includes(name) ? name : name.replace(/Id(s?)$/, '$1')
    if (available.includes(field) && !get.privateFields?.includes(field)) selected.add(field)
  }
  return [...selected]
}

function localizedColumns(r: Resource) {
  return r.name === 'changelog' ? [...r.columns, 'language', 'fellBack'] : undefined
}

function listOptions(r: Resource): NonNullable<Spec['options']> {
  const translated = localizedColumns(r)
  const hint =
    'Select fields separated by commas. The default fields are ' +
    r.columns.join(', ') +
    '.' +
    (translated ? ' With --locale, the defaults also include language and fellBack.' : '') +
    ' Run quackback commands ' +
    r.name +
    ' list to see all fields.'
  return [
    ...(r.extra ?? []),
    ...(r.pagination === 'cursor' ? paging : []),
    ['--fields <names>', hint],
  ]
}

const postHeadings = { voteCount: 'votes', commentCount: 'comments', boardName: 'board' }

async function list(r: Resource, opts: Options): Promise<Result> {
  if (opts.maxPages !== undefined && !opts.all) usage('--max-pages requires --all.')
  const maxPages = opts.all ? positive(opts.maxPages, 10, 100, 'max-pages') : 1
  const fields =
    opts.fields === undefined
      ? opts.locale
        ? (localizedColumns(r) ?? r.columns)
        : r.columns
      : select(r.listFields, opts.fields)!
  const ticketInput =
    r.name === 'tickets' ? await prepareInputs(catalog.get('GET /tickets')!, opts, true) : undefined
  const query = ticketInput?.query ?? queryOf(r, opts)
  if (r.name === 'tickets') {
    query.limit = String(positive(opts.limit, 20, 100, 'limit'))
    if (opts.cursor !== undefined) query.cursor = requireId(opts.cursor, r.prefix, '--cursor')
  }
  const client = await connectForRead(opts, {
    drafts: r.name === 'articles' && query.status === 'draft',
  })
  const rows: RecordData[] = []
  const seen = new Set<string>(query.cursor ? [query.cursor] : [])
  const ids = new Set<string>(query.cursor ? [query.cursor] : [])
  let limited: 'tickets' | 'articleSearch' | undefined
  let pages = 0,
    hasMore: boolean | null = null,
    cursor: string | null = query.cursor ?? null
  let size = 0
  const finish = (error?: Problem): Result => {
    const notes: string[] = []
    const detail = error?.toJSON()
    if (cursor && detail?.retryable)
      detail.hint = [detail.hint, 'Keep your other options. Continue with --cursor ' + cursor]
        .filter(Boolean)
        .join(' ')
    else if (cursor) notes.push('Next cursor: ' + cursor)
    if (limited === 'tickets')
      notes.push(
        'This server does not support ticket pagination. Use --limit 100 for a larger first page.'
      )
    if (limited === 'articleSearch' && !error)
      notes.push(
        'This server may cap article search results. Update it before an exhaustive search.'
      )
    if (r.scope === 'read:article') notes.push('Results reflect this key’s help center access.')
    const pagination = { mode: limited ? 'limited' : r.pagination, pages, hasMore, cursor }
    return {
      data: rows,
      meta: {
        ...client.destination,
        complete: !error && !limited && hasMore !== true,
        pagination,
        visibility: 'accessible',
        fields,
      },
      get human() {
        const headings = r.name === 'posts' && opts.fields === undefined ? postHeadings : undefined
        return [table(rows, fields, headings), ...notes].join('\n')
      },
      error: detail,
      exit: error ? 11 : 0,
    }
  }
  const partial = (message: string) => finish(new Problem('incomplete_results', message, 11))
  for (;;) {
    let reply
    try {
      reply = await client.request(r.path, {
        query: query.cursor ? { ...query, strictCursor: 'true' } : query,
        validation: ticketInput?.validation,
      })
      if (!Array.isArray(reply.data) || reply.data.some((v) => !object(v) || !isId(v.id, r.prefix)))
        throw protocolError()
      if (query.limit && reply.data.length > Number(query.limit)) throw protocolError()
      // Older ticket endpoints ignore a cursor. Never treat their first
      // page as a continuation or claim an exhaustive read.
      if (r.name === 'tickets' && reply.meta?.pagination === undefined) {
        limited = 'tickets'
        if (query.cursor)
          throw new Problem(
            'unsupported_pagination',
            'This server cannot continue a ticket list. Update the server or request the first page without --cursor.'
          )
      }
      if (
        r.name === 'articles' &&
        fields.includes('locale') &&
        reply.data.some((row) => typeof row.locale !== 'string')
      )
        throw new Problem(
          'article_locale_unavailable',
          'This server does not return article locales in lists.',
          1,
          {
            hint: `Set ARTICLE_ID to the article ID. Run quackback articles get "$ARTICLE_ID" --fields locale${client.profileFlag} to check the locale or update the server.`,
          }
        )
      // A key with public article access may get published records even
      // when the endpoint was explicitly asked for drafts.
      if (
        r.name === 'articles' &&
        query.status === 'draft' &&
        reply.data.some((row) => row.publishedAt !== null)
      )
        throw new Problem(
          'draft_access_required',
          'The server did not return a draft-only list. Check Help Center management access.'
        )
    } catch (e) {
      if (!pages) throw e
      const problem = failure(e)
      if (problem.code === 'invalid_cursor') {
        cursor = null
        hasMore = null
      }
      return finish(problem)
    }
    const items = reply.data as RecordData[]
    // A previous hasMore promised a row. Older servers can drop the
    // rest of a timestamp tie. Concurrent edits can also empty this page.
    if (hasMore && items.length === 0) {
      pages++
      hasMore = null
      cursor = null
      return partial(
        'The server promised another page but returned no records. Restart the list. If this persists, update the server before relying on the result.'
      )
    }
    const selected = items.map((item) => project(item, fields))
    size += Buffer.byteLength(JSON.stringify(selected))
    if (size > 32 * 1024 * 1024)
      return partial('The result exceeds 32 MiB. Use the last cursor with a smaller selection.')
    let repeated = false
    for (let i = 0; i < items.length; i++) {
      const id = items[i]!.id as string
      if (ids.has(id)) {
        repeated = true
        continue
      }
      ids.add(id)
      rows.push(selected[i]!)
    }
    pages++
    if (repeated) {
      cursor = null
      hasMore = null
      return partial('A record appeared more than once. Restart the list from the first page.')
    }
    if (r.pagination !== 'cursor') return finish()
    if (limited === 'tickets')
      return opts.all
        ? partial('This server cannot fetch every ticket. Update the server to enable pagination.')
        : finish()
    const page = reply.meta?.pagination
    cursor = null
    hasMore = null
    if (!object(page) || typeof page.hasMore !== 'boolean')
      return partial(
        'The server omitted pagination details. Update the server before listing all results.'
      )
    // Older article searches page through a fixed pool of ranked results.
    // Reaching the end of that pool does not exhaust the matching articles.
    if (r.name === 'articles' && query.search && page.searchMode !== 'keyword')
      limited = 'articleSearch'
    hasMore = page.hasMore
    if (!hasMore && limited === 'articleSearch') {
      hasMore = null
      return opts.all
        ? partial(
            'This server may cap article search results. Update the server or list articles without --search and filter locally.'
          )
        : finish()
    }
    if (!hasMore) return finish()
    if (!isId(page.cursor, r.prefix) || seen.has(page.cursor) || !items.length) {
      hasMore = null
      return partial('The server returned a missing, invalid or repeated cursor. Restart the list.')
    }
    cursor = page.cursor
    if (!opts.all) return finish()
    if (pages >= maxPages)
      return partial('The page budget was reached. Continue with --cursor or narrow the filters.')
    seen.add(cursor)
    query.cursor = cursor
    ticketInput?.validation.labels.delete('cursor')
  }
}

async function get(r: Resource, id: string, opts: Options): Promise<Result> {
  requireId(id, r.prefix)
  const fields = select(r.detailFields, opts.fields)
  const query = opts.locale !== undefined ? { locale: locale(opts.locale) } : undefined
  const client = await connectForRead(opts)
  const { data } = await client.request(r.path + '/' + id, { query })
  if (!object(data) || !isId(data.id, r.prefix) || data.id.slice(-26) !== id.slice(-26))
    throw protocolError()
  return { data: project(data, fields), meta: { ...client.destination, complete: true } }
}

export function readCommands(): Spec[] {
  const specs: Spec[] = []
  for (const r of resources) {
    checkRead(r.path, r.listFields, r.scope, r.pagination)
    if (r.detailFields) checkRead(r.path + '/id', r.detailFields, r.scope, 'none')
    const access = { effect: 'read', scope: r.scope, permission: r.permission } as const
    specs.push({
      path: r.name + ' list',
      description: r.description,
      keywords: r.keywords,
      ...access,
      options: listOptions(r),
      fields: r.listFields,
      defaultFields: r.columns,
      defaultFieldsWithLocale: localizedColumns(r),
      example: r.example ?? 'quackback ' + r.name + ' list --json',
      run: (_, opts) => list(r, opts),
    })
    if (r.detailFields)
      specs.push({
        path: r.name + ' get',
        args: '<id>',
        argumentHint: 'Run quackback ' + r.name + ' list to find the ID in your workspace.',
        description: 'Read one visible ' + r.name.replace(/s$/, '') + ' by its full ID',
        ...access,
        options:
          r.name === 'articles' || r.name === 'changelog' ? [localeOption, ...filters] : filters,
        fields: r.detailFields,
        example: 'quackback ' + r.name + ' get "$' + r.prefix.toUpperCase() + '_ID" --json',
        run: ([id], opts) => get(r, id!, opts),
      })
  }
  return specs
}
