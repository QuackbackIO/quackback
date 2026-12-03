/**
 * Whether the workspace's plan includes checked monitors (URL checks run by
 * the prober). Test now and checked-monitor setup are offered only when it
 * does.
 *
 * The single seam for checked-monitor plan limits: every plan allows them
 * here, and a plan limit replaces this body and nothing else.
 */
export async function planAllowsCheckedMonitors(): Promise<boolean> {
  return true
}
