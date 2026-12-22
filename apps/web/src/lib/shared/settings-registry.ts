/**
 * The settings registry's pure half: what each area is, who may read and
 * write it, and the shapes of its value and its patch.
 *
 * The app, the REST API and MCP all read this one table, so an area's
 * permission and schemas cannot differ between them. The server half
 * (`domains/settings-registry`) adds the handlers that read, apply and undo.
 */
import { z } from 'zod'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { officeHoursScheduleSchema } from '@/lib/shared/office-hours'
import {
  SETTINGS_EFFECTS,
  settingsPatchSchemas,
  type SettingsArea,
} from '@/lib/shared/assistant/settings-proposals'
import { helpCenterValueSchema } from '@/lib/shared/schemas/help-center-settings'
import { languagesValueSchema } from '@/lib/shared/languages-settings'

export {
  SETTINGS_AREAS,
  settingsAreaSchema,
  type SettingsArea,
} from '@/lib/shared/assistant/settings-proposals'

export interface SettingsAreaMeta {
  id: SettingsArea
  title: string
  description: string
  /** Needed to read the area and to write it. Reading is never wider than writing. */
  permission: PermissionKey
  /** The page in the app that edits the area. */
  href: string
}

export const SETTINGS_AREA_META: Record<SettingsArea, SettingsAreaMeta> = {
  branding: {
    id: 'branding',
    title: 'Branding',
    description: 'Theme mode and the light and dark colors, font and radius.',
    permission: PERMISSIONS.SETTINGS_BRANDING,
    // Edited on the Customise page, which Settings > Portal leads to.
    href: '/admin/settings/portal/customise',
  },
  portal: {
    id: 'portal',
    title: 'Workspace name',
    description: 'The name shown across the portal.',
    // Portal settings opens with the branding permission alone.
    permission: PERMISSIONS.SETTINGS_BRANDING,
    href: '/admin/settings/portal',
  },
  office_hours: {
    id: 'office_hours',
    title: 'Office hours',
    description: 'When the team is available: timezone, weekly intervals and holidays.',
    permission: PERMISSIONS.OFFICE_HOURS_MANAGE,
    href: '/admin/settings/office-hours',
  },
  messenger: {
    id: 'messenger',
    title: 'Messenger',
    description: 'Whether the customer Messenger is on, and its welcome message.',
    permission: PERMISSIONS.SETTINGS_MANAGE,
    href: '/admin/settings/channels/messenger',
  },
  modules: {
    id: 'modules',
    title: 'Modules',
    description:
      'Enable or disable the changelog, support inbox, tickets, help center and status page.',
    permission: PERMISSIONS.SETTINGS_MANAGE,
    href: '/admin/settings/general',
  },
  routing: {
    id: 'routing',
    title: 'Inbox routing',
    description: 'Assign incoming conversations to active teammates.',
    permission: PERMISSIONS.ROUTING_MANAGE,
    href: '/admin/settings/workflows',
  },
  email_ack: {
    id: 'email_ack',
    title: 'Email acknowledgements',
    description: 'Automatically acknowledge new support emails.',
    permission: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
    href: '/admin/settings/channels/email',
  },
  auto_close: {
    id: 'auto_close',
    title: 'Abandoned conversations',
    description: 'Set how long to wait before closing abandoned workflow conversations.',
    permission: PERMISSIONS.WORKFLOW_MANAGE,
    href: '/admin/settings/workflows',
  },
  close_spam: {
    id: 'close_spam',
    title: 'Spam handling',
    description: 'Close conversations marked as spam by a workflow.',
    permission: PERMISSIONS.WORKFLOW_MANAGE,
    href: '/admin/settings/workflows',
  },
  default_sla: {
    id: 'default_sla',
    title: 'Default SLA',
    description: 'Apply an SLA policy to new conversations, or set policyId to null to clear it.',
    permission: PERMISSIONS.SLA_MANAGE,
    href: '/admin/settings/sla',
  },
  status: {
    id: 'status',
    title: 'Status page',
    description:
      'Control visibility, the messenger banner, page text and subscriber emails. Publish with modules.statusPage.',
    permission: PERMISSIONS.STATUS_PAGE_MANAGE,
    href: '/admin/settings/status',
  },
  changelog: {
    id: 'changelog',
    title: 'Changelog',
    description: 'Who can read the changelog and whether it sends email.',
    permission: PERMISSIONS.CHANGELOG_MANAGE,
    href: '/admin/settings/changelog',
  },
  help_center: {
    id: 'help_center',
    title: 'Help Center',
    description:
      'Edit the homepage title, description, header links and search engine settings. Header links replace the whole list.',
    permission: PERMISSIONS.HELP_CENTER_MANAGE,
    href: '/admin/settings/help-center',
  },
  languages: {
    id: 'languages',
    title: 'Languages',
    description:
      "The languages the workspace offers its customers. defaultLanguage is the one the team writes in; extraLanguages are the others, in the order they were added, and everything that is translated is translated into them. translateArticles, translateChangelog, translatePosts and translateConversations turn each automatic translation on; each needs an AI model, and all but conversations need the AI translation plan feature. Adding the first extra language turns on the ones that can run. glossary lists terms: one with no translations is never translated, and one with translations is always translated that way. pageLabels are the words an extra language shows on its help center pages; an empty title or description shows the default language's. A new default language that is an extra language swaps in: its translations become the main articles.",
    permission: PERMISSIONS.SETTINGS_MANAGE,
    href: '/admin/settings/languages',
  },
}

const themeVariables = z.record(z.string(), z.unknown())

/** The value of each area, as the registry reads it. */
export const settingsReadSchemas = {
  branding: z.object({
    themeMode: z.enum(['light', 'dark', 'user']),
    light: themeVariables,
    dark: themeVariables,
    /** Read-only here; a logo is chosen on the branding page. */
    logoKey: z.string().nullable(),
  }),
  portal: z.object({ displayName: z.string() }),
  messenger: z.object({ enabled: z.boolean(), welcomeMessage: z.string() }),
  modules: z.object({
    changelog: z.boolean(),
    supportInbox: z.boolean(),
    supportTickets: z.boolean(),
    helpCenter: z.boolean(),
    statusPage: z.boolean(),
  }),
  office_hours: officeHoursScheduleSchema,
  routing: settingsPatchSchemas.routing.required(),
  email_ack: settingsPatchSchemas.email_ack.required(),
  auto_close: settingsPatchSchemas.auto_close.required(),
  close_spam: settingsPatchSchemas.close_spam.required(),
  default_sla: settingsPatchSchemas.default_sla.required(),
  status: settingsPatchSchemas.status.required(),
  changelog: z.object({
    audience: z.enum(['public', 'authenticated']),
    autoSubscribe: z.boolean(),
    emailsDisabled: z.boolean(),
  }),
  help_center: helpCenterValueSchema,
  languages: languagesValueSchema,
} as const satisfies Record<SettingsArea, z.ZodType>

/** The merge patch each area accepts. */
export const settingsAreaPatchSchemas = settingsPatchSchemas

/** Any area's patch, for a surface that names the area in a separate field. */
export const settingsAnyAreaPatchSchema = z.union([
  settingsPatchSchemas.branding.meta({ title: 'branding' }),
  settingsPatchSchemas.portal.meta({ title: 'portal' }),
  settingsPatchSchemas.messenger.meta({ title: 'messenger' }),
  settingsPatchSchemas.modules.meta({ title: 'modules' }),
  settingsPatchSchemas.office_hours.meta({ title: 'office_hours' }),
  settingsPatchSchemas.routing.meta({ title: 'routing' }),
  settingsPatchSchemas.email_ack.meta({ title: 'email_ack' }),
  settingsPatchSchemas.auto_close.meta({ title: 'auto_close' }),
  settingsPatchSchemas.close_spam.meta({ title: 'close_spam' }),
  settingsPatchSchemas.default_sla.meta({ title: 'default_sla' }),
  settingsPatchSchemas.status.meta({ title: 'status' }),
  settingsPatchSchemas.changelog.meta({ title: 'changelog' }),
  settingsPatchSchemas.help_center.meta({ title: 'help_center' }),
  settingsPatchSchemas.languages.meta({ title: 'languages' }),
])

/** A field an operator or the config file holds, so no one may change it here. */
export const lockedFieldSchema = z.object({
  field: z.string(),
  reason: z.enum(['config_file', 'operator']),
})
export type LockedField = z.infer<typeof lockedFieldSchema>

export const settingsChangeEntrySchema = z.object({
  path: z.array(z.string()),
  before: z.unknown(),
  after: z.unknown(),
  effects: z.array(z.enum(SETTINGS_EFFECTS)).optional(),
})
export type SettingsChangeEntry = z.infer<typeof settingsChangeEntrySchema>

/** A receipt id: the audit row of a direct write. */
export const settingsReceiptIdSchema = z
  .string()
  .regex(/^audit_[0-9a-z]{26}$/, 'Not a settings receipt id')

/** What a write did, with the values before and after. */
export const settingsReceiptSchema = z.object({
  id: settingsReceiptIdSchema,
  area: z.string(),
  appliedAt: z.string(),
  revision: z.string(),
  changes: z.array(settingsChangeEntrySchema),
  before: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()),
  undoable: z.boolean(),
})
export type SettingsReceipt = z.infer<typeof settingsReceiptSchema>
