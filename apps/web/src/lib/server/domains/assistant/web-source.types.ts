import {
  type AssistantWebSource,
  type AssistantWebsiteMode,
  type WebPageFailureReason,
} from '@/lib/server/db'
import type { AssistantWebSourceId, AssistantWebsiteId } from '@quackback/ids'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

/** A web source as the admin list shows it: everything but the stored page text. */
export type WebSourceListItem = Omit<AssistantWebSource, 'content'>

// ---------------------------------------------------------------- websites

/** A page that failed its last read, as a website's row menu lists it. */
export interface FailedWebPage {
  id: AssistantWebSourceId
  url: string
  reason: WebPageFailureReason
  failedAt: Date | null
}

/** One website as the Websites list shows it. */
export interface WebsiteListItem {
  /**
   * Null for the pages of a host stored before websites existed, until the
   * startup backfill gives them a website: shown, but not yet changeable.
   */
  id: AssistantWebsiteId | null
  key: string
  /** The host, with the seed's path unless it is a whole host of older pages. */
  label: string
  mode: AssistantWebsiteMode
  pageCount: number
  /**
   * The page cap, when a whole-site website's last crawl stopped at it with
   * links left unread. Null otherwise, and for a refresh-only website, which
   * never adds pages.
   */
  pageLimit: number | null
  failedPages: FailedWebPage[]
  lastSyncedAt: Date | null
  syncing: boolean
  /** Every assistant the website or any of its pages is on: what a change to it touches. */
  availability: AssistantAvailability
  createdAt: Date
}
