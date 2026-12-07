/**
 * Better Auth endpoints closed to HTTP.
 *
 * `disabledPaths` is checked by Better Auth's router only, so every endpoint
 * here stays callable in process through `auth.api.*`.
 *
 * - `/token`: the JWT plugin's endpoint, which conflicts with OAuth's
 *   `/oauth2/token`. Does not affect magic links or sessions.
 * - `/email-otp/request-email-change` and `/email-otp/change-email`: changing
 *   the account's address. They are reached through `functions/contact-email.ts`,
 *   which first proves the current address and applies the domain rules.
 *   Called directly, they need nothing but a session.
 * - `/device`, `/device/approve`, `/device/deny` and `/device/token`: the device
 *   sign-in library endpoints. The person's side goes through
 *   `functions/device-auth.ts`, which requires a recent sign-in, narrows the
 *   grant to what the client asked for and writes the audit row; routed, they
 *   would skip all three. `/device/token` mints a first-party session token and
 *   is not how these clients exchange a code (`/oauth2/token` is).
 *   `/device/code`, the client's own request, stays open.
 * - `/email-otp/request-password-reset`, `/forget-password/email-otp` and
 *   `/email-otp/reset-password`: the email-code plugin's password reset. This
 *   app resets a password through the emailed link (`/request-password-reset`
 *   and `/reset-password`) and calls none of these.
 */
export const HTTP_DISABLED_AUTH_PATHS = [
  '/token',
  '/email-otp/request-email-change',
  '/email-otp/change-email',
  '/device',
  '/device/approve',
  '/device/deny',
  '/device/token',
  '/email-otp/request-password-reset',
  '/forget-password/email-otp',
  '/email-otp/reset-password',
]
