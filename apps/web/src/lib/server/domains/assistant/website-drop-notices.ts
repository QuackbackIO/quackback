/**
 * Telling an admin why a website they added is gone. A new whole site whose
 * address another website already holds is accepted, because its crawl may
 * find pages of its own; when it finds none, its first run removes it
 * (`dropEmptyNewWebsite`). The run records a notice here, naming the website
 * that holds the address, and the Websites list shows it until someone
 * dismisses it or it expires.
 *
 * Notices are members of one keyed set in `kv_set_member`, each with its own
 * expiry: short-lived, per workspace, and no table of their own. A notice is
 * keyed by what it says (the site and its holder), so the same removal again
 * replaces the notice rather than adding a second one.
 */
import {
  kvSetMemberPut,
  kvSetMemberRemove,
  kvSetMembers,
  type KvOptions,
} from '@/lib/server/kv/pg-kv'

const SET_KEY = 'assistant:websites:dropped'

/** How long a notice stays when nobody dismisses it. */
export const WEBSITE_DROP_NOTICE_TTL_SECONDS = 7 * 24 * 60 * 60

/** What a notice says: the removed website and who holds its address. */
export interface WebsiteDropNoticeText {
  /** The removed website, as the list named it. */
  site: string
  /** The website that holds its address, as the list names it; null when it has none. */
  holder: string | null
}

/** A notice as the list shows it. */
export interface WebsiteDropNotice extends WebsiteDropNoticeText {
  /** Identifies the notice to dismiss it. */
  id: string
}

/**
 * Record a notice, in `opts.executor` so it commits with the removal. The same
 * notice recorded again is the same notice, with its expiry renewed.
 */
export async function recordWebsiteDrop(
  notice: WebsiteDropNoticeText,
  opts: KvOptions = {}
): Promise<void> {
  // Fixed key order: the same site and holder always make the same member.
  const member = JSON.stringify({ site: notice.site, holder: notice.holder })
  await kvSetMemberPut(SET_KEY, member, WEBSITE_DROP_NOTICE_TTL_SECONDS, opts)
}

/** The notices not dismissed or expired, newest first. */
export async function listWebsiteDropNotices(): Promise<WebsiteDropNotice[]> {
  return (await kvSetMembers(SET_KEY)).flatMap((member) => {
    try {
      const parsed = JSON.parse(member) as Partial<WebsiteDropNoticeText>
      if (typeof parsed.site !== 'string') return []
      return [
        {
          id: member,
          site: parsed.site,
          holder: typeof parsed.holder === 'string' ? parsed.holder : null,
        },
      ]
    } catch {
      return []
    }
  })
}

/** Dismiss a notice. Dismissing one already gone is not an error. */
export async function dismissWebsiteDropNotice(id: string): Promise<void> {
  await kvSetMemberRemove(SET_KEY, id)
}
