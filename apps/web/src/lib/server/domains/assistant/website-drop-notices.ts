/**
 * Telling an admin why a website they added is gone. A new whole site whose
 * address another website already holds is accepted, because its crawl may
 * find pages of its own; when it finds none, its first run removes it
 * (`dropEmptyNewWebsite`). The run records a notice here, naming the website
 * that holds the address, and the Websites list shows it until someone
 * dismisses it or it expires.
 *
 * Notices are members of one keyed set in `kv_set_member`, each with its own
 * expiry: short-lived, per workspace, and no table of their own.
 */
import { sql } from 'drizzle-orm'
import { db, type Transaction } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { currentWorkspaceNamespace } from '@/lib/server/workspaces/workspace-keyed'

const SET_KEY = 'assistant:websites:dropped'

/** How long a notice stays when nobody dismisses it. */
export const WEBSITE_DROP_NOTICE_TTL_SECONDS = 7 * 24 * 60 * 60

/** A website removed because its crawl found nothing another website does not hold. */
export interface WebsiteDropNotice {
  /** The removed website's id. */
  id: string
  /** The removed website, as the list named it. */
  site: string
  /** The website that holds its address, as the list names it; null when it has none. */
  holder: string | null
}

type Executor = typeof db | Transaction

/**
 * Record a notice, in `executor` so it commits with the removal. Recording
 * the same notice again only renews its expiry.
 */
export async function recordWebsiteDrop(
  notice: WebsiteDropNotice,
  executor: Executor = db
): Promise<void> {
  // Fixed key order, so a retried run writes the same member.
  const member = JSON.stringify({ id: notice.id, site: notice.site, holder: notice.holder })
  await executor.execute(sql`
    INSERT INTO kv_set_member (workspace_key, set_key, member, expires_at)
    VALUES (
      ${currentWorkspaceNamespace()},
      ${SET_KEY},
      ${member},
      now() + make_interval(secs => ${WEBSITE_DROP_NOTICE_TTL_SECONDS})
    )
    ON CONFLICT (workspace_key, set_key, member) DO UPDATE
      SET expires_at = EXCLUDED.expires_at
  `)
}

/** The notices not dismissed or expired, newest first. */
export async function listWebsiteDropNotices(): Promise<WebsiteDropNotice[]> {
  const result = await db.execute(sql`
    SELECT member FROM kv_set_member
    WHERE workspace_key = ${currentWorkspaceNamespace()}
      AND set_key = ${SET_KEY}
      AND expires_at > now()
    ORDER BY expires_at DESC
  `)
  return getExecuteRows<{ member: string }>(result).flatMap(({ member }) => {
    try {
      const parsed = JSON.parse(member) as Partial<WebsiteDropNotice>
      if (typeof parsed.id !== 'string' || typeof parsed.site !== 'string') return []
      return [
        {
          id: parsed.id,
          site: parsed.site,
          holder: typeof parsed.holder === 'string' ? parsed.holder : null,
        },
      ]
    } catch {
      return []
    }
  })
}

/** Dismiss the notice for a removed website. Dismissing one already gone is not an error. */
export async function dismissWebsiteDropNotice(id: string): Promise<void> {
  await db.execute(sql`
    DELETE FROM kv_set_member
    WHERE workspace_key = ${currentWorkspaceNamespace()}
      AND set_key = ${SET_KEY}
      AND member::jsonb->>'id' = ${id}
  `)
}
