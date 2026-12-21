// Expectations are independent of the CLI's header aliases and parser.
// Field order for posts: title, content, author, votes, UTC time, status, tag.
const feb = '2024-02-29T01:02:03.000Z'
const march = '2024-03-01T00:00:00.000Z'
const status = { Planned: 'planned', Open: 'open' }
export const posts = {
  csv: {
    unmapped: true,
    columns: {
      Key: 'source_id',
      Subject: 'title',
      Customer: 'author_name',
      Notes: 'content',
      Count: 'vote_count',
      Opened: 'created_at',
    },
    rows: [
      [
        'Exports, faster',
        'Keep "all" rows.\nInclude headers.',
        'Jo',
        3,
        '2024-02-29T00:02:03.000Z',
        'open',
        false,
      ],
      ['Better filters', 'Café 🦆', 'Zoë', 0, march, 'open', false],
    ],
  },
  intermediate: {
    inventory: { comments: 1, votes: 1, notes: 1 },
    emails: 2,
    related: 3,
    rows: [
      ['More shortcuts', 'Keep toolbar actions', 'Devon', 2, feb, 'planned', true],
      ['Export threads', 'Include public replies', 'Avi', 7, march, 'open', false],
    ],
  },
  canny: {
    statuses: status,
    headers: { 'Post URL': 'source_id', 'Score (Total Votes)': 'vote_count' },
    rows: [
      ['Índex, please', 'Group by project.\nUse a date range.', 'Rory', 23, feb, 'planned', true],
      ['Duplicate title', 'Keep IDs stable', 'Lee', 0, march, 'open', false],
    ],
  },
  'canny-ideas': {
    unmapped: true,
    statuses: status,
    inventory: { insights: 88, usersReported: 11, companiesReported: 4 },
    columns: { 'External ID': 'source_id', 'Submitted By': 'author_name' },
    rows: [
      ['Team digest', 'Weekly updates', 'Morgan', 0, '2024-02-29T00:00:00.000Z', 'planned', false],
      ['Labels', 'Allow colors', 'Rowan', 0, march, 'open', false],
    ],
  },
  featurebase: {
    statuses: status,
    emails: 2,
    boards: ['Feedback', 'Mobile'],
    inventory: { requesters: 31 },
    headers: {
      'Post URL': 'source_id',
      'Post Content': 'content',
      'Author’s Email': 'author_email',
      'Upvote Count': 'ignore',
    },
    rows: [
      ['Queue view', 'Pin important items', 'Ari', 0, feb, 'planned', true],
      ['Offline edits', 'Sync on reconnect', 'Anita', 0, march, 'open', false],
    ],
  },
  uservoice: {
    statuses: status,
    inventory: { repeatedAccountRows: 1 },
    emails: 2,
    headers: {
      'Idea ID': 'source_id',
      'Public Status Name': 'status',
      'Forum Name': 'board',
      'Created Timestamp': 'created_at',
      'Idea Creator Email Address': 'author_email',
      'User Email Address': 'ignore',
    },
    rows: [
      ['Dark mode', 'Dim the sidebar', 'Sage', 6, feb, 'planned', true],
      ['Accessible charts', 'Use patterns', 'Riley', 1, march, 'open', false],
    ],
  },
  productboard: {
    emails: 2,
    headers: {
      source_id: 'ignore',
      uuid: 'source_id',
      user_name: 'author_name',
      user_email: 'author_email',
      creator_email: 'ignore',
    },
    rows: [
      ['Import logs', 'Show errors per row', 'Taylor', 0, feb, 'open', true],
      ['Bookmark view', 'Share URLs', 'Jules', 0, march, 'open', false],
    ],
  },
  json: {
    rows: [
      ['Quick reply', 'Hello\nagain', 'Shay', 9, feb, 'open', false],
      ['Search logs', 'Filter by service', 'Amy', 1, march, 'open', false],
    ],
  },
}
export const guides = {
  markdown: { name: 'Markdown' },
  docusaurus: { name: 'Docusaurus', issue: 'dynamic_sidebar' },
  mintlify: { name: 'Mintlify', listed: true },
  gitbook: { name: 'GitBook', listed: true },
  readme: { name: 'ReadMe', listed: true, issue: 'restricted_page' },
  mkdocs: { name: 'MkDocs', listed: true },
  fern: { name: 'Fern', listed: true },
  notion: { name: 'Notion', auto: 'markdown' },
  confluence: { name: 'Confluence', auto: 'html' },
}
export const inventories = {
  html: { articles: 2, internalLinks: 2 },
  people: { people: 2, companies: 2, memberships: 3, ignoredAccessFields: 2 },
  intercom: {
    articles: 2,
    versions: 3,
    locales: 2,
    published: 2,
    drafts: 1,
    restrictedVersions: 1,
    unpublishedChanges: 1,
    joinedReferences: 1,
  },
  zendesk: {
    articles: 1,
    versions: 2,
    locales: 2,
    published: 1,
    drafts: 1,
    restrictedVersions: 1,
    outdatedVersions: 1,
    joinedReferences: 1,
  },
  helpscout: {
    articles: 1,
    versions: 1,
    published: 1,
    joinedReferences: 1,
    publicUrls: 1,
    referencedParents: 1,
  },
  crisp: {
    articles: 1,
    versions: 2,
    published: 1,
    drafts: 1,
    locales: 2,
    publicUrls: 1,
    hiddenVersions: 1,
    unknownAudience: 2,
  },
}
