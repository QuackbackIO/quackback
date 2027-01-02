/**
 * Principal domain types
 *
 * These types are safe to import from client-side code as they have
 * no database dependencies.
 */

import type { PrincipalId, UserId } from '@quackback/ids'

/**
 * Team member info with user details
 */
export interface TeamMember {
  id: PrincipalId
  userId: UserId
  name: string | null
  email: string | null
  image: string | null
  role: string
  createdAt: Date
  /** Latest surviving session or successful SSO sign-in, if known. */
  lastSignInAt: Date | null
  /**
   * The language the teammate chose, and the one their browser last asked
   * for. Read by the team roster (listTeamMembers); absent on other reads.
   */
  language?: { chosen: string | null; detected: string | null }
}
