/**
 * Origins the app itself loads scripts from, besides its own: named once here
 * so the loaders and the document content policy agree.
 */

/** The hosted feedback instance whose widget a cloud admin page loads. */
export const CLOUD_WIDGET_ORIGIN = 'https://feedback.quackback.io'

/** Where the Zendesk sidebar app loads the Zendesk app framework from. */
export const ZENDESK_SDK_ORIGIN = 'https://static.zdassets.com'

export const APP_SCRIPT_ORIGINS: readonly string[] = [CLOUD_WIDGET_ORIGIN, ZENDESK_SDK_ORIGIN]
