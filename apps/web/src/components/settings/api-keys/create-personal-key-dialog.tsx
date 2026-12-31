'use client'

import { useEffect, useState, useTransition } from 'react'
import { defineMessage, defineMessages, useIntl, type MessageValue } from 'react-intl'
import { useRouter } from '@tanstack/react-router'
import { AccessChip, DomainAccessPicker } from '@/components/domain-access-picker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { LocalDate } from '@/components/ui/local-date'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { createMyApiKeyFn } from '@/lib/server/functions/personal-api-keys'
import {
  domainAccessLevels,
  includesAuthoredMessageAccess,
  scopesFromDomainLevels,
  type ApiKeyScope,
  type DomainAccessLevels,
} from '@/lib/shared/api-key-scopes'
import {
  DEFAULT_PERSONAL_KEY_EXPIRY,
  PERSONAL_KEY_EXPIRY_CHOICES,
  personalKeyExpiresAt,
  type PersonalKeyExpiry,
} from '@/lib/shared/api-key-refusal'
import type { ApiKey } from '@/lib/shared/types'
import { refusalText } from '@/components/admin/settings/api-keys/key-messages'
import {
  accountLabel,
  authoredMessageNotice,
  accessLabel,
  billingLabel,
  exportsLabel,
  CLI_CLIENT_NAME,
  CLI_CODE_MASK,
  PORTAL_KEY_MESSAGES,
  portalScopeWords,
} from './portal-key-messages'

const cliMessages = defineMessages({
  enter: { id: 'oauthDevice.enter.title', defaultMessage: 'Enter the code from your device' },
  code: { id: 'oauthDevice.ready.codeLabel', defaultMessage: 'Code shown on your device' },
  requestedFrom: defineMessage<{ device: MessageValue }>({
    id: 'oauthDevice.ready.requestedFrom',
    defaultMessage: 'Requested from: {device}',
  }),
  warning: {
    id: 'oauthDevice.ready.warning',
    defaultMessage:
      'Approve only if you started this yourself and the code matches. Whoever holds the code can act as you.',
  },
  approve: { id: 'oauthDevice.ready.approve', defaultMessage: 'Approve' },
  retry: { id: 'oauthDevice.retry', defaultMessage: 'Try again' },
  error: {
    id: 'oauthDevice.problem.error',
    defaultMessage: 'Something went wrong. Please try again.',
  },
  approving: { id: 'oauthDevice.ready.approving', defaultMessage: 'Approving...' },
  approved: { id: 'oauthDevice.done.approvedTitle', defaultMessage: 'Approved' },
  finish: defineMessage<{ client: string }>({
    id: 'oauthDevice.done.approvedBody',
    defaultMessage: 'You can close this page. {client} finishes signing in on its own.',
  }),
  rateLimited: {
    id: 'oauthDevice.problem.rateLimited',
    defaultMessage: 'Too many attempts. Try again in a minute.',
  },
  invalid: {
    id: 'oauthDevice.problem.invalid',
    defaultMessage: 'That code is not valid. Check it and try again.',
  },
})

const m = defineMessages({
  title: { id: 'portal.settings.apiKeys.createTitle', defaultMessage: 'Create API key' },
  actsAsYou: {
    id: 'portal.settings.apiKeys.actsAsYou',
    defaultMessage: 'Keys act as you. They can see and do what you can.',
  },
  name: { id: 'portal.settings.apiKeys.name', defaultMessage: 'Name' },
  namePlaceholder: {
    id: 'portal.settings.apiKeys.namePlaceholder',
    defaultMessage: 'e.g. Inbox triage script',
  },
  access: { id: 'portal.settings.apiKeys.access', defaultMessage: 'Access' },
  billingHint: {
    id: 'portal.settings.apiKeys.billingHint',
    defaultMessage: 'Write access can change your subscription and incur charges.',
  },
  chooseScope: {
    id: 'portal.settings.apiKeys.chooseScope',
    defaultMessage: 'Choose at least one thing to allow.',
  },
  accessHint: {
    id: 'portal.settings.apiKeys.accessHint',
    defaultMessage:
      'The key can only do what you select. Read and write includes lookup in that area.',
  },
  expires: { id: 'portal.settings.apiKeys.expires', defaultMessage: 'Expires' },
  expiresOn: defineMessage<{ date: MessageValue }>({
    id: 'portal.settings.apiKeys.expiresOn',
    defaultMessage: 'The key stops working on {date}.',
  }),
  neverExpires: {
    id: 'portal.settings.apiKeys.neverExpiresHint',
    defaultMessage: 'The key works until you revoke it or leave the workspace.',
  },
  days30: { id: 'portal.settings.apiKeys.expiry.30d', defaultMessage: '30 days' },
  days90: { id: 'portal.settings.apiKeys.expiry.90d', defaultMessage: '90 days' },
  year: { id: 'portal.settings.apiKeys.expiry.1y', defaultMessage: '1 year' },
  never: { id: 'portal.settings.apiKeys.expiry.never', defaultMessage: 'No expiry' },
  cancel: { id: 'portal.settings.apiKeys.cancel', defaultMessage: 'Cancel' },
  create: { id: 'portal.settings.apiKeys.create', defaultMessage: 'Create key' },
  creating: { id: 'portal.settings.apiKeys.creating', defaultMessage: 'Creating...' },
  failed: {
    id: 'portal.settings.apiKeys.createFailed',
    defaultMessage: 'The key could not be created.',
  },
})

/** "Feb 4, 2027" */
const EXPIRY_DATE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }

const EXPIRY_LABELS = {
  '30d': m.days30,
  '90d': m.days90,
  '1y': m.year,
  never: m.never,
} as const

function defaultLevels(): DomainAccessLevels {
  return domainAccessLevels([])
}

/** Make a personal key that acts as the signed-in teammate. */
export function CreatePersonalKeyDialog({
  cli = false,
  open,
  onOpenChange,
  onKeyCreated,
  canGrantBilling = false,
  canGrantExports = false,
  accessGrant = null,
}: {
  cli?: boolean
  canGrantBilling?: boolean
  canGrantExports?: boolean
  accessGrant?: 'read' | 'readWrite' | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onKeyCreated: (key: ApiKey, plainTextKey: string) => void
}) {
  const intl = useIntl()
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [saving, setSaving] = useState(false)
  const [editedName, setName] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ device: string | null; startedAt: string } | null>(null)
  const [previewError, setPreviewError] = useState<'rateLimited' | 'error' | 'invalid' | null>(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const suggestedName = preview?.device ? `${CLI_CLIENT_NAME} (${preview.device})` : CLI_CLIENT_NAME
  const name = editedName ?? (cli ? suggestedName : '')
  const [code, setCode] = useState('')
  const [approved, setApproved] = useState(false)
  const codeValid = !cli || preview !== null
  const [levels, setLevels] = useState<DomainAccessLevels>(defaultLevels)
  const [expiry, setExpiry] = useState<PersonalKeyExpiry>(DEFAULT_PERSONAL_KEY_EXPIRY)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!cli || !open || !/^[A-HJ-NP-Z2-9]{5}-?[A-HJ-NP-Z2-9]{5}$/i.test(code.trim())) return
    let current = true
    async function loadPreview() {
      try {
        const { previewCliLoginFn } = await import('@/lib/server/functions/cli-login')
        const result = await previewCliLoginFn({ data: { userCode: code.trim() } })
        if (!current) return
        if (result.ok) setPreview(result)
        else setPreviewError(result.code === 'RATE_LIMITED' ? 'rateLimited' : 'invalid')
      } catch {
        if (current) setPreviewError('error')
      }
    }
    void loadPreview()
    return () => {
      current = false
    }
  }, [cli, open, code, previewAttempt])

  const [accountLevel, setAccountLevel] = useState<'read' | 'readWrite' | null>(null)
  const [exportLevel, setExportLevel] = useState<'read' | 'readWrite' | null>(null)
  const [access, setAccess] = useState<'read' | 'readWrite' | null>(null)
  const [billing, setBilling] = useState<'read' | 'readWrite' | null>(null)
  const words = portalScopeWords(intl)
  const scopes: ApiKeyScope[] = scopesFromDomainLevels(levels)
  if (canGrantBilling && billing)
    scopes.push(billing === 'readWrite' ? 'write:billing' : 'read:billing')
  if (accessGrant && access)
    scopes.push(
      access === 'readWrite' && accessGrant === 'readWrite' ? 'write:access' : 'read:access'
    )
  if (canGrantExports && exportLevel)
    scopes.push(exportLevel === 'readWrite' ? 'write:exports' : 'read:exports')
  if (accountLevel) scopes.push(accountLevel === 'readWrite' ? 'write:account' : 'read:account')
  const optionalGrants = [
    {
      id: 'account',
      label: accountLabel,
      level: accountLevel,
      set: setAccountLevel,
      readOnly: false,
      visible: true,
    },
    {
      id: 'exports',
      label: exportsLabel,
      level: exportLevel,
      set: setExportLevel,
      readOnly: false,
      visible: canGrantExports,
    },
    {
      id: 'billing',
      label: billingLabel,
      level: billing,
      set: setBilling,
      readOnly: false,
      visible: canGrantBilling,
    },
    {
      id: 'access',
      label: accessLabel,
      level: access,
      set: setAccess,
      readOnly: accessGrant === 'read',
      visible: accessGrant !== null,
    },
  ]
  const busy = saving || isPending
  const expiresAt = personalKeyExpiresAt(expiry)

  const reset = () => {
    setName(null)
    setPreview(null)
    setPreviewError(null)
    setCode('')
    setApproved(false)
    setLevels(defaultLevels())
    setAccountLevel(null)
    setExportLevel(null)
    setBilling(null)
    setAccess(null)
    setExpiry(DEFAULT_PERSONAL_KEY_EXPIRY)
    setError(null)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !codeValid || !name.trim() || scopes.length === 0) return
    setError(null)
    setSaving(true)
    try {
      if (cli) {
        const { approveCliLoginFn } = await import('@/lib/server/functions/cli-login')
        const approval = await approveCliLoginFn({
          data: { userCode: code.trim(), options: { name: name.trim(), scopes, expiry } },
        })
        if (!approval.ok) {
          if (approval.code === 'INVALID_CODE') setError(intl.formatMessage(cliMessages.invalid))
          else if (approval.code === 'RATE_LIMITED')
            setError(intl.formatMessage(cliMessages.rateLimited))
          else setError(refusalText(intl, PORTAL_KEY_MESSAGES, approval.code))
          return
        }
        setCode('')
        setApproved(true)
        return
      }
      const result = await createMyApiKeyFn({ data: { name: name.trim(), scopes, expiry } })
      if (!result.ok) {
        setError(refusalText(intl, PORTAL_KEY_MESSAGES, result.code))
        return
      }
      startTransition(() => {
        router.invalidate()
      })
      reset()
      onKeyCreated(result.apiKey, result.plainTextKey)
    } catch {
      setError(intl.formatMessage(m.failed))
    } finally {
      setSaving(false)
    }
  }

  const handleOpenChange = (next: boolean) => {
    if (busy && cli) return
    if (!next) {
      if (approved)
        startTransition(() => {
          router.invalidate()
        })
      reset()
    }
    onOpenChange(next)
  }

  if (cli && approved)
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="grid-cols-1 [overflow-wrap:anywhere] sm:max-w-md">
          <DialogHeader className="text-start">
            <DialogTitle className="pe-6 leading-snug">
              {intl.formatMessage(cliMessages.approved)}
            </DialogTitle>
            <DialogDescription>
              {intl.formatMessage(cliMessages.finish, { client: CLI_CLIENT_NAME })}
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto p-4 [overflow-wrap:anywhere] sm:max-w-lg sm:p-6">
        <DialogHeader className="text-start">
          <DialogTitle className="pe-6 leading-snug text-balance">
            {cli ? (
              <>
                <span
                  dir="ltr"
                  className="mb-1 block w-fit text-sm font-medium text-muted-foreground"
                >
                  {CLI_CLIENT_NAME}
                </span>
                {intl.formatMessage(cliMessages.enter)}
              </>
            ) : (
              intl.formatMessage(m.title)
            )}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage(cli ? cliMessages.warning : m.actsAsYou)}
          </DialogDescription>
        </DialogHeader>
        <form className="min-w-0" onSubmit={handleSubmit}>
          <div className="space-y-4 py-4">
            {cli && (
              <div className="space-y-2">
                <Label htmlFor="cli-user-code">{intl.formatMessage(cliMessages.code)}</Label>
                <Input
                  id="cli-user-code"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value)
                    setPreview(null)
                    setPreviewError(null)
                    setError(null)
                  }}
                  placeholder={CLI_CODE_MASK}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  dir="ltr"
                  maxLength={13}
                  disabled={busy}
                  required
                  autoFocus
                  className="font-mono uppercase tracking-wider"
                />
                {previewError && (
                  <div role="alert" className="text-sm text-destructive">
                    {intl.formatMessage(cliMessages[previewError])}
                    {previewError !== 'invalid' && (
                      <Button
                        type="button"
                        variant="link"
                        onClick={() => {
                          setPreviewError(null)
                          setPreviewAttempt((attempt) => attempt + 1)
                        }}
                      >
                        {intl.formatMessage(cliMessages.retry)}
                      </Button>
                    )}
                  </div>
                )}
                {preview && (
                  <p role="status" className="text-xs text-muted-foreground">
                    {preview.device && (
                      <>
                        {intl.formatMessage(cliMessages.requestedFrom, {
                          device: <bdi>{preview.device}</bdi>,
                        })}
                        {' · '}
                      </>
                    )}
                    <LocalDate
                      date={preview.startedAt}
                      options={{ dateStyle: 'short', timeStyle: 'short' }}
                    />
                  </p>
                )}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="personal-key-name">{intl.formatMessage(m.name)}</Label>
              <Input
                id="personal-key-name"
                placeholder={intl.formatMessage(m.namePlaceholder)}
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
                autoFocus={!cli}
                dir="auto"
                className="typed-field"
              />
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <Label>{intl.formatMessage(m.access)}</Label>
                <span role="status" className="text-xs text-muted-foreground">
                  {scopes.length === 0 ? intl.formatMessage(m.chooseScope) : null}
                </span>
              </div>
              <div className="overflow-hidden rounded-lg border border-border/50 [&_button]:min-h-7 [&_button]:max-w-full">
                <DomainAccessPicker
                  levels={levels}
                  onChange={setLevels}
                  disabled={busy}
                  flagHighImpact
                  words={words}
                />
                {optionalGrants
                  .filter((g) => g.visible)
                  .map((grant) => (
                    <div
                      key={grant.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-border/30 p-3 sm:px-4"
                    >
                      <div className="min-w-0 flex-1 basis-44">
                        <div className="text-sm font-medium">{intl.formatMessage(grant.label)}</div>
                        <div className="text-xs text-muted-foreground">
                          {grant.id === 'billing'
                            ? intl.formatMessage(m.billingHint)
                            : words.highImpact}
                        </div>
                      </div>
                      <div className="flex max-w-full flex-wrap gap-1.5">
                        {(['read', 'readWrite'] as const)
                          .filter((level) => level === 'read' || !grant.readOnly)
                          .map((level) => (
                            <AccessChip
                              key={level}
                              name={words.chipName(intl.formatMessage(grant.label), words[level])}
                              display={words[level]}
                              pressed={grant.level === level}
                              onPressedChange={() =>
                                grant.set(level === grant.level ? null : level)
                              }
                              disabled={busy}
                            />
                          ))}
                      </div>
                    </div>
                  ))}
              </div>
              {includesAuthoredMessageAccess(scopes) && (
                <p role="status" className="text-sm font-medium">
                  {intl.formatMessage(authoredMessageNotice)}
                </p>
              )}
              <p className="text-xs text-muted-foreground">{intl.formatMessage(m.accessHint)}</p>
            </div>
            <div className="space-y-2">
              <Label>{intl.formatMessage(m.expires)}</Label>
              <RadioGroup
                value={expiry}
                onValueChange={(next) => setExpiry(next as PersonalKeyExpiry)}
                disabled={busy}
                className="grid-cols-2 gap-2 sm:grid-cols-4"
              >
                {PERSONAL_KEY_EXPIRY_CHOICES.map((choice) => (
                  <label
                    key={choice}
                    className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/50 px-3 py-2 text-sm has-[[data-checked]]:border-primary/40 has-[[data-checked]]:bg-primary/5"
                  >
                    <RadioGroupItem
                      value={choice}
                      aria-label={intl.formatMessage(EXPIRY_LABELS[choice])}
                    />
                    {intl.formatMessage(EXPIRY_LABELS[choice])}
                  </label>
                ))}
              </RadioGroup>
              <p className="text-xs text-muted-foreground">
                {expiresAt
                  ? intl.formatMessage(m.expiresOn, {
                      date: <LocalDate date={expiresAt} options={EXPIRY_DATE} />,
                    })
                  : intl.formatMessage(m.neverExpires)}
              </p>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={busy}
            >
              {intl.formatMessage(m.cancel)}
            </Button>
            <Button
              type="submit"
              disabled={busy || !codeValid || !name.trim() || scopes.length === 0}
            >
              {intl.formatMessage(
                cli
                  ? busy
                    ? cliMessages.approving
                    : cliMessages.approve
                  : busy
                    ? m.creating
                    : m.create
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
