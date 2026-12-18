/**
 * What the last test sign-in would produce under the current draft. Replays
 * the captured sources through the same binder production uses.
 *
 * The visible result is the short version: the person, their avatar when
 * one resolves, their email, and the role sign-in would give them. Provenance, raw claims and per-source snapshots are
 * for troubleshooting and live under "View test details". Diagnostic data is
 * admin-only and never logged.
 */

import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { TimeAgo } from '@/components/ui/time-ago'
import { Button } from '@/components/ui/button'
import { MENU_LABEL } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
import {
  captureIdentityCaption,
  isReplayableCapture,
  type SsoTestCapture,
} from '@/lib/shared/sso-test-capture'
import {
  effectiveEmailPath,
  effectiveIdPath,
  previewClaimMapping,
  type MappingPreviewPolicy,
} from '@/lib/shared/sso-mapping-preview'
import type { IdentityProviderClaimMapping } from '@/lib/shared/oidc-claim-mapping'
import type { AttributeDefinition } from '@/lib/shared/plan-claim-attribute-writes'
import type { ProfileOutcome } from '@/lib/shared/sso-profile-outcome'
import { TestSignInButton } from '../sso/test-sign-in-button'
import { AttributeWritesPreview } from './attribute-writes-preview'
import { PictureWithUrl } from './claim-picture'
import { PROFILE_FIELD_SPECS, SOURCE_LABELS } from './provider-shared'
import { describeSignInRole, effectiveDefaultRole, signInRoleOutcome } from './role-outcome'

const PROTOCOL_KEYS = new Set([
  'iss',
  'aud',
  'exp',
  'iat',
  'nbf',
  'jti',
  'nonce',
  'azp',
  'at_hash',
  'c_hash',
  'sid',
  'rh',
  'uti',
  'aio',
  'ver',
  'amr',
  'acr',
])

export function OutcomePreviewRail({
  capture,
  draft,
  definitions,
  providerPolicy,
  verifiedDomains = [],
  roles,
  roleUnsaved = false,
  adminTierRoleIds,
  dirty,
  onSaveAndTest,
  registrationId,
  canTest,
}: {
  capture: SsoTestCapture | null
  draft: IdentityProviderClaimMapping | null
  definitions: AttributeDefinition[]
  providerPolicy: MappingPreviewPolicy
  /** The provider's verified domains: the default role applies only there. */
  verifiedDomains?: string[]
  /** Roles a rule may name, so a matched custom role is named or shown missing. */
  roles?: Array<{ id: string; name: string }>
  /** The Role line answers for the Roles card's unsaved draft. */
  roleUnsaved?: boolean
  /** Custom roles whose permissions reach admin level. */
  adminTierRoleIds?: ReadonlySet<string>
  dirty: boolean
  onSaveAndTest?: () => void
  registrationId: string
  canTest: boolean
}) {
  const intl = useIntl()
  const preview = previewClaimMapping({
    draft,
    capture,
    definitions,
    providerPolicy,
    roles,
  })
  const cta = dirty
    ? intl.formatMessage({
        id: 'admin.settings.workspace.outcomePreviewRail.saveAndTest',
        defaultMessage: 'Save and test',
      })
    : capture
      ? intl.formatMessage({
          id: 'admin.settings.workspace.outcomePreviewRail.testAgain',
          defaultMessage: 'Test again',
        })
      : intl.formatMessage({
          id: 'admin.settings.workspace.outcomePreviewRail.testSignIn',
          defaultMessage: 'Test sign-in',
        })

  if (!preview.capture) {
    return (
      <aside className="flex flex-col gap-3 rounded-lg border border-border/40 bg-muted/20 px-4 py-4 text-sm">
        <h3 className={cn(MENU_LABEL, 'font-mono')}>
          <FormattedMessage
            id="admin.settings.workspace.outcomePreviewRail.preview"
            defaultMessage="Preview"
          />
        </h3>
        <p className="text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.outcomePreviewRail.runTest"
            defaultMessage="Run a test sign-in to inspect this IdP's claims and preview how they map."
          />
        </p>
        <TestCta
          cta={cta}
          registrationId={registrationId}
          canTest={canTest}
          dirty={dirty}
          onSaveAndTest={onSaveAndTest}
        />
      </aside>
    )
  }

  const roleRules = draft?.role?.rules ?? []
  // The same rules the card confirms: Admin, or a custom role at admin level.
  const hasAdminRule = roleRules.some((r) =>
    r.roleId ? (adminTierRoleIds?.has(r.roleId) ?? false) : r.role === 'admin'
  )
  const identity = preview.identity

  return (
    <aside className="flex min-w-0 flex-col gap-4 rounded-lg border border-border/40 bg-muted/20 px-4 py-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className={cn(MENU_LABEL, 'font-mono')}>
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.lastTestSignIn"
              defaultMessage="Last test sign-in"
            />
          </h3>
          <div className="mt-1.5 font-medium">{captureIdentityCaption(preview.capture)}</div>
          <div className="text-muted-foreground">
            <TimeAgo date={preview.capture.capturedAt} />
          </div>
        </div>
        <TestCta
          cta={cta}
          registrationId={registrationId}
          canTest={canTest}
          dirty={dirty}
          onSaveAndTest={onSaveAndTest}
        />
      </div>

      {dirty && (
        <p className="font-medium">
          <FormattedMessage
            id="admin.settings.workspace.outcomePreviewRail.previewOfUnsavedChanges"
            defaultMessage="Preview of unsaved changes"
          />
        </p>
      )}

      {preview.status === 'mapping_failed' && (
        <p className="text-warning">
          <FormattedMessage
            id="admin.settings.workspace.outcomePreviewRail.connectionTestDidNot"
            defaultMessage="Connection test did not pass."
          />
        </p>
      )}

      {preview.status === 'needs_retest' && preview.limitations[0] && (
        <p className="text-warning">{preview.limitations[0]}</p>
      )}

      {preview.stale && preview.status === 'ready' && (
        <p className="text-warning">
          <FormattedMessage
            id="admin.settings.workspace.outcomePreviewRail.configurationChangedSinceThis"
            defaultMessage="Configuration changed since this test. Test again to confirm it."
          />
        </p>
      )}

      {identity && (
        <dl className="grid grid-cols-[6.6em_1fr] gap-x-3 gap-y-1.5 border-t border-border/40 pt-3">
          <dt className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.name"
              defaultMessage="Name"
            />
          </dt>
          <dd className="min-w-0 break-words">
            {identity.name ??
              intl.formatMessage({
                id: 'admin.settings.workspace.outcomePreviewRail.notSupplied',
                defaultMessage: 'Not supplied',
              })}
            {identity.nameSynthesized && (
              <span className="text-muted-foreground">
                {' '}
                <FormattedMessage
                  id="admin.settings.workspace.outcomePreviewRail.generated"
                  defaultMessage="(generated)"
                />
              </span>
            )}
          </dd>
          {identity.image && (
            <>
              <dt className="text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.outcomePreviewRail.avatar"
                  defaultMessage="Avatar"
                />
              </dt>
              <dd className="min-w-0">
                <PictureWithUrl url={identity.image} className="size-6" iconClassName="size-3" />
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.email"
              defaultMessage="Email"
            />
          </dt>
          <dd className="min-w-0 break-all">
            <EmailValue identity={identity} draft={draft} />
          </dd>
          <dt className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.accountId"
              defaultMessage="Account ID"
            />
          </dt>
          <dd className="min-w-0 break-all font-mono text-xs">
            {identity.id ??
              intl.formatMessage(
                {
                  id: 'admin.settings.workspace.outcomePreviewRail.notSuppliedBy',
                  defaultMessage: 'Not supplied by {path}',
                },
                { path: effectiveIdPath(draft) }
              )}
          </dd>
        </dl>
      )}

      {preview.status !== 'needs_retest' && (
        <div className="border-t border-border/40 pt-3">
          <h3 className={cn(MENU_LABEL, 'mb-1.5 font-mono')}>
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.role"
              defaultMessage="Role"
            />
          </h3>
          {providerPolicy.autoCreateUsers === false ? (
            <p>
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.rolesAreNotApplied"
                defaultMessage="Roles are not applied because account creation is off."
              />
            </p>
          ) : (
            <p
              className={cn(
                'font-medium',
                preview.roleMatch?.roleMissing === true && 'text-warning'
              )}
            >
              {describeSignInRole(
                signInRoleOutcome({
                  ruleMatch: preview.roleMatch,
                  email: identity?.email,
                  verifiedDomains,
                  defaultRole: effectiveDefaultRole(providerPolicy.autoProvisionRole),
                }),
                { unsaved: roleUnsaved, intl }
              )}
            </p>
          )}
          {hasAdminRule && providerPolicy.autoCreateUsers !== false && (
            <p className="mt-1.5 text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.adminRule"
                defaultMessage="An admin rule grants admin access even outside this provider's verified domains. A test that matches another rule does not limit this admin rule."
              />
            </p>
          )}
        </div>
      )}

      {preview.status !== 'needs_retest' && (draft?.attributes?.map?.length ?? 0) > 0 && (
        <div className="border-t border-border/40 pt-3">
          <AttributeWritesPreview
            capture={preview.capture}
            registrationId={registrationId}
            detailsChangedAt={providerPolicy.detailsChangedAt}
            attributeRows={draft?.attributes?.map ?? []}
            overrideExisting={draft?.attributes?.overrideExisting === true}
            syncOnSignIn={draft?.attributes?.syncOnSignIn === true}
            canTest={canTest}
            claims={identity?.acceptedClaims}
            plan={preview.peoplePlan}
            hideCaptureChrome
          />
        </div>
      )}

      <TestDetails capture={preview.capture} identity={identity} />
    </aside>
  )
}

function EmailValue({
  identity,
  draft,
}: {
  identity: ProfileOutcome
  draft: IdentityProviderClaimMapping | null
}) {
  if (identity.kind === 'placeholder_required')
    return (
      <>
        <FormattedMessage
          id="admin.settings.workspace.outcomePreviewRail.aPlaceholderAddressWill"
          defaultMessage="A placeholder address will be used."
        />
      </>
    )
  if (identity.kind === 'missing_email') {
    return (
      <>
        <FormattedMessage
          id="admin.settings.workspace.outcomePreviewRail.notSuppliedBy"
          defaultMessage={'Not supplied by {path}'}
          values={{ path: effectiveEmailPath(draft) }}
        />
      </>
    )
  }
  return (
    <>
      {identity.email ?? (
        <FormattedMessage
          id="admin.settings.workspace.outcomePreviewRail.notSupplied"
          defaultMessage="Not supplied"
        />
      )}
    </>
  )
}

function TestCta({
  cta,
  registrationId,
  canTest,
  dirty,
  onSaveAndTest,
}: {
  cta: string
  registrationId: string
  canTest: boolean
  dirty: boolean
  onSaveAndTest?: () => void
}) {
  if (dirty) {
    return (
      <Button type="button" size="sm" onClick={onSaveAndTest} disabled={!canTest}>
        {cta}
      </Button>
    )
  }
  return (
    <TestSignInButton registrationId={registrationId} disabled={!canTest}>
      {cta}
    </TestSignInButton>
  )
}

/**
 * Troubleshooting detail for one capture: where each profile field came from,
 * the raw claims, and which sources the test could read. Collapsed because
 * this is for when something is wrong, not for reading every visit.
 */
export function TestDetails({
  capture,
  identity,
  className,
}: {
  capture: SsoTestCapture
  identity: ProfileOutcome | null
  className?: string
}) {
  const intl = useIntl()
  const [showProtocol, setShowProtocol] = useState(false)
  const claims = capture.claims
  const keys = Object.keys(claims).filter(
    (key) => showProtocol || !PROTOCOL_KEYS.has(key) || key === 'sub'
  )
  if (!keys.includes('sub') && Object.prototype.hasOwnProperty.call(claims, 'sub')) {
    keys.unshift('sub')
  }
  const sources = isReplayableCapture(capture) ? capture.replay.sources : []
  const provenance = identity
    ? (['id', 'email', 'name', 'image'] as const).flatMap((field) => {
        const from = identity.provenance[field]
        return from ? [{ field, path: from.path, source: from.source }] : []
      })
    : []

  return (
    <details className={cn('border-t border-border/40 pt-3 text-sm', className)}>
      <summary className="cursor-pointer font-medium">
        <FormattedMessage
          id="admin.settings.workspace.outcomePreviewRail.viewTestDetails"
          defaultMessage="View test details"
        />
      </summary>
      <div className="mt-3 space-y-4">
        {provenance.length > 0 && (
          <div>
            <h4 className={cn(MENU_LABEL, 'mb-1.5 font-mono')}>
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.whereEachFieldCame"
                defaultMessage="Where each field came from"
              />
            </h4>
            <dl className="grid grid-cols-[6.6em_1fr] gap-x-3 gap-y-1">
              {provenance.map((p) => (
                <div key={p.field} className="contents">
                  <dt className="text-muted-foreground">
                    {intl.formatMessage(PROFILE_FIELD_SPECS[p.field].label)}
                  </dt>
                  <dd className="min-w-0 break-all">
                    <span className="font-mono text-xs">{p.path}</span>
                    <span className="text-muted-foreground">
                      {' '}
                      <FormattedMessage
                        id="admin.settings.workspace.outcomePreviewRail.fromSource"
                        defaultMessage={'from {source}'}
                        values={{ source: intl.formatMessage(SOURCE_LABELS[p.source]) }}
                      />
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            {identity?.warnings.includes('subject_mismatch') && (
              <p className="mt-1.5 text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.workspace.outcomePreviewRail.aSourceWhoseSubject"
                  defaultMessage="A source whose subject did not match was kept for diagnostics and excluded from the sign-in outcome."
                />
              </p>
            )}
          </div>
        )}

        {sources.length > 0 && (
          <div>
            <h4 className={cn(MENU_LABEL, 'mb-1.5 font-mono')}>
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.sources"
                defaultMessage="Sources"
              />
            </h4>
            <ul className="space-y-0.5">
              {sources.map((snapshot) => (
                <li key={snapshot.source}>
                  <span className="font-medium">
                    {intl.formatMessage(SOURCE_LABELS[snapshot.source])}
                  </span>
                  <span className="text-muted-foreground">
                    {snapshot.unavailable
                      ? intl.formatMessage(
                          {
                            id: 'admin.settings.workspace.outcomePreviewRail.unavailable',
                            defaultMessage: ': unavailable ({reason})',
                          },
                          { reason: snapshot.unavailable }
                        )
                      : intl.formatMessage(
                          {
                            id: 'admin.settings.workspace.outcomePreviewRail.claimCount',
                            defaultMessage: ': {count, plural, one {# claim} other {# claims}}',
                          },
                          { count: Object.keys(snapshot.claims ?? {}).length }
                        )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className={cn(MENU_LABEL, 'font-mono')}>
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.claims"
                defaultMessage="Claims"
              />
            </h4>
            <label className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={showProtocol}
                onChange={(e) => setShowProtocol(e.target.checked)}
              />
              <FormattedMessage
                id="admin.settings.workspace.outcomePreviewRail.showProtocolClaims"
                defaultMessage="Show protocol claims"
              />
            </label>
          </div>
          <p className="mt-1 text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.outcomePreviewRail.personalDataShareOnly"
              defaultMessage="Personal data. Share only with people who should have access."
            />
          </p>
          <dl className="mt-2 space-y-1.5 font-mono text-[11px]">
            {keys.map((key) => (
              <div key={key} className="min-w-0">
                <dt className="break-all text-muted-foreground">{key}</dt>
                <dd className="min-w-0 break-all">
                  {escapeClaimValue(claims[key]) ??
                    intl.formatMessage({
                      id: 'admin.settings.workspace.outcomePreviewRail.notSupplied',
                      defaultMessage: 'Not supplied',
                    })}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </details>
  )
}

/** A claim's value as text, or null when there is none to show. */
function escapeClaimValue(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return null
  }
}
