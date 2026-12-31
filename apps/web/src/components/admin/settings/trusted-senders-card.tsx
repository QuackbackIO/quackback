import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/solid'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { normalizeTrustedSenderEntry, MAX_TRUSTED_SENDERS } from '@/lib/shared/trusted-senders'

interface TrustedSendersCardProps {
  entries: string[]
  /** Persist the full replacement list; resolves once the server accepted it. */
  onSave: (entries: string[]) => Promise<void>
}

/**
 * The spam filter's trusted-sender list: entries here bypass inbound spam
 * classification entirely. An entry is a full address (`jane@acme.com`) or a
 * whole domain (`acme.com`). The server re-validates on save; the client
 * validates first so a typo never makes the round trip.
 */
export function TrustedSendersCard({ entries, onSave }: TrustedSendersCardProps) {
  const intl = useIntl()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)

  async function save(next: string[]) {
    setSaving(true)
    try {
      await onSave(next)
      setDraft('')
      setError(null)
    } catch {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channelPages.trustedSenders.saveFailed',
          defaultMessage: 'Could not save the list. Try again.',
        })
      )
    } finally {
      setSaving(false)
    }
  }

  function addEntry() {
    const normalized = normalizeTrustedSenderEntry(draft)
    if (!normalized) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channelPages.trustedSenders.invalid',
          defaultMessage: 'Enter a valid email address or domain (e.g. jane@acme.com or acme.com).',
        })
      )
      return
    }
    if (entries.includes(normalized)) {
      setError(
        intl.formatMessage({
          id: 'admin.settings.channelPages.trustedSenders.duplicate',
          defaultMessage: 'That sender is already on the list.',
        })
      )
      return
    }
    if (entries.length >= MAX_TRUSTED_SENDERS) {
      setError(
        intl.formatMessage(
          {
            id: 'admin.settings.channelPages.trustedSenders.capped',
            defaultMessage: 'The list is capped at {max, number} entries.',
          },
          { max: MAX_TRUSTED_SENDERS }
        )
      )
      return
    }
    void save([...entries, normalized])
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channelPages.trustedSenders.trustedSenders',
        defaultMessage: 'Trusted senders',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.trustedSenders.sendersThatAlwaysSkip',
        defaultMessage:
          'Senders that always skip the spam filter. Add a full address or a whole domain.',
      })}
    >
      <div className="space-y-3">
        <div className="flex items-start gap-2">
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="trusted-sender-input" className="sr-only">
              <FormattedMessage
                id="admin.settings.channelPages.trustedSenders.addTrustedSender"
                defaultMessage="Add trusted sender"
              />
            </Label>
            <Input
              id="trusted-sender-input"
              value={draft}
              placeholder={intl.formatMessage({
                id: 'admin.settings.channelPages.trustedSenders.janeAcmeComOr',
                defaultMessage: 'jane@acme.com or acme.com',
              })}
              onChange={(e) => {
                setDraft(e.target.value)
                setError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addEntry()
                }
              }}
              disabled={saving}
            />
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={addEntry}
            disabled={!draft.trim() || saving}
            className="shrink-0"
          >
            <FormattedMessage
              id="admin.settings.channelPages.trustedSenders.add"
              defaultMessage="Add"
            />
          </Button>
        </div>

        {entries.length > 0 ? (
          <ul
            className="space-y-1.5"
            role="list"
            aria-label={intl.formatMessage({
              id: 'admin.settings.channelPages.trustedSenders.trustedSenders',
              defaultMessage: 'Trusted senders',
            })}
          >
            {entries.map((entry) => (
              <li
                key={entry}
                className="flex items-center justify-between rounded-md border border-border/50 bg-muted/30 px-3 py-1.5"
              >
                <span className="text-sm font-mono" dir="ltr">
                  {entry}
                </span>
                <button
                  type="button"
                  onClick={() => setRemoveTarget(entry)}
                  disabled={saving}
                  className="ms-2 rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:opacity-40 transition-colors"
                  aria-label={intl.formatMessage(
                    {
                      id: 'admin.settings.channelPages.trustedSenders.removeEntry',
                      defaultMessage: 'Remove {entry}',
                    },
                    { entry }
                  )}
                >
                  <XMarkIcon className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.channelPages.trustedSenders.noTrustedSendersYet"
              defaultMessage="No trusted senders yet."
            />
          </p>
        )}
      </div>
      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => !open && setRemoveTarget(null)}
        title={intl.formatMessage({
          id: 'admin.settings.channelPages.trustedSenders.deleteSender',
          defaultMessage: 'Delete sender?',
        })}
        description={
          removeTarget
            ? intl.formatMessage(
                {
                  id: 'admin.settings.channelPages.trustedSenders.removeDescription',
                  defaultMessage: '{sender} will go through spam classification again.',
                },
                { sender: removeTarget }
              )
            : undefined
        }
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.channelPages.trustedSenders.deleteConfirm',
          defaultMessage: 'Delete sender',
        })}
        variant="destructive"
        isPending={saving}
        onConfirm={async () => {
          const target = removeTarget
          setRemoveTarget(null)
          if (target) await save(entries.filter((e) => e !== target))
        }}
      />
    </SettingsCard>
  )
}
