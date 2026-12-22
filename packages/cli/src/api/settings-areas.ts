// Keep preview requests restricted to the areas with a reviewed write contract.
export const settingsPermissions = {
  branding: 'settings.branding',
  portal: 'settings.branding',
  messenger: 'settings.manage',
  modules: 'settings.manage',
  office_hours: 'office_hours.manage',
  routing: 'routing.manage',
  email_ack: 'channel_account.manage',
  auto_close: 'workflow.manage',
  close_spam: 'workflow.manage',
  default_sla: 'sla.manage',
  status: 'status_page.manage',
  changelog: 'changelog.manage',
  help_center: 'help_center.manage',
  languages: 'settings.manage',
}
export type Area = keyof typeof settingsPermissions
export function settingsWriteScopes(area: Area) {
  const other =
    area === 'help_center'
      ? 'write:article'
      : area === 'changelog'
        ? 'write:changelog'
        : area === 'status'
          ? 'write:feedback'
          : ['routing', 'email_ack', 'auto_close', 'close_spam', 'default_sla'].includes(area)
            ? 'write:chat'
            : null
  return other ? ['write:settings', other] : ['write:settings']
}
export const isArea = (value: unknown): value is Area =>
  typeof value === 'string' && Object.hasOwn(settingsPermissions, value)
