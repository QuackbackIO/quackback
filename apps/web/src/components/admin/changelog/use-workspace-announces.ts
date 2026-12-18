import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'

/**
 * How the widget shows new updates on its launcher (Settings > Widget): as a
 * card above it, where an entry's own choice matters, or as a dot. Null while
 * the widget is off or shows no Changelog tab. Read from the workspace's
 * public widget config, which every admin page has.
 */
export function useWorkspaceLauncherUpdates(): 'card' | 'dot' | null {
  const widget = useWorkspaceSettings()?.publicWidgetConfig
  if (!widget?.enabled || widget.tabs?.changelog === false) return null
  return widget.changelog?.announceOnLauncher === true ? 'card' : 'dot'
}
