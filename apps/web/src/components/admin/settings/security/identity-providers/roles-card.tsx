/**
 * Roles: the role each person gets when they sign in with this provider,
 * written the way sign-in decides it. Rules are checked from the top and the
 * first match wins, whatever the person's email domain. Otherwise someone with
 * an email at one of the provider's verified domains gets the default role,
 * and everyone else stays a portal user.
 *
 * Like Profile, the card is always open and edits a local draft. Cancel and
 * Save changes appear only while the draft differs from what is stored. One
 * Save writes the rules (claim mapping operations) and the default role (a
 * provider patch). New or changed admin rules still ask first, and "Every
 * sign-in" is refused when it would take admin access away from the admins
 * who sign in with this provider.
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRightIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/solid'
import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/outline'
import type { Role } from '@/lib/shared/roles'
import { cn } from '@/lib/shared/utils'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Autocomplete } from '@/components/ui/autocomplete'
import { Button } from '@/components/ui/button'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { settingsQueries } from '@/lib/client/queries/settings'
import type { IdentityProvider } from '@/lib/server/domains/settings/identity-providers.service'
import {
  adminTierRoleIds,
  canManageSso,
  diffClaimMappingOperations,
  mappingSaveRisks,
  roleRuleRoleIds,
} from '@/lib/shared/sso-claim-mapping-edit'
import { previewRoleRuleMatches } from '@/lib/shared/sso-mapping-preview'
import { captureIdentityCaption, type SsoTestCapture } from '@/lib/shared/sso-test-capture'
import { ClaimPathInput } from './claim-path-input'
import { mergeClaimMapping, normalizeRoleMapping, type RoleMapping } from './provider-shared'
import {
  ROLE_PRESET_LABELS,
  effectiveDefaultRole,
  MISSING_ROLE_NOTE,
  grantableRoles,
  signInRoleOutcome,
  verifiedDomainNames,
  type RoleRuleDraft,
} from './role-outcome'
import { useProviderCapture } from './use-connection-test'
import { useProviderSave } from './use-provider-save'
import { usePublishRolesDraft } from './roles-draft-context'
import { useProviderAdmins, type ProviderAdmin } from './use-provider-admins'

/** Focus borders added here stay neutral; the shared ring is not. */
const NEUTRAL_FOCUS = 'focus-visible:border-muted-foreground focus-visible:ring-muted-foreground/30'
/** The same for buttons and select triggers, whose shared focus styles differ. */
const NEUTRAL_BUTTON_FOCUS = 'focus-visible:ring-muted-foreground/40'
const NEUTRAL_SELECT_FOCUS = 'focus:border-muted-foreground'
const NEUTRAL_LINK_FOCUS =
  'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-muted-foreground'
const PRESETS: Role[] = ['admin', 'member', 'user']
const CUSTOM_PREFIX = 'custom:'

export function RolesCard({ provider }: { provider: IdentityProvider }) {
  const intl = useIntl()
  const label =
    provider.label.trim() ||
    intl.formatMessage({
      id: 'admin.settings.workspace.rolesCard.yourProvider',
      defaultMessage: 'your provider',
    })
  return (
    <div id="roles" className="scroll-mt-6">
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.workspace.rolesCard.roles',
          defaultMessage: 'Roles',
        })}
        description={intl.formatMessage(
          {
            id: 'admin.settings.workspace.rolesCard.description',
            defaultMessage:
              'The role each person gets when they sign in with {provider}. Checked from the top; the first match wins.',
          },
          { provider: label }
        )}
        contentClassName="space-y-5"
      >
        <RolesEditor provider={provider} label={label} />
      </SettingsCard>
    </div>
  )
}

type StoredMapping = IdentityProvider['claimMapping']
type Mode = 'first' | 'every'

interface RolesDraft {
  claimPath: string
  rules: RoleRuleDraft[]
  mode: Mode
  defaultRole: Role
}

interface Baseline {
  mapping: StoredMapping
  autoProvisionRole: Role | null
}

function draftFrom(baseline: Baseline): RolesDraft {
  const role = baseline.mapping?.role
  return {
    claimPath: role?.claimPath ?? 'groups',
    rules: (role?.rules ?? []).map((rule) => ({ ...rule })),
    mode: role?.syncOnEverySignIn === true ? 'every' : 'first',
    defaultRole: effectiveDefaultRole(baseline.autoProvisionRole),
  }
}

/** The role section Save would write. Nothing configured is absent. */
function roleSection(draft: RolesDraft): RoleMapping | undefined {
  const rules = draft.rules.map((rule) => ({
    whenContains: rule.whenContains.trim(),
    role: rule.role,
    ...(rule.roleId ? { roleId: rule.roleId } : {}),
  }))
  return normalizeRoleMapping({
    claimPath: draft.claimPath.trim(),
    rules,
    ...(draft.mode === 'every' ? { syncOnEverySignIn: true } : {}),
  })
}

/** Rules that hand out admin-level access: the Admin preset, or a custom
 *  role whose permissions reach it. */
function adminRulesOf(role: RoleMapping | undefined | null, tierIds: ReadonlySet<string>) {
  return (role?.rules ?? [])
    .filter((r) => (r.roleId ? tierIds.has(r.roleId) : r.role === 'admin'))
    .map((r) => [r.whenContains, r.roleId ?? r.role])
}

/** Roles that hold SSO management (auth.manage); a rule giving one keeps it. */
function ssoManagerRoleIds(
  roles: ReadonlyArray<{ id: string; permissionKeys: readonly string[] }>
): Set<string> {
  return new Set(roles.filter((r) => canManageSso(r.permissionKeys)).map((r) => r.id))
}

function RolesEditor({ provider, label }: { provider: IdentityProvider; label: string }) {
  const intl = useIntl()
  const { saving, save, saveClaimMapping } = useProviderSave(provider)
  const capture = useProviderCapture(provider)
  const { data: rolesData } = useQuery(settingsQueries.roles())
  const customRoles = (rolesData?.roles ?? []).filter((r) => !r.isSystem)
  // Roles a rule may name; undefined until the list loads, so nothing reads
  // as missing before it does.
  const liveRoles = rolesData ? grantableRoles(rolesData.roles) : undefined
  const roleMissing = (rule: RoleRuleDraft) =>
    Boolean(rule.roleId && liveRoles && !liveRoles.some((r) => r.id === rule.roleId))
  const tierIds = adminTierRoleIds(rolesData?.roles ?? [])
  const [confirmOpen, setConfirmOpen] = useState(false)
  // A refused save, shown on the rules it names until the next edit.
  const [ruleError, setRuleError] = useState<{ roleIds: string[]; message: string } | null>(null)
  // The server's own lockout refusal, shown by the choice it refused.
  const [syncRefused, setSyncRefused] = useState<string | null>(null)

  const stored: Baseline = {
    mapping: provider.claimMapping,
    autoProvisionRole: provider.autoProvisionRole,
  }
  // `baseline` is the stored row the draft is based on: what it is compared
  // with, what Cancel returns to, and what Save expects to replace.
  const [baseline, setBaseline] = useState<Baseline>(stored)
  const [seen, setSeen] = useState<Baseline>(stored)
  const [draft, setDraft] = useState<RolesDraft>(() => draftFrom(stored))
  // Something this draft edits was changed elsewhere since it was based.
  const [conflict, setConflict] = useState(false)

  const roleChangedFrom = (base: Baseline, d: RolesDraft) =>
    JSON.stringify(roleSection(d)) !== JSON.stringify(roleSection(draftFrom(base)))
  const defaultChangedFrom = (base: Baseline, d: RolesDraft) =>
    d.defaultRole !== effectiveDefaultRole(base.autoProvisionRole)

  // The stored row changed: a save here, a save on another card, or another
  // admin. What the draft has not edited follows it. An edited part that also
  // changed underneath, to something else, is a conflict: the draft stays
  // based on the old row, and Save waits until the admin reviews it.
  if (seen.mapping !== stored.mapping || seen.autoProvisionRole !== stored.autoProvisionRole) {
    setSeen(stored)
    const base = draftFrom(baseline)
    const fresh = draftFrom(stored)
    const roleKey = (d: RolesDraft) => JSON.stringify(roleSection(d))
    const roleEdited = roleChangedFrom(baseline, draft)
    const defaultEdited = defaultChangedFrom(baseline, draft)
    const clash =
      (roleEdited && roleKey(fresh) !== roleKey(base) && roleKey(fresh) !== roleKey(draft)) ||
      (defaultEdited &&
        fresh.defaultRole !== base.defaultRole &&
        fresh.defaultRole !== draft.defaultRole)
    setDraft({
      ...(roleEdited
        ? { claimPath: draft.claimPath, rules: draft.rules, mode: draft.mode }
        : { claimPath: fresh.claimPath, rules: fresh.rules, mode: fresh.mode }),
      defaultRole: defaultEdited ? draft.defaultRole : fresh.defaultRole,
    })
    setConflict(clash)
    if (!clash) setBaseline(stored)
  }

  const roleChanged = roleChangedFrom(baseline, draft)
  const defaultChanged = defaultChangedFrom(baseline, draft)
  const dirty = roleChanged || defaultChanged
  usePublishRolesDraft(dirty ? { role: roleSection(draft), defaultRole: draft.defaultRole } : null)
  const proposed = mergeClaimMapping(baseline.mapping, { role: roleSection(draft) })
  const operations = roleChanged ? diffClaimMappingOperations(baseline.mapping, proposed) : []
  const risks = mappingSaveRisks(baseline.mapping, proposed, { adminTierRoleIds: tierIds })
  // Admin rules that already existed and did not change are acknowledged
  // silently; only new or altered ones get a confirmation.
  const adminRulesChanged =
    roleChanged &&
    risks.hasAdminRules &&
    JSON.stringify(adminRulesOf(baseline.mapping?.role, tierIds)) !==
      JSON.stringify(adminRulesOf(proposed?.role, tierIds))

  const domains = verifiedDomainNames(provider.domains)
  // A stored rule naming a missing role may stay as it is (it changes
  // nothing); one the admin adds or edits must name a role that exists.
  const editedRoleIds = roleRuleRoleIds(proposed, { newSince: baseline.mapping })
  const editedMissing = draft.rules.some((r) => roleMissing(r) && editedRoleIds.includes(r.roleId!))
  const filled =
    draft.rules.every((r) => r.whenContains.trim() !== '') &&
    (draft.rules.length === 0 || draft.claimPath.trim() !== '')
  const valid = filled && !editedMissing

  // The last test sign-in, replayed once under this draft: which raw rules its
  // person matches, the first one sign-in would apply, and the values sent.
  const proposedKey = JSON.stringify(proposed)
  const ruleMatches = useMemo(
    () => previewRoleRuleMatches(JSON.parse(proposedKey) as typeof proposed, capture),
    [proposedKey, capture]
  )
  const matches = ruleMatches?.ruleMatches ?? []
  const firstMatch = ruleMatches?.firstMatchIndex ?? -1
  const testPerson = capture ? personName(capture) : null
  const seenValues = ruleMatches?.valuesAtPath ?? []
  const firstRule = firstMatch >= 0 ? draft.rules[firstMatch] : undefined
  const testMatch = !ruleMatches
    ? undefined
    : firstRule
      ? {
          role: firstRule.role,
          ...(firstRule.roleId ? { roleId: firstRule.roleId } : {}),
          ...(roleMissing(firstRule) ? { roleMissing: true as const } : {}),
          ruleIndex: firstMatch,
        }
      : null

  const ssoManagerRoles = ssoManagerRoleIds(rolesData?.roles ?? [])
  const guardActive = provider.autoCreateUsers && draft.mode === 'every'
  const admins = useProviderAdmins(provider.id, guardActive)
  const guard = adminGuard({
    active: guardActive,
    loading: admins.isPending,
    failed: admins.isError,
    admins: admins.data,
    draft,
    domains,
    keepsIds: ssoManagerRoles,
    testEmail: capture?.identity?.email ?? null,
    testMatch,
  })
  const lockout = guard.kind === 'caller' || guard.kind === 'block' || guard.kind === 'error'
  // Off the verified domains, only a rule can change someone's role. Who matches
  // a rule without SSO management is unknown here, so they get a quiet warning.
  // The general warning already covers them when a rule can keep access.
  const offDomainAtRisk =
    guard.kind === 'none' || guard.kind === 'block' || guard.kind === 'caller'
      ? draft.rules.some(
          (r) =>
            r.whenContains.trim() !== '' &&
            !(r.roleId ? ssoManagerRoles.has(r.roleId) : r.role === 'admin')
        )
        ? (admins.data ?? []).filter((p) => p.canManageSso && !p.atVerifiedDomain).length
        : 0
      : 0
  // Save waits for the role list (so an admin-level custom role is always
  // confirmed) and, under "Every sign-in", for the admin check.
  const waiting = !rolesData
    ? intl.formatMessage({
        id: 'admin.settings.workspace.rolesCard.loadingRoles',
        defaultMessage: 'Loading roles…',
      })
    : guard.kind === 'loading'
      ? intl.formatMessage({
          id: 'admin.settings.workspace.rolesCard.checkingAdmins',
          defaultMessage: 'Checking admins…',
        })
      : null

  const update = (patch: Partial<RolesDraft>) => {
    setRuleError(null)
    setSyncRefused(null)
    setDraft((prev) => ({ ...prev, ...patch }))
  }
  const updateRule = (index: number, patch: Partial<RoleRuleDraft>) => {
    setRuleError(null)
    setSyncRefused(null)
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((rule, i) => {
        if (i !== index) return rule
        const next = { ...rule, ...patch }
        if (!next.roleId) delete next.roleId
        return next
      }),
    }))
  }
  const moveRule = (index: number, dir: -1 | 1) =>
    setDraft((prev) => {
      const target = index + dir
      if (target < 0 || target >= prev.rules.length) return prev
      const rules = [...prev.rules]
      const [item] = rules.splice(index, 1)
      rules.splice(target, 0, item!)
      return { ...prev, rules }
    })

  const persist = async () => {
    const both = roleChanged && defaultChanged
    if (roleChanged) {
      const saved = await saveClaimMapping(
        {
          expectedClaimMapping: baseline.mapping,
          operations,
          acknowledgeAdminRules: risks.hasAdminRules,
        },
        both
          ? null
          : intl.formatMessage({
              id: 'admin.settings.workspace.rolesCard.rolesSaved',
              defaultMessage: 'Roles saved.',
            }),
        (err) => {
          if (isSyncLockout(err)) {
            setSyncRefused(syncLockoutMessage(intl, label))
            return true
          }
          const refusal = grantRefusal(intl, err)
          // The server names no rule, but it only checks rules this save adds
          // or changes, so the refusal belongs on those.
          const roleIds = roleRuleRoleIds(proposed, { newSince: baseline.mapping })
          if (!refusal || roleIds.length === 0) return false
          setRuleError({ roleIds, message: refusal })
          return true
        }
      )
      if (!saved) return
    }
    if (defaultChanged) {
      const ok = await save(
        { autoProvisionRole: draft.defaultRole },
        intl.formatMessage({
          id: 'admin.settings.workspace.rolesCard.rolesSaved',
          defaultMessage: 'Roles saved.',
        }),
        (err) => {
          if (!isSyncLockout(err)) return false
          setSyncRefused(syncLockoutMessage(intl, label))
          return true
        }
      )
      if (!ok) {
        if (roleChanged) setBaseline((prev) => ({ ...prev, mapping: proposed }))
        return
      }
    }
    // The server now holds this draft. Re-seed from it so it reads as saved.
    setBaseline({
      mapping: roleChanged ? proposed : baseline.mapping,
      autoProvisionRole: defaultChanged ? draft.defaultRole : baseline.autoProvisionRole,
    })
  }

  const requestSave = () => {
    if (!dirty || lockout || conflict || !valid || waiting) return
    if (adminRulesChanged) {
      setConfirmOpen(true)
      return
    }
    void persist()
  }

  return (
    <div className="space-y-5">
      {!provider.autoCreateUsers && (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.creationOff"
            defaultMessage="Account creation is off in Sign-in & access, so these roles are not applied."
          />
        </p>
      )}

      <div className="space-y-2.5">
        {draft.rules.length > 0 && (
          // Every rule reads the same claim, so it is chosen once, above them.
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              <FormattedMessage
                id="admin.settings.workspace.rolesCard.claim"
                defaultMessage="Claim"
              />
            </span>
            <div className="w-56">
              <ClaimPathInput
                value={draft.claimPath}
                onChange={(claimPath) => update({ claimPath })}
                registrationId={provider.registrationId}
                canTest
                placeholder={intl.formatMessage({
                  id: 'admin.settings.workspace.rolesCard.groups',
                  defaultMessage: 'groups',
                })}
                ariaLabel={intl.formatMessage({
                  id: 'admin.settings.workspace.rolesCard.claimToCheck',
                  defaultMessage: 'Claim to check',
                })}
                disabled={saving}
                capture={capture}
                suggestionsFor="role"
                className={NEUTRAL_BUTTON_FOCUS}
              />
            </div>
          </div>
        )}
        {draft.rules.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.noRulesYetEveryone"
              defaultMessage="No rules yet. Everyone gets the roles below. Add a rule to give a role based on a claim such as groups."
            />
          </p>
        ) : (
          <ol
            aria-label={intl.formatMessage({
              id: 'admin.settings.workspace.rolesCard.roleRules',
              defaultMessage: 'Role rules',
            })}
            className="space-y-2.5"
          >
            {draft.rules.map((rule, index) => (
              <li
                key={index}
                className={cn(
                  'rounded-lg border px-3 py-2.5',
                  index === firstMatch ? 'border-success/30 bg-success/5' : 'border-border/60'
                )}
              >
                <div
                  data-testid="rule-sentence"
                  className="flex flex-wrap items-center gap-2 text-sm sm:flex-nowrap"
                >
                  <span className="w-4 shrink-0 text-center text-xs text-muted-foreground">
                    {index + 1}
                  </span>
                  <span className="text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.workspace.rolesCard.if"
                      defaultMessage="If"
                    />
                  </span>
                  <code
                    title={draft.claimPath.trim()}
                    className="max-w-32 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs"
                  >
                    {draft.claimPath.trim() ||
                      intl.formatMessage({
                        id: 'admin.settings.workspace.rolesCard.claimPlaceholder',
                        defaultMessage: 'claim',
                      })}
                  </code>
                  <span className="text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.workspace.rolesCard.contains"
                      defaultMessage="contains"
                    />
                  </span>
                  <Autocomplete
                    value={rule.whenContains}
                    onValueChange={(whenContains) => updateRule(index, { whenContains })}
                    suggestions={seenValues.map((value) => ({ value }))}
                    ariaLabel={intl.formatMessage(
                      {
                        id: 'admin.settings.workspace.rolesCard.valueForRule',
                        defaultMessage: 'Value for rule {rule}',
                      },
                      { rule: index + 1 }
                    )}
                    placeholder={intl.formatMessage({
                      id: 'admin.settings.workspace.rolesCard.value',
                      defaultMessage: 'value',
                    })}
                    emptyHint={intl.formatMessage({
                      id: 'admin.settings.workspace.rolesCard.noValuesSeenYet',
                      defaultMessage: 'No values seen yet. Type the value to match.',
                    })}
                    disabled={saving}
                    size="sm"
                    className={cn('w-40 shrink-0', NEUTRAL_BUTTON_FOCUS)}
                  />
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100"
                  />
                  <RuleRoleSelect
                    rule={rule}
                    index={index}
                    customRoles={customRoles}
                    namedRole={
                      rule.roleId
                        ? (liveRoles?.find((r) => r.id === rule.roleId)?.name ??
                          (roleMissing(rule)
                            ? intl.formatMessage({
                                id: 'admin.settings.workspace.rolesCard.missingRole',
                                defaultMessage: 'Missing role',
                              })
                            : intl.formatMessage({
                                id: 'admin.settings.workspace.rolesCard.customRole',
                                defaultMessage: 'Custom role',
                              })))
                        : undefined
                    }
                    disabled={saving}
                    onChange={(patch) => updateRule(index, patch)}
                  />
                  <div className="ms-auto flex shrink-0 items-center">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-8 px-2', NEUTRAL_BUTTON_FOCUS)}
                      aria-label={intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.rolesCard.moveRuleUp',
                          defaultMessage: 'Move rule {rule} up',
                        },
                        { rule: index + 1 }
                      )}
                      onClick={() => moveRule(index, -1)}
                      disabled={saving || index === 0}
                    >
                      <ChevronUpIcon className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-8 px-2', NEUTRAL_BUTTON_FOCUS)}
                      aria-label={intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.rolesCard.moveRuleDown',
                          defaultMessage: 'Move rule {rule} down',
                        },
                        { rule: index + 1 }
                      )}
                      onClick={() => moveRule(index, 1)}
                      disabled={saving || index === draft.rules.length - 1}
                    >
                      <ChevronDownIcon className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn('h-8 px-2', NEUTRAL_BUTTON_FOCUS)}
                      aria-label={intl.formatMessage(
                        {
                          id: 'admin.settings.workspace.rolesCard.removeRule',
                          defaultMessage: 'Remove rule {rule}',
                        },
                        { rule: index + 1 }
                      )}
                      onClick={() => update({ rules: draft.rules.filter((_, i) => i !== index) })}
                      disabled={saving}
                    >
                      <TrashIcon className="size-3.5" />
                    </Button>
                  </div>
                </div>
                {roleMissing(rule) && (
                  <p className="mt-1.5 ps-6 text-xs text-warning">
                    {intl.formatMessage(MISSING_ROLE_NOTE)}
                  </p>
                )}
                {rule.roleId && ruleError?.roleIds.includes(rule.roleId) && (
                  <p role="alert" className="mt-1.5 ps-6 text-xs text-destructive">
                    {ruleError.message}
                  </p>
                )}
                {matches[index] && testPerson && (
                  <p
                    className={cn(
                      'mt-1.5 ps-6 text-xs',
                      index === firstMatch ? 'text-success' : 'text-muted-foreground'
                    )}
                  >
                    <FormattedMessage
                      id="admin.settings.workspace.rolesCard.matchesTest"
                      defaultMessage={'Matches {person} in the last test sign-in'}
                      values={{ person: testPerson }}
                    />
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn('gap-1.5', NEUTRAL_BUTTON_FOCUS)}
          onClick={() => update({ rules: [...draft.rules, { whenContains: '', role: 'member' }] })}
          disabled={saving}
        >
          <PlusIcon className="h-3.5 w-3.5" />
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.addRule"
            defaultMessage="Add rule"
          />
        </Button>

        {seenValues.length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.valuesSeen"
              defaultMessage="Values seen in the last test sign-in:"
            />
            {seenValues.map((value) => (
              <span
                key={value}
                className="rounded-full bg-muted px-2 py-0.5 font-mono text-foreground"
              >
                {value}
              </span>
            ))}
          </p>
        )}
      </div>

      <OtherwiseBlock
        domains={domains}
        defaultRole={draft.defaultRole}
        disabled={saving}
        onDefaultRoleChange={(defaultRole) => update({ defaultRole })}
      />

      <WhenApplied
        label={label}
        mode={draft.mode}
        disabled={saving}
        onChange={(mode) => update({ mode })}
      />

      {guard.kind === 'error' && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              <FormattedMessage
                id="admin.settings.workspace.rolesCard.checkFailed"
                defaultMessage={"Couldn't check which admins sign in with {provider}. Try again."}
                values={{ provider: label }}
              />
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={NEUTRAL_BUTTON_FOCUS}
              onClick={() => void admins.refetch()}
            >
              <FormattedMessage
                id="admin.settings.workspace.rolesCard.retry"
                defaultMessage="Retry"
              />
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {syncRefused && (
        <Alert variant="destructive">
          <AlertDescription>{syncRefused}</AlertDescription>
        </Alert>
      )}
      {guard.kind === 'caller' && (
        <Alert variant="destructive">
          <AlertTitle>
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.thisWouldRemoveAdmin"
              defaultMessage="This would remove admin access from you."
            />
          </AlertTitle>
          <AlertDescription>
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.callerLoses"
              defaultMessage={
                'You sign in with {provider} and no rule gives you Admin. Add a rule that matches you, or keep “First sign-in only”.'
              }
              values={{ provider: label }}
            />
          </AlertDescription>
        </Alert>
      )}
      {guard.kind === 'block' && (
        <Alert variant="destructive">
          <AlertTitle>{blockTitle(intl, guard.people)}</AlertTitle>
          <AlertDescription>
            <p>
              <FormattedMessage
                id="admin.settings.workspace.rolesCard.theyLose"
                defaultMessage={
                  'They sign in with {provider} and no rule gives Admin. Add a rule that gives Admin, or keep “First sign-in only”.'
                }
                values={{ provider: label }}
              />
            </p>
            <ul
              aria-label={intl.formatMessage({
                id: 'admin.settings.workspace.rolesCard.adminsWhoWouldLose',
                defaultMessage: 'Admins who would lose access',
              })}
              className="list-disc ps-4"
            >
              {guard.people.map((p) => (
                <li key={p.principalId}>{personLabel(intl, p)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {offDomainAtRisk > 0 && (
        <Alert role="status" className="text-warning">
          <AlertDescription className="text-warning">
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.offDomain"
              defaultMessage={
                '{count, plural, one {# admin outside your verified domains signs in} other {# admins outside your verified domains sign in}} with {provider}. If one matches a rule that does not give Admin, they lose admin access at their next sign-in.'
              }
              values={{ count: offDomainAtRisk, provider: label }}
            />
          </AlertDescription>
        </Alert>
      )}
      {guard.kind === 'warn' && (
        <Alert role="status" className="text-warning">
          <AlertDescription className="text-warning">
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.warnAdmins"
              defaultMessage={
                '{count, plural, one {# admin signs in} other {# admins sign in}} with {provider}. Make sure each one matches a rule that gives Admin, or they lose admin access at their next sign-in.'
              }
              values={{ count: guard.count, provider: label }}
            />
          </AlertDescription>
        </Alert>
      )}

      {conflict && (
        <p role="status" className="text-sm font-medium text-warning">
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.conflict"
            defaultMessage="This provider's roles changed elsewhere. Review before saving, or Cancel to take the saved roles."
          />
        </p>
      )}

      {dirty && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 pt-5">
          {waiting && valid && <p className="me-auto text-sm text-muted-foreground">{waiting}</p>}
          {!valid && (
            <p className="me-auto text-sm text-muted-foreground">
              {filled
                ? intl.formatMessage({
                    id: 'admin.settings.workspace.rolesCard.pickExisting',
                    defaultMessage: 'Pick a role that exists for the rules you changed.',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.workspace.rolesCard.ruleNeedsClaim',
                    defaultMessage: 'Each rule needs a claim and a value.',
                  })}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={NEUTRAL_BUTTON_FOCUS}
            onClick={() => {
              setBaseline(stored)
              setDraft(draftFrom(stored))
              setConflict(false)
            }}
            disabled={saving}
          >
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.cancel"
              defaultMessage="Cancel"
            />
          </Button>
          <Button
            type="button"
            size="sm"
            className={NEUTRAL_BUTTON_FOCUS}
            onClick={requestSave}
            disabled={saving || lockout || conflict || !valid || waiting !== null}
          >
            {saving
              ? intl.formatMessage({
                  id: 'admin.settings.workspace.rolesCard.saving',
                  defaultMessage: 'Saving…',
                })
              : intl.formatMessage({
                  id: 'admin.settings.workspace.rolesCard.saveChanges',
                  defaultMessage: 'Save changes',
                })}
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={intl.formatMessage({
          id: 'admin.settings.workspace.rolesCard.confirmTheseChanges',
          defaultMessage: 'Confirm these changes',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.workspace.rolesCard.saveChanges',
          defaultMessage: 'Save changes',
        })}
        description={
          <p className="text-sm">
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.confirmAdminRules"
              defaultMessage={
                "{count, plural, one {A rule grants admin access.} other {# rules grant admin access.}} Matching users become admins even when their email is outside this provider's verified domains."
              }
              values={{ count: risks.adminRules.length }}
            />
          </p>
        }
        onConfirm={() => {
          setConfirmOpen(false)
          void persist()
        }}
      />
    </div>
  )
}

/** Whether the server refused "Every sign-in" because it would lock admins out. */
function isSyncLockout(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'SYNC_LOCKOUT' || (err instanceof Error && /SYNC_LOCKOUT/.test(err.message))
}

function syncLockoutMessage(intl: IntlShape, label: string): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.rolesCard.syncLockout',
      defaultMessage:
        'Saving this would remove admin access from people who sign in with {provider}. Add a rule that gives Admin, or keep “First sign-in only”.',
    },
    { provider: label }
  )
}

/** The plain-English reason a save that grants a role was refused, or null. */
function grantRefusal(intl: IntlShape, err: unknown): string | null {
  const code =
    typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : ''
  const message = err instanceof Error ? err.message : ''
  if (
    code === 'ROLE_RULE_UNKNOWN_ROLE' ||
    /ROLE_RULE_UNKNOWN_ROLE|no longer exists/.test(message)
  ) {
    return intl.formatMessage({
      id: 'admin.settings.workspace.rolesCard.roleGone',
      defaultMessage: 'This role no longer exists. Pick another role.',
    })
  }
  if (
    code === 'GRANT_CEILING' ||
    /GRANT_CEILING|permissions you don.t hold|Assigner permission/.test(message)
  ) {
    return intl.formatMessage({
      id: 'admin.settings.workspace.rolesCard.grantCeiling',
      defaultMessage: "You can't give this role: it has permissions you don't hold.",
    })
  }
  return null
}

function personName(capture: SsoTestCapture): string {
  return capture.identity?.name?.trim() || captureIdentityCaption(capture)
}

type AdminGuard =
  | { kind: 'none' }
  | { kind: 'loading' }
  /** The admin list could not be read, so nothing vouches for the change. */
  | { kind: 'error' }
  /** The caller's own last test sign-in shows they would lose SSO management. */
  | { kind: 'caller' }
  /** People sign-in would demote: at a verified domain, with no rule that can keep them. */
  | { kind: 'block'; people: ProviderAdmin[] }
  /** Some rule can keep them; whether each one matches it is unknown here. */
  | { kind: 'warn'; count: number }

/**
 * Whether saving "Every sign-in" would take SSO management away from the
 * people who sign in with this provider and hold it now, mirroring sign-in:
 * without a matching rule, only someone at a verified domain gets the default
 * role; anyone else is left alone. Their claims are unknown here, so a draft
 * with no rule able to keep them (and a default that is not Admin) blocks for
 * those at a verified domain, and one with such a rule only warns. When the
 * last test sign-in was the caller's own, their claims decide it exactly.
 */
function adminGuard({
  active,
  loading,
  failed,
  admins,
  draft,
  domains,
  keepsIds,
  testEmail,
  testMatch,
}: {
  active: boolean
  loading: boolean
  failed: boolean
  admins: ProviderAdmin[] | undefined
  draft: RolesDraft
  domains: string[]
  /** Custom roles that hold SSO management: a rule giving one keeps it. */
  keepsIds: ReadonlySet<string>
  /** The test person's email, and the raw rule they match first (undefined: no test). */
  testEmail: string | null
  testMatch:
    { role: Role; roleId?: string; roleMissing?: true; ruleIndex: number } | null | undefined
}): AdminGuard {
  if (!active) return { kind: 'none' }
  if (failed) return { kind: 'error' }
  if (loading) return { kind: 'loading' }
  const people = (admins ?? []).filter((p) => p.canManageSso)
  const keeps = (role: Role, roleId?: string) => (roleId ? keepsIds.has(roleId) : role === 'admin')
  const caller = people.find((p) => p.isCaller)
  if (
    caller?.email &&
    testMatch !== undefined &&
    testEmail?.toLowerCase() === caller.email.toLowerCase()
  ) {
    const outcome = signInRoleOutcome({
      ruleMatch: testMatch,
      email: caller.email,
      verifiedDomains: domains,
      defaultRole: draft.defaultRole,
    })
    const loses =
      outcome.source === 'rule'
        ? !keeps(outcome.role, outcome.roleId)
        : outcome.source === 'domain' && outcome.role !== 'admin'
    if (loses) return { kind: 'caller' }
  }
  if (people.length === 0) return { kind: 'none' }
  const ruleKeeps = draft.rules.some((r) => r.whenContains.trim() !== '' && keeps(r.role, r.roleId))
  if (ruleKeeps) return { kind: 'warn', count: people.length }
  if (draft.defaultRole === 'admin') return { kind: 'none' }
  const demoted = people.filter((p) => p.atVerifiedDomain)
  return demoted.length > 0 ? { kind: 'block', people: demoted } : { kind: 'none' }
}

function personLabel(intl: IntlShape, p: ProviderAdmin): string {
  const name =
    p.name?.trim() ||
    p.email ||
    intl.formatMessage({
      id: 'admin.settings.workspace.rolesCard.unnamed',
      defaultMessage: 'Unnamed teammate',
    })
  return p.isCaller
    ? intl.formatMessage(
        { id: 'admin.settings.workspace.rolesCard.you', defaultMessage: '{name} (you)' },
        { name }
      )
    : name
}

function blockTitle(intl: IntlShape, people: ProviderAdmin[]): string {
  const includesCaller = people.some((p) => p.isCaller)
  if (people.length === 1 && includesCaller) {
    return intl.formatMessage({
      id: 'admin.settings.workspace.rolesCard.thisWouldRemoveAdmin',
      defaultMessage: 'This would remove admin access from you.',
    })
  }
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.rolesCard.blockTitle',
      defaultMessage:
        '{count, plural, one {This would remove admin access from # person{caller, select, yes {, including you} other {}}.} other {This would remove admin access from # people{caller, select, yes {, including you} other {}}.}}',
    },
    { count: people.length, caller: includesCaller ? 'yes' : 'no' }
  )
}

function RuleRoleSelect({
  rule,
  index,
  customRoles,
  namedRole,
  disabled,
  onChange,
}: {
  rule: RoleRuleDraft
  index: number
  customRoles: Array<{ id: string; name: string }>
  /** The name to show for a rule's role that is not a custom role on offer
   *  (a preset named by id, or one that no longer exists). */
  namedRole?: string
  disabled: boolean
  onChange: (patch: Partial<RoleRuleDraft>) => void
}) {
  const intl = useIntl()
  const value = rule.roleId ? `${CUSTOM_PREFIX}${rule.roleId}` : rule.role
  const unknownCustom = rule.roleId && !customRoles.some((r) => r.id === rule.roleId)
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next.startsWith(CUSTOM_PREFIX)) {
          // Custom roles ride the member tier plus the role grant.
          onChange({ role: 'member', roleId: next.slice(CUSTOM_PREFIX.length) })
        } else {
          onChange({ role: next as Role, roleId: undefined })
        }
      }}
      disabled={disabled}
    >
      <SelectTrigger
        size="sm"
        className={cn('w-36 shrink-0', NEUTRAL_SELECT_FOCUS)}
        aria-label={intl.formatMessage(
          {
            id: 'admin.settings.workspace.rolesCard.roleForRule',
            defaultMessage: 'Role for rule {rule}',
          },
          { rule: index + 1 }
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectLabel>
            {intl.formatMessage({
              id: 'admin.settings.workspace.rolesCard.presets',
              defaultMessage: 'Presets',
            })}
          </SelectLabel>
          {PRESETS.map((role) => (
            <SelectItem key={role} value={role}>
              {intl.formatMessage(ROLE_PRESET_LABELS[role])}
            </SelectItem>
          ))}
        </SelectGroup>
        {(customRoles.length > 0 || unknownCustom) && (
          <SelectGroup>
            <SelectLabel>
              {intl.formatMessage({
                id: 'admin.settings.workspace.rolesCard.customRoles',
                defaultMessage: 'Custom roles',
              })}
            </SelectLabel>
            {customRoles.map((role) => (
              <SelectItem key={role.id} value={`${CUSTOM_PREFIX}${role.id}`}>
                {role.name}
              </SelectItem>
            ))}
            {unknownCustom && (
              <SelectItem value={value}>
                {namedRole ??
                  intl.formatMessage({
                    id: 'admin.settings.workspace.rolesCard.customRole',
                    defaultMessage: 'Custom role',
                  })}
              </SelectItem>
            )}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  )
}

function OtherwiseBlock({
  domains,
  defaultRole,
  disabled,
  onDefaultRoleChange,
}: {
  domains: string[]
  defaultRole: Role
  disabled: boolean
  onDefaultRoleChange: (role: Role) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-3 border-t border-border/40 pt-5 text-sm">
      <h3 className="font-medium">
        <FormattedMessage
          id="admin.settings.workspace.rolesCard.otherwise"
          defaultMessage="Otherwise"
        />
      </h3>
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {domains.length > 0 ? (
            <FormattedMessage
              id="admin.settings.workspace.rolesCard.peopleWithEmailAt"
              defaultMessage="People with an email at {domains}"
              values={{
                domains: domains.map((name) => (
                  <span key={name} className="rounded-full bg-muted px-2 py-0.5 text-xs">
                    {name}
                  </span>
                )),
              }}
            />
          ) : (
            intl.formatMessage({
              id: 'admin.settings.workspace.rolesCard.peopleAtVerified',
              defaultMessage: 'People at a verified domain',
            })
          )}
        </span>
        <ArrowRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100"
        />
        <Select
          value={defaultRole}
          onValueChange={(role) => onDefaultRoleChange(role as Role)}
          disabled={disabled}
        >
          <SelectTrigger
            size="sm"
            className={cn('w-36', NEUTRAL_SELECT_FOCUS)}
            aria-label={intl.formatMessage({
              id: 'admin.settings.workspace.rolesCard.roleForPeopleAt',
              defaultMessage: 'Role for people at a verified domain',
            })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PRESETS.map((role) => (
              <SelectItem key={role} value={role}>
                {intl.formatMessage(ROLE_PRESET_LABELS[role])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {domains.length === 0 && (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.noVerifiedDomain"
            defaultMessage="This provider has no verified domain yet. <link>Add one in Sign-in & access</link>. Until then, only rules give team roles."
            values={{
              link: (chunks) => (
                <a href="#signin" className={cn(INLINE_LINK, NEUTRAL_LINK_FOCUS)}>
                  {chunks}
                </a>
              ),
            }}
          />
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1">
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.everyoneElse"
            defaultMessage="Everyone else"
          />
        </span>
        <ArrowRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted-foreground rtl:-scale-x-100"
        />
        <span className="w-36 px-1 text-muted-foreground">
          <FormattedMessage
            id="admin.settings.workspace.rolesCard.portalUser"
            defaultMessage="Portal user"
          />
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.workspace.rolesCard.portalUsersCanPost"
          defaultMessage="Portal users can post, vote and comment, with no access to the team workspace."
        />
      </p>
    </div>
  )
}

const MODES: Array<{
  value: Mode
  title: (intl: IntlShape) => string
  body: (intl: IntlShape, label: string) => string
}> = [
  {
    value: 'first',
    title: (intl) =>
      intl.formatMessage({
        id: 'admin.settings.workspace.rolesCard.modeFirst',
        defaultMessage: 'First sign-in only',
      }),
    body: (intl) =>
      intl.formatMessage({
        id: 'admin.settings.workspace.rolesCard.modeFirstBody',
        defaultMessage:
          'Gives a role the first time someone signs in or matches a rule. Never removes a role.',
      }),
  },
  {
    value: 'every',
    title: (intl) =>
      intl.formatMessage({
        id: 'admin.settings.workspace.rolesCard.modeEvery',
        defaultMessage: 'Every sign-in',
      }),
    body: (intl, label) =>
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.rolesCard.modeEveryBody',
          defaultMessage:
            'Keeps roles in step with {provider}. Someone who stops matching loses their team role at their next sign-in.',
        },
        { provider: label }
      ),
  },
]

function WhenApplied({
  label,
  mode,
  disabled,
  onChange,
}: {
  label: string
  mode: Mode
  disabled: boolean
  onChange: (mode: Mode) => void
}) {
  const intl = useIntl()
  const id = useId()
  return (
    <div className="space-y-3 border-t border-border/40 pt-5 text-sm">
      <h3 id={`${id}-heading`} className="font-medium">
        <FormattedMessage
          id="admin.settings.workspace.rolesCard.whenRolesAreApplied"
          defaultMessage="When roles are applied"
        />
      </h3>
      <RadioGroup
        value={mode}
        onValueChange={(value) => onChange(value as Mode)}
        aria-labelledby={`${id}-heading`}
        disabled={disabled}
        className="gap-3"
      >
        {MODES.map((option) => (
          <label key={option.value} className="flex cursor-pointer items-start gap-3">
            <RadioGroupItem
              value={option.value}
              aria-describedby={`${id}-${option.value}`}
              className={cn('mt-0.5', NEUTRAL_FOCUS)}
            />
            <span className="space-y-0.5">
              <span className="block font-medium">{option.title(intl)}</span>
              <span id={`${id}-${option.value}`} className="block text-muted-foreground">
                {option.body(intl, label)}
              </span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </div>
  )
}
