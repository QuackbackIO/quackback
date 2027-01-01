/**
 * Database seed script for development.
 * Creates realistic demo data (~500 posts) for testing, with a demo admin
 * whose password is public. It refuses to run with NODE_ENV=production unless
 * SEED_ALLOW_PRODUCTION=true is also set (see seed-guard.ts).
 *
 * Usage: bun run db:seed
 */
import { databaseErrorForLog } from '@quackback/logger/errors'
import { config } from 'dotenv'
config({ path: '../../.env', quiet: true })

import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import postgres from 'postgres'
import { generateId } from '@quackback/ids'
import type {
  PostTagId,
  BoardId,
  PostStatusId,
  PrincipalId,
  PostId,
  UserId,
  WorkspaceId,
  ChangelogId,
} from '@quackback/ids'
import { user, account, settings, principal } from './schema/auth'
import { workspaceExperiments } from './schema/labs'
import { boards, postTags, roadmaps, roadmapColumns } from './schema/boards'
import { posts, postTagAssignments, postVotes, postComments } from './schema/posts'
import { postStatuses, DEFAULT_STATUSES } from './schema/statuses'
import { changelogEntries, changelogEntryPosts } from './schema/changelog'
import { segments } from './schema/segments'
import type { SegmentRules } from './schema/segments'
import { seedRefusal } from './seed-guard'

// Before anything connects: a production install is seeded only on purpose.
const refusal = seedRefusal(process.env)
if (refusal) {
  console.error(refusal)
  process.exit(1)
}

const connectionString = process.env.DATABASE_URL!
const client = postgres(connectionString)
const db = drizzle(client)

// Configuration
const CONFIG = {
  users: 30,
  posts: 500,
}

// Demo credentials
const DEMO_USER = {
  email: 'demo@example.com',
  name: 'Demo User',
  password: 'password',
}

// Pre-computed scrypt hash of "password" (compatible with better-auth's hashPassword)
// Format: {salt_hex}:{key_hex} using scrypt N=16384, r=16, p=1, dkLen=64
const DEMO_PASSWORD_HASH =
  '2180e82a0687f69e51799d64752d0093:b6aef896c3437e07e4fa8389a068b2f6baac8f413b987045cbd030e267b0ddba9362541876e4df03108b3c339e7d813c0bce49c8973da0d3d268cb8ec2c16d50'

const DEMO_ORG = {
  name: 'Acme Corp',
  slug: 'acme',
}

// mulberry32: small, fast, and good enough for picking demo data.
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Every draw for the demo data. `SEED_RANDOM` pins it to a generator of the
 * seed's own (the perf bench sets it). It must not be done by replacing
 * Math.random: the postgres driver calls Math.random too, a different number
 * of times in each version, and every such call shifted the data.
 */
function seedRandom(): () => number {
  if (!process.env.SEED_RANDOM) return Math.random
  const draw = seeded(Number(process.env.SEED_RANDOM))
  // SEED_RANDOM_SKIP discards the first draws, so a caller can keep the data an
  // earlier sequence produced.
  for (let i = Number(process.env.SEED_RANDOM_SKIP ?? 0); i > 0; i--) draw()
  return draw
}

const random = seedRandom()

function pick<T>(arr: T[]): T {
  return arr[Math.floor(random() * arr.length)]
}

function randomDate(daysAgo: number): Date {
  const date = new Date()
  date.setDate(date.getDate() - Math.floor(random() * daysAgo))
  return date
}

function textToTipTapJson(text: string) {
  return {
    type: 'doc' as const,
    content: text.split('\n').map((line) => ({
      type: 'paragraph' as const,
      content: line ? [{ type: 'text' as const, text: line }] : [],
    })),
  }
}

// Sample data
const firstNames = [
  'Sarah',
  'Marcus',
  'Emily',
  'David',
  'Rachel',
  'Alex',
  'Jordan',
  'Taylor',
  'Casey',
  'Morgan',
  'Jamie',
  'Riley',
  'Quinn',
  'Avery',
  'Blake',
]
const lastNames = [
  'Chen',
  'Johnson',
  'Rodriguez',
  'Kim',
  'Thompson',
  'Martinez',
  'Lee',
  'Wilson',
  'Brown',
  'Davis',
  'Garcia',
  'Anderson',
  'Taylor',
  'Moore',
  'Jackson',
]

const boardPresets = [
  { name: 'Feature Requests', slug: 'features', description: 'Vote on new feature ideas' },
  { name: 'Bug Reports', slug: 'bugs', description: 'Report and track bugs' },
  { name: 'General Feedback', slug: 'feedback', description: 'Share your thoughts' },
  { name: 'Integrations', slug: 'integrations', description: 'Third-party integration requests' },
]

const tagPresets = [
  { name: 'Bug', color: '#ef4444' },
  { name: 'Feature', color: '#3b82f6' },
  { name: 'Enhancement', color: '#8b5cf6' },
  { name: 'UX', color: '#ec4899' },
  { name: 'Performance', color: '#f59e0b' },
  { name: 'API', color: '#84cc16' },
]

const roadmapPresets = [
  { name: 'Product Roadmap', slug: 'product-roadmap', description: 'Our main product roadmap' },
  { name: 'Q1 2025', slug: 'q1-2025', description: 'Features planned for Q1 2025' },
  { name: 'Mobile App', slug: 'mobile', description: 'Mobile app development roadmap' },
]

const postTitles = [
  'Dark mode support',
  'Slack integration',
  'Export to CSV',
  'Mobile app',
  'Keyboard shortcuts',
  'Search improvements',
  'API documentation',
  'Merge duplicate posts',
  'Custom branding',
  'Email notifications',
  'Two-factor authentication',
  'Bulk actions',
  'Custom fields',
  'Webhooks support',
  'SSO/SAML support',
  'Improved dashboard',
  'Real-time updates',
  'Comment mentions',
  'File attachments',
  'Analytics dashboard',
  'User roles',
  'Audit log',
  'Import from CSV',
  'Public API',
  'Mobile notifications',
  'Offline mode',
  'Custom domains',
  'White-label option',
  'Multi-language support',
  'Advanced filtering',
  'Saved views',
  'Zapier integration',
  'GitHub sync',
  'Jira integration',
  'Linear integration',
  'Roadmap timeline',
  'Gantt chart view',
  'Priority levels',
  'Due dates',
  'Recurring feedback',
]

const postContents = [
  'Would love to see this feature added. Our team would really benefit from it.',
  'This is a must-have for our workflow. Currently using a workaround but native support would be better.',
  'Please prioritize this! Many users have been asking for it.',
  'This would save us hours every week. Really hoping to see this implemented soon.',
  'Our customers keep asking about this. Would be great to have it built-in.',
  '+1 from our team. This is essential for enterprise users.',
  'Coming from a competitor, this was one feature we really miss.',
  'This has been requested multiple times. Any update on the timeline?',
  'Would happily pay extra for this feature. It is critical for our use case.',
  'The current workaround is tedious. A native solution would be much appreciated.',
]

const commentContents = [
  '+1, we need this too!',
  'Any update on this?',
  'This would be huge for our team.',
  'Agreed, please prioritize this.',
  'We have a workaround but native support would be better.',
  'Is this on the roadmap?',
  'Following this thread.',
  'Same here, this is blocking us.',
  'Would love to see this shipped soon!',
  'Thanks for considering this!',
]

const changelogPresets = [
  {
    title: 'Introducing Dark Mode',
    content:
      'We heard your feedback loud and clear! Dark mode is finally here. Toggle it from Settings > Appearance or let your system preference decide. This update also includes improved contrast ratios for better accessibility.',
    status: 'published' as const,
    daysAgo: 3,
  },
  {
    title: 'Slack Integration Now Available',
    content:
      'Connect your workspace to Slack and get real-time notifications for new feedback, votes, and status changes. Set up custom channels for different boards and never miss important updates from your users.',
    status: 'published' as const,
    daysAgo: 14,
  },
  {
    title: 'Export Your Data to CSV',
    content:
      'You can now export your posts, votes, and comments to CSV format. Perfect for reporting, analysis, or backing up your data. Find the export option in Settings > Data.',
    status: 'published' as const,
    daysAgo: 30,
  },
  {
    title: 'Coming Soon: Mobile App',
    content:
      'We are excited to announce that our mobile app is in development! Stay tuned for iOS and Android apps that let you manage feedback on the go. Beta testing will begin next month.',
    status: 'scheduled' as const,
    daysAhead: 7,
  },
  {
    title: 'Improved Search & Filtering',
    content:
      'Finding feedback just got easier. Our new search now supports fuzzy matching, filters by status/board/tag, and remembers your recent searches. Plus, saved views are coming soon!',
    status: 'draft' as const,
  },
  {
    title: 'Q1 2025 Roadmap Update',
    content:
      'Here is what we shipped this quarter and what is coming next. Thank you to everyone who submitted feedback - your input directly shapes our product direction.',
    status: 'published' as const,
    daysAgo: 45,
  },
]

const statusSlugs = ['open', 'under_review', 'planned', 'in_progress', 'complete', 'closed']
const statusWeights = [30, 20, 20, 15, 10, 5] // Weighted distribution

function weightedStatus(): string {
  const total = statusWeights.reduce((a, b) => a + b, 0)
  let roll = random() * total
  for (let i = 0; i < statusSlugs.length; i++) {
    roll -= statusWeights[i]
    if (roll <= 0) return statusSlugs[i]
  }
  return 'open'
}

function generateVoteCount(): number {
  const roll = random()
  if (roll < 0.5) return Math.floor(random() * 10) // 0-9
  if (roll < 0.8) return 10 + Math.floor(random() * 40) // 10-49
  if (roll < 0.95) return 50 + Math.floor(random() * 100) // 50-149
  return 150 + Math.floor(random() * 200) // 150-349
}

async function seed() {
  console.log('Seeding database...\n')

  // Create settings (the singleton settings record) - skip if exists
  const existingSettings = await db.select().from(settings).limit(1)
  if (existingSettings.length === 0) {
    const settingsId: WorkspaceId = generateId('workspace')
    // Mark onboarding as complete so dev environment skips the onboarding flow
    const setupState = {
      version: 2,
      steps: {
        core: true,
        workspace: true,
        startingPoint: {
          outcome: 'product_feedback',
          resourceType: 'board',
          source: 'existing',
          resolution: 'configured',
          completedAt: new Date().toISOString(),
        },
      },
      completedAt: new Date().toISOString(),
      // A seeded demo workspace is a human-completed setup, not a
      // control-plane-provisioned one: 'managed' would route every admin into
      // the cloud onboarding wizard, which bounces against the acknowledged
      // handoff below in an endless redirect.
      completionSource: 'wizard',
      activationHandoffSeenAt: new Date().toISOString(),
      useCase: 'product_feedback',
    }
    await db.transaction(async (tx) => {
      await tx.insert(settings).values({
        id: settingsId,
        name: DEMO_ORG.name,
        slug: DEMO_ORG.slug,
        createdAt: new Date(),
        setupState: JSON.stringify(setupState),
      })
      await tx.insert(workspaceExperiments).values({
        settingsId,
        experimentId: 'refined-visual-theme',
        visible: true,
        enabled: true,
      })
    })
    console.log('Created settings: Acme Corp (onboarding complete)')
  } else {
    console.log('Settings already exist, skipping')
    // Heal a previous seed that created settings without the Labs row.
    await db
      .insert(workspaceExperiments)
      .values({
        settingsId: existingSettings[0]!.id,
        experimentId: 'refined-visual-theme',
        visible: true,
        enabled: true,
      })
      .onConflictDoNothing()
  }

  // Create statuses - use existing or create new
  const statusMap = new Map<string, PostStatusId>()
  const existingStatuses = await db.select().from(postStatuses)
  if (existingStatuses.length > 0) {
    for (const status of existingStatuses) {
      statusMap.set(status.slug, status.id)
    }
    console.log('Using existing statuses')
  } else {
    for (const status of DEFAULT_STATUSES) {
      const result = await db.insert(postStatuses).values(status).returning()
      statusMap.set(status.slug, result[0].id)
    }
    console.log('Created default statuses')
  }

  // Get or create users and principals
  const existingPrincipals = await db
    .select({ id: principal.id, name: user.name })
    .from(principal)
    .innerJoin(user, eq(principal.userId, user.id))

  const principals: Array<{ id: PrincipalId; name: string }> = existingPrincipals.map((m) => ({
    id: m.id as PrincipalId,
    name: m.name,
  }))

  if (principals.length === 0) {
    // Create demo user (owner)
    const demoUserId: UserId = generateId('user')
    const demoPrincipalId: PrincipalId = generateId('principal')
    await db.insert(user).values({
      id: demoUserId,
      name: DEMO_USER.name,
      email: DEMO_USER.email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db.insert(principal).values({
      id: demoPrincipalId,
      userId: demoUserId,
      role: 'admin',
      displayName: DEMO_USER.name,
      createdAt: new Date(),
    })
    // Create credential account for password login
    await db.insert(account).values({
      id: generateId('account'),
      accountId: demoUserId,
      providerId: 'credential',
      userId: demoUserId,
      password: DEMO_PASSWORD_HASH,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    principals.push({ id: demoPrincipalId, name: DEMO_USER.name })

    // Create sample users
    for (let i = 0; i < CONFIG.users; i++) {
      const userId: UserId = generateId('user')
      const principalId: PrincipalId = generateId('principal')
      const name = `${pick(firstNames)} ${pick(lastNames)}`
      const email = `user${i + 1}@example.com`

      await db.insert(user).values({
        id: userId,
        name,
        email,
        emailVerified: true,
        createdAt: randomDate(90),
        updatedAt: new Date(),
      })
      await db.insert(principal).values({
        id: principalId,
        userId: userId,
        role: i < 3 ? 'admin' : 'user', // First 3 are admins
        displayName: name,
        createdAt: randomDate(90),
      })
      principals.push({ id: principalId, name })
    }
    console.log(`Created ${principals.length} users`)
  } else {
    console.log(`Using ${principals.length} existing users`)
  }

  // Create or get tags
  const tagIds: PostTagId[] = []
  const existingTags = await db.select().from(postTags)
  if (existingTags.length > 0) {
    tagIds.push(...existingTags.map((t) => t.id))
    console.log(`Using ${existingTags.length} existing tags`)
  } else {
    for (const t of tagPresets) {
      const tagId = generateId('post_tag')
      await db.insert(postTags).values({
        id: tagId,
        name: t.name,
        color: t.color,
      })
      tagIds.push(tagId)
    }
    console.log(`Created ${tagPresets.length} tags`)
  }

  // Create or get boards
  const boardIds: BoardId[] = []
  const existingBoards = await db.select().from(boards)
  if (existingBoards.length > 0) {
    boardIds.push(...existingBoards.map((b) => b.id))
    console.log(`Using ${existingBoards.length} existing boards`)
  } else {
    for (const b of boardPresets) {
      const boardId = generateId('board')
      await db.insert(boards).values({
        id: boardId,
        slug: b.slug,
        name: b.name,
        description: b.description,
        createdAt: randomDate(60),
      })
      boardIds.push(boardId)
    }
    console.log(`Created ${boardPresets.length} boards`)
  }

  // Create or get roadmaps
  const existingRoadmaps = await db.select().from(roadmaps)
  if (existingRoadmaps.length > 0) {
    console.log(`Using ${existingRoadmaps.length} existing roadmaps`)
  } else {
    for (let i = 0; i < roadmapPresets.length; i++) {
      const r = roadmapPresets[i]
      const roadmapId = generateId('roadmap')
      await db.insert(roadmaps).values({
        id: roadmapId,
        slug: r.slug,
        name: r.name,
        description: r.description,
        visibility: 'public',
        position: i,
        createdAt: randomDate(30),
      })
      const columns = DEFAULT_STATUSES.filter((status) => status.showOnRoadmap).map(
        (status, position) => ({
          roadmapId,
          statusId: statusMap.get(status.slug)!,
          name: status.name,
          color: status.color,
          position,
        })
      )
      await db.insert(roadmapColumns).values(columns)
    }
    console.log(`Created ${roadmapPresets.length} roadmaps`)
  }

  // Check if posts already exist - skip post creation but continue to other sections
  const existingPostCount = await db.select({ id: posts.id }).from(posts).limit(1)
  if (existingPostCount.length > 0) {
    console.log('Posts already exist, skipping post creation')
  } else {
    // Create posts in batches
    console.log(`Creating ${CONFIG.posts} posts...`)
    const postRecords: Array<{ id: PostId; voteCount: number; statusSlug: string }> = []

    const postInserts: (typeof posts.$inferInsert)[] = []
    const postTagInserts: (typeof postTagAssignments.$inferInsert)[] = []

    for (let i = 0; i < CONFIG.posts; i++) {
      const postId = generateId('post')
      const boardId = pick(boardIds)
      const author = pick(principals)
      const statusSlug = weightedStatus()
      const statusId = statusMap.get(statusSlug) ?? null
      const voteCount = generateVoteCount()
      const title =
        postTitles[i % postTitles.length] +
        (i >= postTitles.length ? ` (${Math.floor(i / postTitles.length) + 1})` : '')
      const content = pick(postContents)

      postInserts.push({
        id: postId,
        boardId,
        title,
        content,
        contentJson: textToTipTapJson(content),
        principalId: author.id,
        statusId,
        voteCount,
        createdAt: randomDate(180),
        updatedAt: new Date(),
      })

      postRecords.push({ id: postId, voteCount, statusSlug })

      // Add 1-2 tags
      const numTags = 1 + Math.floor(random() * 2)
      const usedTags = new Set<PostTagId>()
      for (let t = 0; t < numTags; t++) {
        const tagId = pick(tagIds)
        if (!usedTags.has(tagId)) {
          usedTags.add(tagId)
          postTagInserts.push({ postId, tagId })
        }
      }
    }

    // Batch insert posts
    const BATCH_SIZE = 100
    for (let i = 0; i < postInserts.length; i += BATCH_SIZE) {
      await db.insert(posts).values(postInserts.slice(i, i + BATCH_SIZE))
    }
    for (let i = 0; i < postTagInserts.length; i += BATCH_SIZE) {
      await db
        .insert(postTagAssignments)
        .values(postTagInserts.slice(i, i + BATCH_SIZE))
        .onConflictDoNothing()
    }
    console.log(`Created ${CONFIG.posts} posts`)

    // Create votes (sample, not all) - votes require principalId
    console.log('Creating votes...')
    const voteInserts: (typeof postVotes.$inferInsert)[] = []
    for (const post of postRecords) {
      const numVotes = Math.min(post.voteCount, principals.length) // Cap at number of principals
      const shuffledPrincipals = [...principals].sort(() => random() - 0.5)
      for (let v = 0; v < numVotes; v++) {
        voteInserts.push({
          postId: post.id,
          principalId: shuffledPrincipals[v % shuffledPrincipals.length].id,
          createdAt: randomDate(60),
        })
      }
    }
    for (let i = 0; i < voteInserts.length; i += BATCH_SIZE) {
      await db
        .insert(postVotes)
        .values(voteInserts.slice(i, i + BATCH_SIZE))
        .onConflictDoNothing() // Skip duplicate votes (same principal + post)
    }
    console.log(`Created ${voteInserts.length} votes`)

    // Create comments
    console.log('Creating comments...')
    const commentInserts: (typeof postComments.$inferInsert)[] = []
    for (const post of postRecords) {
      const numComments = Math.floor(random() * 5) // 0-4 comments per post
      for (let c = 0; c < numComments; c++) {
        const author = pick(principals)
        commentInserts.push({
          postId: post.id,
          principalId: author.id,
          content: pick(commentContents),
          isTeamMember: random() < 0.2,
          createdAt: randomDate(60),
        })
      }
    }
    for (let i = 0; i < commentInserts.length; i += BATCH_SIZE) {
      await db.insert(postComments).values(commentInserts.slice(i, i + BATCH_SIZE))
    }
    console.log(`Created ${commentInserts.length} comments`)

    // Create changelog entries
    console.log('Creating changelog entries...')

    // Get posts with 'complete' status for linking
    const completePosts = postRecords.filter((p) => p.statusSlug === 'complete')
    let completePostIndex = 0

    const changelogInserts: (typeof changelogEntries.$inferInsert)[] = []
    const changelogPostInserts: (typeof changelogEntryPosts.$inferInsert)[] = []
    const adminPrincipals = principals.slice(0, 4) // First 4 principals are admins

    for (const preset of changelogPresets) {
      const changelogId: ChangelogId = generateId('changelog')
      const author = pick(adminPrincipals)

      let publishedAt: Date | null = null
      if (preset.status === 'published') {
        publishedAt = randomDate(preset.daysAgo ?? 30)
      } else if (preset.status === 'scheduled' && preset.daysAhead) {
        const futureDate = new Date()
        futureDate.setDate(futureDate.getDate() + preset.daysAhead)
        publishedAt = futureDate
      }
      // Draft entries have null publishedAt

      changelogInserts.push({
        id: changelogId,
        title: preset.title,
        content: preset.content,
        contentJson: textToTipTapJson(preset.content),
        principalId: author.id,
        publishedAt,
        // Sample releases are intentionally quiet. Drafts start with the editor default.
        notifyOnPublish: preset.status === 'draft',
        notifiedAt: preset.status === 'published' ? publishedAt : null,
        createdAt: publishedAt ?? new Date(),
        updatedAt: new Date(),
      })

      // Link 0-3 completed posts to some changelog entries (not all)
      // Published entries are more likely to have linked posts
      const shouldLink = preset.status === 'published' && random() > 0.3
      if (shouldLink && completePosts.length > 0) {
        const numLinks = 1 + Math.floor(random() * 3) // 1-3 posts
        for (let l = 0; l < numLinks && completePostIndex < completePosts.length; l++) {
          changelogPostInserts.push({
            changelogEntryId: changelogId,
            postId: completePosts[completePostIndex].id,
          })
          completePostIndex++
        }
      }
    }

    await db.insert(changelogEntries).values(changelogInserts)
    if (changelogPostInserts.length > 0) {
      await db.insert(changelogEntryPosts).values(changelogPostInserts)
    }
    console.log(
      `Created ${changelogInserts.length} changelog entries (${changelogPostInserts.length} linked to posts)`
    )
  } // end of "posts don't exist" block

  // Create default segments
  const existingSegments = await db.select({ id: segments.id }).from(segments).limit(1)
  if (existingSegments.length === 0) {
    const newUsersRules: SegmentRules = {
      match: 'all',
      conditions: [{ attribute: 'created_at_days_ago', operator: 'lt', value: 7 }],
    }
    const activeUsersRules: SegmentRules = {
      match: 'any',
      conditions: [
        { attribute: 'post_count', operator: 'gt', value: 0 },
        { attribute: 'comment_count', operator: 'gt', value: 0 },
        { attribute: 'vote_count', operator: 'gt', value: 0 },
      ],
    }
    await db.insert(segments).values([
      {
        id: generateId('segment'),
        name: 'New Users',
        slug: 'new-users',
        description: 'Users who joined within the last 7 days',
        type: 'dynamic',
        color: '#3b82f6',
        rules: newUsersRules,
      },
      {
        id: generateId('segment'),
        name: 'Active Users',
        slug: 'active-users',
        description: 'Users with at least one post, comment, or vote',
        type: 'dynamic',
        color: '#10b981',
        rules: activeUsersRules,
      },
    ])
    console.log('Created 2 default segments (New Users, Active Users)')
  }

  console.log('\n✅ Seed complete!\n')
  console.log('Demo account:')
  console.log(`  Email: ${DEMO_USER.email}`)
  console.log(`  Password: ${DEMO_USER.password}\n`)
  console.log(`Portal: http://localhost:3000`)

  await client.end()
}

/** Settles when the seed has finished, so a caller that imports this can follow it. */
export const seedDone = seed().catch(async (error) => {
  console.error('Seed failed:', databaseErrorForLog(error) ?? error)
  await client.end()
  process.exitCode = 1
})
