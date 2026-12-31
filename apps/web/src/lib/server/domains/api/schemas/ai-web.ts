import { resource } from './resource'
import {
  addWebsiteBody,
  noticeChoice,
  changeAvailability,
  pageQuery,
  pageToggle,
} from '../ai-web-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
const availability = z.object({ agent: z.boolean(), copilot: z.boolean() })
const text = z.string().nullable()
const page = z.object({
  id,
  websiteId: id.nullable(),
  title: z.string(),
  url: text,
  enabled: z.boolean(),
  availability,
  fetchedAt: z.string(),
  failedAt: text,
  failureReason: text,
})
const failed = z.object({ id, url: text, reason: z.string(), failedAt: text })
const site = z.object({
  id: id.nullable(),
  label: z.string(),
  mode: z.string(),
  pageCount: z.number(),
  pageLimit: z.number().nullable(),
  failedPages: z.array(failed),
  lastSyncedAt: text,
  syncing: z.boolean(),
  availability,
  createdAt: z.string(),
})

resource('/ai/websites', 'Quackback AI', {
  get: {
    summary: 'List AI knowledge websites, page failures, synchronization status and notices',
    description: 'The shared library is visible to managers of either assistant.',
    data: z.object({
      websites: z.array(site),
      notices: z.array(z.object({ notice: z.string(), site: z.string(), holder: text })),
    }),
  },
  post: {
    summary: 'Read a public knowledge page and optionally queue a same-origin crawl',
    description:
      'Use a public URL with permission to store its content. This adds a recurring knowledge source. When another site already owns the seed, seedPage is null. The queued crawl can still add new pages.',
    body: addWebsiteBody,
    created: true,
    data: z.object({ websiteId: id, queued: z.boolean(), seedPage: page.nullable() }),
  },
})
resource('/ai/websites/notices/dismiss', 'Quackback AI', {
  post: {
    summary: 'Dismiss a website notice using its notice hash',
    description: 'Any AI manager with write:feedback can dismiss a shared website notice.',
    body: noticeChoice,
    data: z.object({ dismissed: z.boolean() }),
  },
})
resource('/ai/websites/{websiteId}/sync', 'Quackback AI', {
  post: {
    summary: 'Queue a refresh unless this website is already syncing',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ queued: z.boolean() }),
  },
})
resource('/ai/websites/{websiteId}/availability', 'Quackback AI', {
  put: {
    summary: 'Choose which assistants can use this website and its pages',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: changeAvailability,
    data: z.object({ id }),
  },
})
resource('/ai/websites/{websiteId}', 'Quackback AI', {
  delete: {
    summary: 'Delete a recurring website and all of its knowledge pages',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ id }),
  },
})
resource('/ai/pages', 'Quackback AI', {
  get: {
    summary: 'List AI knowledge pages with refresh results and availability',
    description: 'The shared library is visible to managers of either assistant.',
    query: pageQuery,
    data: z.array(page),
  },
})
resource('/ai/pages/{webPageId}/enabled', 'Quackback AI', {
  put: {
    summary: 'Enable or disable one page as a knowledge source',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: pageToggle,
    data: page,
  },
})
resource('/ai/pages/{webPageId}/availability', 'Quackback AI', {
  put: {
    summary: 'Choose which assistants can use this page',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    body: changeAvailability,
    data: page,
  },
})
resource('/ai/pages/{webPageId}', 'Quackback AI', {
  delete: {
    summary: 'Remove one page. A later crawl may discover it again',
    description:
      'Requires permission to manage every assistant this item affects, before and after the change.',
    data: z.object({ id }),
  },
})
