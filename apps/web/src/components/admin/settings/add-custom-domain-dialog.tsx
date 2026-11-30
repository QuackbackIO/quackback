/**
 * Add custom domain on a domain: a name typed in front of the domain, and
 * what it is used for. What it is used for is fixed by the server for now (the
 * whole portal on Cloud, the help center on a self-hosted server).
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { CustomDomainUsedFor } from '@/lib/shared/custom-domains'
import { usedForName } from '@/components/admin/settings/domain-words'

/** Dot-separated labels of letters, numbers and inner hyphens; empty means the domain itself. */
const PREFIX = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

function usedForLine(intl: IntlShape, usedFor: CustomDomainUsedFor): string {
  if (usedFor === 'portal')
    return intl.formatMessage({
      id: 'admin.settings.domains.addCustomDomainDialog.usedForPortal',
      defaultMessage: 'Used for your portal.',
    })
  if (usedFor === 'help')
    return intl.formatMessage({
      id: 'admin.settings.domains.addCustomDomainDialog.usedForHelp',
      defaultMessage: 'Used for your help center.',
    })
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.addCustomDomainDialog.usedFor',
      defaultMessage: 'Used for {section}.',
    },
    { section: usedForName(intl, usedFor) }
  )
}

/** The address a typed prefix makes on the domain, or null when it is not a name. */
export function webAddressOn(prefix: string, domain: string): string | null {
  const clean = prefix.trim().toLowerCase().replace(/\.+$/, '')
  if (!clean) return domain
  return PREFIX.test(clean) ? `${clean}.${domain}` : null
}

export interface AddCustomDomainTarget {
  /** The name filled in to start with. */
  prefix: string
}

export function AddCustomDomainDialog({
  target,
  domain,
  usedFor,
  busy,
  onAdd,
  onClose,
}: {
  target: AddCustomDomainTarget | null
  domain: string
  usedFor: CustomDomainUsedFor
  busy: boolean
  onAdd: (hostname: string) => void
  onClose: () => void
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="admin.settings.domains.addCustomDomainDialog.addCustomDomain"
              defaultMessage="Add custom domain"
            />
          </DialogTitle>
        </DialogHeader>
        {target && (
          <AddCustomDomainForm
            key={target.prefix}
            start={target.prefix}
            domain={domain}
            usedFor={usedFor}
            busy={busy}
            onAdd={onAdd}
            onCancel={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function AddCustomDomainForm({
  start,
  domain,
  usedFor,
  busy,
  onAdd,
  onCancel,
}: {
  start: string
  domain: string
  usedFor: CustomDomainUsedFor
  busy: boolean
  onAdd: (hostname: string) => void
  onCancel: () => void
}) {
  const intl = useIntl()
  const [prefix, setPrefix] = useState(start)
  const [error, setError] = useState<string | null>(null)
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const hostname = webAddressOn(prefix, domain)
    if (!hostname) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.domains.addCustomDomainDialog.notAName',
          defaultMessage: 'Use letters, numbers and hyphens, like help or status.',
        })
      )
      return
    }
    onAdd(hostname)
  }
  return (
    <form onSubmit={submit}>
      <div className="space-y-2 py-4">
        <Label htmlFor="custom-domain-prefix">
          <FormattedMessage
            id="admin.settings.domains.addCustomDomainDialog.domain"
            defaultMessage="Domain"
          />
        </Label>
        <div className="flex h-9 items-center border border-input bg-transparent shadow-xs transition-[color,box-shadow] outline-none focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px] dark:bg-input/30 [border-radius:calc(var(--radius)*0.8)]">
          <Input
            id="custom-domain-prefix"
            value={prefix}
            onChange={(e) => {
              setPrefix(e.target.value)
              setError(null)
            }}
            className="h-full min-w-0 border-0 focus-visible:ring-0"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            autoFocus
          />
          <span className="shrink-0 pe-3 text-sm text-muted-foreground">.{domain}</span>
        </div>
        <p className="text-[13px] text-muted-foreground">{usedForLine(intl, usedFor)}</p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          <FormattedMessage
            id="admin.settings.domains.addCustomDomainDialog.cancel"
            defaultMessage="Cancel"
          />
        </Button>
        <Button type="submit" disabled={busy}>
          <FormattedMessage
            id="admin.settings.domains.addCustomDomainDialog.add"
            defaultMessage="Add"
          />
        </Button>
      </DialogFooter>
    </form>
  )
}
