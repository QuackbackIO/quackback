'use client'

import { lazy, Suspense, useEffect, useState } from 'react'
import { PlusIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { toastError } from '@/lib/client/error-notice'
import { linkedNoun, trackerNoun } from '@/lib/shared/tracker-words'
import type { LinkedItemActions } from './linked-item-dialog'
import { LinkedItemRow, type LinkedItem } from './linked-item-row'
import { words, itemWords } from './words'

const LinkedItemDialog = lazy(() =>
  import('./linked-item-dialog').then(({ LinkedItemDialog }) => ({ default: LinkedItemDialog }))
)

interface Props extends LinkedItemActions {
  links: LinkedItem[]
  canEdit: boolean
  onUnlink: (id: string) => Promise<unknown>
  onRefresh: () => void
  onChanged?: () => void
  className?: string
  onDialogChange?: (open: boolean) => void
}

export function LinkedItems({
  links,
  canEdit,
  onUnlink,
  onRefresh,
  onChanged,
  className,
  onDialogChange,
  ...actions
}: Props) {
  const intl = useOptionalIntl()
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState<string[]>([])
  const [pending, setPending] = useState<{ tracker: string; ids: Set<string>; until: number }>()
  const { trackers } = actions
  const noun = linkedNoun((trackers.length ? trackers : links).map((t) => t.integrationType))
  const { item, items } = itemWords(intl, noun)
  const heading = intl.formatMessage(words.button, { item })
  const toggle = (value: boolean) => {
    setOpen(value)
    onDialogChange?.(value)
  }
  const changed = () => {
    onRefresh()
    onChanged?.()
  }

  // A create may wait for a worker. Only announce a successful link once it exists.
  useEffect(() => {
    if (!pending) return
    const added = links.find((l) => l.integrationType === pending.tracker && !pending.ids.has(l.id))
    if (added) {
      const { capital } = itemWords(intl, trackerNoun(added.integrationType))
      toast.success(
        intl.formatMessage(words.created, {
          item: capital,
          key: added.externalDisplayId ?? added.externalId,
        })
      )
      setPending(undefined)
      return
    }
    const timer = setInterval(() => {
      if (Date.now() >= pending.until) {
        setPending(undefined)
        return
      }
      onRefresh()
    }, 3000)
    return () => clearInterval(timer)
  }, [pending, links, intl, onRefresh])

  function remove(link: LinkedItem) {
    // Keep the row intact until the toast expires. Undo works offline and for
    // disconnected providers, and never re-links against a different account.
    setRemoving((ids) => [...ids, link.id])
    const undo = () => setRemoving((ids) => ids.filter((id) => id !== link.id))
    let handled = false
    const commit = () => {
      if (handled) return
      handled = true
      void onUnlink(link.id)
        .then(changed)
        .catch((error) => {
          undo()
          toastError(error, intl.formatMessage(words.failed))
        })
    }
    toast(intl.formatMessage(words.unlinked, { key: link.externalDisplayId ?? link.externalId }), {
      duration: 5000,
      action: {
        label: intl.formatMessage({ id: 'ui.editor.undo', defaultMessage: 'Undo' }),
        onClick: () => {
          handled = true
          undo()
        },
      },
      onDismiss: commit,
      onAutoClose: commit,
    })
  }

  if (!links.length && (!trackers.length || !canEdit)) return null
  return (
    <section className={className}>
      <h4 className="text-xs font-medium text-muted-foreground">
        {intl.formatMessage(words.heading, { items })}
      </h4>
      {links.length > 0 && (
        <ul className="mt-1 space-y-1">
          {links.map((link) =>
            removing.includes(link.id) ? null : (
              <LinkedItemRow
                key={link.id}
                link={link}
                onUnlink={canEdit ? () => remove(link) : undefined}
              />
            )
          )}
        </ul>
      )}
      {canEdit && trackers.length > 0 && (
        <button
          className="mt-2 inline-flex items-center gap-1 text-start text-[13px] font-medium text-primary hover:underline"
          type="button"
          onClick={() => toggle(true)}
        >
          <PlusIcon className="size-4 shrink-0" />
          {heading}
        </button>
      )}
      {open && canEdit && (
        <Suspense fallback={null}>
          <LinkedItemDialog
            {...actions}
            heading={heading}
            onClose={() => toggle(false)}
            onAdded={(tracker) => {
              if (tracker)
                setPending({
                  tracker,
                  ids: new Set(links.map((l) => l.id)),
                  until: Date.now() + 60000,
                })
              toggle(false)
              changed()
            }}
          />
        </Suspense>
      )}
    </section>
  )
}
