import { errorMessageForDisplay } from '@quackback/logger/errors'
import { recordAuditEvent, type AuditActor, type AuditEventType } from '@/lib/server/audit/log'
import type { SignInMethodGuard } from '@/lib/server/auth/sign-in-method-availability'
import type { UpdateAuthConfigActionInput } from '@/lib/shared/schemas/sign-in'

/**
 * OAuth toggles that get their own audit event when flipped. Other
 * provider toggles (google, github, etc.) are routine OAuth IdP
 * changes — useful but not security-critical enough to warrant a
 * named event-type slot. Password and magic-link are different
 * because flipping either one changes the workspace's break-glass
 * surface.
 */
const AUDIT_TRACKED_OAUTH_KEYS: Array<{
  key: 'password' | 'magicLink'
  enabled: AuditEventType
  disabled: AuditEventType
}> = [
  { key: 'password', enabled: 'auth.password.enabled', disabled: 'auth.password.disabled' },
  {
    key: 'magicLink',
    enabled: 'auth.magic_link.enabled',
    disabled: 'auth.magic_link.disabled',
  },
]

export async function changeSignInMethods(
  { actor, headers }: { actor: AuditActor; headers: Headers },
  data: UpdateAuthConfigActionInput
) {
  const { updateAuthConfig, getAuthConfig } =
    await import('@/lib/server/domains/settings/settings.service')

  // Snapshot when the payload touches an audit-tracked key OR the
  // ssoOidc subtree. Both audits compare prior/new state to decide
  // whether to emit. Routine non-tracked saves skip the read.
  const tracksAnyToggle = Boolean(
    data.oauth && AUDIT_TRACKED_OAUTH_KEYS.some(({ key }) => key in (data.oauth ?? {}))
  )
  const tracksSso = Boolean(data.ssoOidc)
  const before = tracksAnyToggle || tracksSso ? await getAuthConfig('fresh') : null

  try {
    // Backstop the unified "keep ≥1 working sign-in method" invariant — a
    // direct API call must not be able to disable the workspace's last way
    // in (the client `isLastMethod` guard covers only the UI). A blocked
    // attempt falls through to the failure audit + re-throw below. The save
    // runs the guard on its early read and again under its row lock, where
    // the guard reads the identity providers and credentials afresh, so this
    // save and another write that takes a different method away cannot leave
    // none between them.
    let guardOauth: SignInMethodGuard | undefined
    if (data.oauth) {
      const { signInMethodGuard } = await import('@/lib/server/auth/sign-in-method-availability')
      guardOauth = await signInMethodGuard()
    }

    const result = await updateAuthConfig(data as Parameters<typeof updateAuthConfig>[0], {
      assertMerged:
        guardOauth &&
        ((merged, lockedTx) =>
          guardOauth((merged.oauth ?? {}) as Record<string, boolean | undefined>, lockedTx)),
    })

    if (tracksAnyToggle && before && data.oauth) {
      for (const { key, enabled, disabled } of AUDIT_TRACKED_OAUTH_KEYS) {
        if (!(key in data.oauth)) continue
        const next = data.oauth[key]
        const prior = (before.oauth as Record<string, boolean | undefined>)?.[key]
        if (typeof next !== 'boolean' || next === prior) continue
        await recordAuditEvent({
          event: next ? enabled : disabled,
          outcome: 'success',
          actor,
          headers,
          before: { [key]: prior ?? null },
          after: { [key]: next },
        })
      }
    }

    if (tracksSso && before && data.ssoOidc) {
      const priorSso = (before.ssoOidc ?? {}) as Record<string, unknown>
      const changedFields: string[] = []
      for (const key of Object.keys(data.ssoOidc)) {
        if (priorSso[key] !== (data.ssoOidc as Record<string, unknown>)[key]) {
          changedFields.push(key)
        }
      }
      if (changedFields.length > 0) {
        await recordAuditEvent({
          event: 'sso.config.changed',
          outcome: 'success',
          actor,
          headers,
          metadata: { fields: changedFields },
        })
      }
    }

    return result
  } catch (error) {
    // Symmetric failure audit so blocked attempts (tier gate,
    // managed-fields, secret-presence) show up in the log.
    if (tracksAnyToggle && data.oauth) {
      for (const { key, enabled, disabled } of AUDIT_TRACKED_OAUTH_KEYS) {
        if (!(key in data.oauth)) continue
        const next = data.oauth[key]
        if (typeof next !== 'boolean') continue
        await recordAuditEvent({
          event: next ? enabled : disabled,
          outcome: 'failure',
          actor,
          headers,
          metadata: {
            reason: errorMessageForDisplay(error, 'UNEXPECTED').slice(0, 200),
          },
        })
      }
    }
    if (tracksSso) {
      await recordAuditEvent({
        event: 'sso.config.changed',
        outcome: 'failure',
        actor,
        headers,
        metadata: {
          fields: Object.keys(data.ssoOidc ?? {}),
          reason: errorMessageForDisplay(error, 'UNEXPECTED').slice(0, 200),
        },
      })
    }
    throw error
  }
}
