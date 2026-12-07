/**
 * CLI: set the theme's mode (settings.branding_config.themeMode) to light,
 * dark or user, or clear it, then bust the cached workspace settings so a
 * running server sees it at once. Prints the mode it replaced ("" for none),
 * so a spec can put it back.
 *
 * Usage: bun set-theme-mode.ts <light|dark|user|none>
 */
import { bustWorkspaceSettings, openDb } from './_lib'

const mode = process.argv[2]
if (!mode || !['light', 'dark', 'user', 'none'].includes(mode)) {
  console.error('Usage: bun set-theme-mode.ts <light|dark|user|none>')
  process.exit(1)
}

const sql = openDb()

try {
  const rows = await sql<{ previous: string | null }[]>`
    WITH target AS (
      SELECT id, coalesce(nullif(branding_config, '')::jsonb, '{}'::jsonb) AS config
      FROM settings ORDER BY created_at ASC LIMIT 1
    )
    UPDATE settings s
    SET branding_config = (CASE WHEN ${mode} = 'none' THEN t.config - 'themeMode'
                           ELSE t.config || jsonb_build_object('themeMode', ${mode}::text) END)::text
    FROM target t
    WHERE s.id = t.id
    RETURNING t.config ->> 'themeMode' AS previous`
  if (rows.length === 0) throw new Error('No settings row found (run the seed first)')
  await bustWorkspaceSettings(sql)
  console.log(rows[0].previous ?? '')
  await sql.end()
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  await sql.end()
  process.exit(1)
}
